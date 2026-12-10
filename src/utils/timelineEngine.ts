import type {
  FlaElement,
  FlaFrame,
  FlaLayer,
  FlaShapeElement,
  FlaSymbolInstance,
  FlaTimeline,
  VectorSegment,
} from '../types/fla';
import { nextId } from './flaParser';
import { applyFlashEasing, cloneMatrix, interpolateMatrices } from './matrixMath';

export function deepCloneElement<T extends FlaElement>(el: T): T {
  return JSON.parse(JSON.stringify(el)) as T;
}

export function deepCloneElements(els: FlaElement[]): FlaElement[] {
  return els.map((e) => ({ ...deepCloneElement(e), id: nextId(e.kind) }));
}

export function getLayerEndFrame(layer: FlaLayer): number {
  let maxEnd = 1;
  for (const f of layer.frames) {
    maxEnd = Math.max(maxEnd, f.index + Math.max(1, f.duration));
  }
  return maxEnd;
}

export function getTimelineTotalFrames(timeline: FlaTimeline): number {
  let max = 1;
  for (const layer of timeline.layers) {
    max = Math.max(max, getLayerEndFrame(layer));
  }
  return max;
}

export interface EvaluatedFrameResult {
  keyframe: FlaFrame | null;
  nextKeyframe: FlaFrame | null;
  elements: FlaElement[];
  isTweening: boolean;
}

function interpolateHexColor(c1: string, c2: string, t: number): string {
  const parse = (hex: string) => {
    const clean = hex.replace('#', '');
    if (clean.length !== 6) return [0, 0, 0];
    return [
      parseInt(clean.slice(0, 2), 16),
      parseInt(clean.slice(2, 4), 16),
      parseInt(clean.slice(4, 6), 16),
    ];
  };
  const [r1, g1, b1] = parse(c1);
  const [r2, g2, b2] = parse(c2);
  const r = Math.round(r1 + (r2 - r1) * t);
  const g = Math.round(g1 + (g2 - g1) * t);
  const b = Math.round(b1 + (b2 - b1) * t);
  return (
    '#' +
    [r, g, b].map((v) => Math.max(0, Math.min(255, v)).toString(16).padStart(2, '0')).join('')
  );
}

function flattenSubpathToPolyline(sp: VectorSegment[]): Array<{ x: number; y: number }> {
  const pts: Array<{ x: number; y: number }> = [];
  let cx = 0;
  let cy = 0;
  for (const seg of sp) {
    if (seg.type === 'M') {
      pts.push({ x: seg.x, y: seg.y });
      cx = seg.x;
      cy = seg.y;
    } else if (seg.type === 'L') {
      pts.push({ x: seg.x, y: seg.y });
      cx = seg.x;
      cy = seg.y;
    } else if (seg.type === 'Q') {
      const steps = 6;
      for (let k = 1; k <= steps; k++) {
        const u = k / steps;
        const inv = 1 - u;
        pts.push({
          x: inv * inv * cx + 2 * inv * u * seg.cx + u * u * seg.x,
          y: inv * inv * cy + 2 * inv * u * seg.cy + u * u * seg.y,
        });
      }
      cx = seg.x;
      cy = seg.y;
    }
  }
  return pts;
}

function resamplePolyline(pts: Array<{ x: number; y: number }>, count: number): Array<{ x: number; y: number }> {
  if (pts.length === 0) return Array.from({ length: count }, () => ({ x: 0, y: 0 }));
  if (pts.length === 1) return Array.from({ length: count }, () => ({ ...pts[0] }));

  const cum: number[] = [0];
  let total = 0;
  for (let i = 1; i < pts.length; i++) {
    total += Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y);
    cum.push(total);
  }
  if (total < 1e-4) {
    return Array.from({ length: count }, () => ({ ...pts[0] }));
  }

  const out: Array<{ x: number; y: number }> = [];
  let segIdx = 0;
  for (let i = 0; i < count; i++) {
    const target = (i / Math.max(1, count - 1)) * total;
    while (segIdx < cum.length - 2 && cum[segIdx + 1] < target) {
      segIdx++;
    }
    const d0 = cum[segIdx];
    const d1 = cum[segIdx + 1];
    const u = d1 > d0 ? (target - d0) / (d1 - d0) : 0;
    const p0 = pts[segIdx];
    const p1 = pts[segIdx + 1] ?? p0;
    out.push({
      x: p0.x + (p1.x - p0.x) * u,
      y: p0.y + (p1.y - p0.y) * u,
    });
  }
  return out;
}

function interpolateSubpaths(
  spA: VectorSegment[][],
  spB: VectorSegment[][],
  t: number
): VectorSegment[][] | null {
  if (spA.length === 0 || spB.length === 0) return null;
  const pairCount = Math.min(spA.length, spB.length);
  const out: VectorSegment[][] = [];

  for (let i = 0; i < pairCount; i++) {
    const a = spA[i];
    const b = spB[i];
    if (a.length === b.length && a.every((sa, j) => sa.type === b[j].type)) {
      const segs: VectorSegment[] = [];
      for (let j = 0; j < a.length; j++) {
        const sa = a[j];
        const sb = b[j];
        if (sa.type === 'M' && sb.type === 'M') {
          segs.push({ type: 'M', x: sa.x + (sb.x - sa.x) * t, y: sa.y + (sb.y - sa.y) * t });
        } else if (sa.type === 'L' && sb.type === 'L') {
          segs.push({ type: 'L', x: sa.x + (sb.x - sa.x) * t, y: sa.y + (sb.y - sa.y) * t });
        } else if (sa.type === 'Q' && sb.type === 'Q') {
          segs.push({
            type: 'Q',
            cx: sa.cx + (sb.cx - sa.cx) * t,
            cy: sa.cy + (sb.cy - sa.cy) * t,
            x: sa.x + (sb.x - sa.x) * t,
            y: sa.y + (sb.y - sa.y) * t,
          });
        }
      }
      out.push(segs);
    } else {
      // Morph mismatched topology/vertex counts smoothly via uniform arc-length contour resampling
      const polyA = flattenSubpathToPolyline(a);
      const polyB = flattenSubpathToPolyline(b);
      const sampleCount = Math.max(24, Math.min(120, Math.max(polyA.length, polyB.length) * 2));
      const ra = resamplePolyline(polyA, sampleCount);
      const rb = resamplePolyline(polyB, sampleCount);
      const segs: VectorSegment[] = [{ type: 'M', x: ra[0].x + (rb[0].x - ra[0].x) * t, y: ra[0].y + (rb[0].y - ra[0].y) * t }];
      for (let k = 1; k < sampleCount; k++) {
        segs.push({
          type: 'L',
          x: ra[k].x + (rb[k].x - ra[k].x) * t,
          y: ra[k].y + (rb[k].y - ra[k].y) * t,
        });
      }
      out.push(segs);
    }
  }
  return out;
}

export function findFrameAt(
  layer: FlaLayer,
  frameIndex: number
): { keyframe: FlaFrame | null; nextKeyframe: FlaFrame | null } {
  for (let i = 0; i < layer.frames.length; i++) {
    const f = layer.frames[i];
    if (frameIndex >= f.index && frameIndex < f.index + Math.max(1, f.duration)) {
      const next = i + 1 < layer.frames.length ? layer.frames[i + 1] : null;
      return { keyframe: f, nextKeyframe: next };
    }
  }
  return { keyframe: null, nextKeyframe: null };
}

export function evaluateLayerAtFrame(
  layer: FlaLayer,
  frameIndex: number
): EvaluatedFrameResult {
  const { keyframe, nextKeyframe } = findFrameAt(layer, frameIndex);
  if (!keyframe) {
    return { keyframe: null, nextKeyframe: null, elements: [], isTweening: false };
  }

  if (
    keyframe.tweenType === 'none' ||
    !nextKeyframe ||
    frameIndex === keyframe.index ||
    keyframe.elements.length === 0
  ) {
    return {
      keyframe,
      nextKeyframe,
      elements: keyframe.elements,
      isTweening: false,
    };
  }

  const span = Math.max(1, nextKeyframe.index - keyframe.index);
  const rawT = Math.max(0, Math.min(1, (frameIndex - keyframe.index) / span));
  const easedT = applyFlashEasing(rawT, keyframe.acceleration);

  if (keyframe.tweenType === 'motion') {
    const interpolated: FlaElement[] = keyframe.elements.map((elA, idx) => {
      // Match by libraryItemName for symbols/bitmaps, or same index & kind
      let elB: FlaElement | undefined;
      if (elA.kind === 'symbol') {
        const sameName = nextKeyframe.elements.filter(
          (c) => c.kind === 'symbol' && c.libraryItemName === elA.libraryItemName
        );
        if (sameName.length === 1) {
          elB = sameName[0];
        } else {
          elB = nextKeyframe.elements.find(
            (c, cIdx) =>
              c.kind === 'symbol' &&
              c.libraryItemName === elA.libraryItemName &&
              cIdx === idx
          );
        }
      }
      if (!elB && idx < nextKeyframe.elements.length && nextKeyframe.elements[idx].kind === elA.kind) {
        elB = nextKeyframe.elements[idx];
      }
      if (!elB) return elA;

      const mat = interpolateMatrices(
        elA.matrix,
        elB.matrix,
        rawT,
        keyframe.acceleration,
        elA.transformationPoint,
        keyframe.motionTweenRotate,
        keyframe.motionTweenRotateTimes ?? 0
      );

      if (elA.kind === 'symbol' && elB.kind === 'symbol') {
        const lerpOpt = (a: number | undefined, b: number | undefined, def: number): number | undefined => {
          if (a === undefined && b === undefined) return undefined;
          const va = a ?? def;
          const vb = b ?? def;
          return va + (vb - va) * easedT;
        };

        const tintA = elA.tintMultiplier ?? (elA.tintColor ? 1 : 0);
        const tintB = elB.tintMultiplier ?? (elB.tintColor ? 1 : 0);
        const tintMul = tintA + (tintB - tintA) * easedT;
        const tintCol =
          elA.tintColor && elB.tintColor
            ? interpolateHexColor(elA.tintColor, elB.tintColor, easedT)
            : easedT >= 0.5 && elB.tintColor
            ? elB.tintColor
            : elA.tintColor ?? elB.tintColor;

        const filters =
          elA.filters && elB.filters && elA.filters.length === elB.filters.length
            ? elA.filters.map((fA, fi) => {
                const fB = elB.filters![fi];
                if (fA.type !== fB.type) return easedT >= 0.5 ? fB : fA;
                if (fA.type === 'blur' && fB.type === 'blur') {
                  return {
                    ...fA,
                    blurX: fA.blurX + (fB.blurX - fA.blurX) * easedT,
                    blurY: fA.blurY + (fB.blurY - fA.blurY) * easedT,
                  };
                }
                if (fA.type === 'glow' && fB.type === 'glow') {
                  return {
                    ...fA,
                    blurX: fA.blurX + (fB.blurX - fA.blurX) * easedT,
                    blurY: fA.blurY + (fB.blurY - fA.blurY) * easedT,
                    color: interpolateHexColor(fA.color, fB.color, easedT),
                    alpha: fA.alpha + (fB.alpha - fA.alpha) * easedT,
                  };
                }
                if (fA.type === 'dropShadow' && fB.type === 'dropShadow') {
                  return {
                    ...fA,
                    blurX: fA.blurX + (fB.blurX - fA.blurX) * easedT,
                    blurY: fA.blurY + (fB.blurY - fA.blurY) * easedT,
                    distance: fA.distance + (fB.distance - fA.distance) * easedT,
                    angle: fA.angle + (fB.angle - fA.angle) * easedT,
                    color: interpolateHexColor(fA.color, fB.color, easedT),
                    alpha: fA.alpha + (fB.alpha - fA.alpha) * easedT,
                  };
                }
                return fA;
              })
            : elA.filters ?? elB.filters;

        const sym: FlaSymbolInstance = {
          ...elA,
          matrix: mat,
          alphaMultiplier:
            elA.alphaMultiplier + (elB.alphaMultiplier - elA.alphaMultiplier) * easedT,
          tintColor: tintCol,
          tintMultiplier: tintCol ? tintMul : undefined,
          brightness: lerpOpt(elA.brightness, elB.brightness, 0),
          redMultiplier: lerpOpt(elA.redMultiplier, elB.redMultiplier, 1),
          greenMultiplier: lerpOpt(elA.greenMultiplier, elB.greenMultiplier, 1),
          blueMultiplier: lerpOpt(elA.blueMultiplier, elB.blueMultiplier, 1),
          redOffset: lerpOpt(elA.redOffset, elB.redOffset, 0),
          greenOffset: lerpOpt(elA.greenOffset, elB.greenOffset, 0),
          blueOffset: lerpOpt(elA.blueOffset, elB.blueOffset, 0),
          alphaOffset: lerpOpt(elA.alphaOffset, elB.alphaOffset, 0),
          filters,
        };
        return sym;
      }

      return {
        ...elA,
        matrix: mat,
      };
    });

    return { keyframe, nextKeyframe, elements: interpolated, isTweening: true };
  }

  if (keyframe.tweenType === 'shape') {
    const interpolated: FlaElement[] = keyframe.elements.map((elA, idx) => {
      const elB = nextKeyframe.elements[idx];
      if (!elB || elA.kind !== 'shape' || elB.kind !== 'shape') {
        return elA;
      }
      const mat = interpolateMatrices(
        elA.matrix,
        elB.matrix,
        rawT,
        keyframe.acceleration,
        elA.transformationPoint
      );

      const fillPaths = elA.fillPaths.map((fpA, fpIdx) => {
        const fpB = elB.fillPaths[fpIdx];
        if (!fpB) return fpA;
        const sub = interpolateSubpaths(fpA.subpaths, fpB.subpaths, easedT);
        return sub ? { ...fpA, subpaths: sub } : fpA;
      });

      const strokePaths = elA.strokePaths.map((spA, spIdx) => {
        const spB = elB.strokePaths[spIdx];
        if (!spB) return spA;
        const sub = interpolateSubpaths(spA.subpaths, spB.subpaths, easedT);
        return sub ? { ...spA, subpaths: sub } : spA;
      });

      const fills = elA.fills.map((fA, fIdx) => {
        const fB = elB.fills[fIdx];
        if (fA.type === 'solid' && fB && fB.type === 'solid') {
          return {
            ...fA,
            color: interpolateHexColor(fA.color, fB.color, easedT),
            alpha: fA.alpha + (fB.alpha - fA.alpha) * easedT,
          };
        }
        return fA;
      });

      const strokes = elA.strokes.map((sA, sIdx) => {
        const sB = elB.strokes[sIdx];
        if (!sB) return sA;
        return {
          ...sA,
          color: interpolateHexColor(sA.color, sB.color, easedT),
          alpha: sA.alpha + (sB.alpha - sA.alpha) * easedT,
          weight: sA.weight + (sB.weight - sA.weight) * easedT,
        };
      });

      const morphed: FlaShapeElement = {
        ...elA,
        matrix: mat,
        fills,
        strokes,
        fillPaths,
        strokePaths,
      };
      return morphed;
    });

    return { keyframe, nextKeyframe, elements: interpolated, isTweening: true };
  }

  return { keyframe, nextKeyframe, elements: keyframe.elements, isTweening: false };
}

// ============================================================================
// TIMELINE EDITING OPERATIONS (F5, F6, F7, Tweening, Layers)
// ============================================================================

function normalizeFrames(frames: FlaFrame[]): FlaFrame[] {
  const sorted = [...frames].sort((a, b) => a.index - b.index);
  if (sorted.length === 0) {
    return [{ index: 0, duration: 1, tweenType: 'none', acceleration: 0, elements: [] }];
  }
  return sorted;
}

export function insertFrameAt(
  timeline: FlaTimeline,
  layerId: string,
  frameIndex: number
): FlaTimeline {
  return {
    ...timeline,
    layers: timeline.layers.map((layer) => {
      if (layer.id !== layerId) return layer;
      const frames = layer.frames.map((f) => ({ ...f }));
      const end = getLayerEndFrame(layer);

      if (frameIndex >= end) {
        // Extend the last frame to reach frameIndex
        const last = frames[frames.length - 1];
        last.duration = frameIndex - last.index + 1;
        return { ...layer, frames };
      }

      const newFrames: FlaFrame[] = [];
      for (const f of frames) {
        if (frameIndex >= f.index && frameIndex < f.index + f.duration) {
          newFrames.push({ ...f, duration: f.duration + 1 });
        } else if (f.index > frameIndex) {
          newFrames.push({ ...f, index: f.index + 1 });
        } else {
          newFrames.push(f);
        }
      }
      return { ...layer, frames: normalizeFrames(newFrames) };
    }),
  };
}

export function removeFrameAt(
  timeline: FlaTimeline,
  layerId: string,
  frameIndex: number
): FlaTimeline {
  return {
    ...timeline,
    layers: timeline.layers.map((layer) => {
      if (layer.id !== layerId) return layer;
      const newFrames: FlaFrame[] = [];
      let shifted = false;

      for (const f of layer.frames) {
        if (frameIndex >= f.index && frameIndex < f.index + f.duration) {
          if (f.duration > 1) {
            newFrames.push({ ...f, duration: f.duration - 1 });
            shifted = true;
          } else if (layer.frames.length > 1) {
            // Remove single-frame keyframe and pull subsequent frames left
            shifted = true;
          } else {
            newFrames.push({ ...f, elements: [] });
          }
        } else if (shifted) {
          newFrames.push({ ...f, index: Math.max(0, f.index - 1) });
        } else {
          newFrames.push(f);
        }
      }

      // Re-pack indexes contiguously if a single keyframe was deleted
      const repacked: FlaFrame[] = [];
      let cursor = 0;
      for (const f of newFrames) {
        repacked.push({ ...f, index: cursor });
        cursor += Math.max(1, f.duration);
      }

      return { ...layer, frames: normalizeFrames(repacked) };
    }),
  };
}

export function insertKeyframeAt(
  timeline: FlaTimeline,
  layerId: string,
  frameIndex: number,
  blank = false
): FlaTimeline {
  return {
    ...timeline,
    layers: timeline.layers.map((layer) => {
      if (layer.id !== layerId) return layer;
      const frames = layer.frames.map((f) => ({ ...f }));
      const end = getLayerEndFrame(layer);

      // Past the end of layer: extend previous frame up to frameIndex - 1, add new keyframe at frameIndex
      if (frameIndex >= end) {
        const last = frames[frames.length - 1];
        const gap = frameIndex - (last.index + last.duration);
        if (gap > 0) {
          last.duration += gap;
        }
        frames.push({
          index: frameIndex,
          duration: 1,
          tweenType: 'none',
          acceleration: 0,
          elements: blank ? [] : deepCloneElements(last.elements),
        });
        return { ...layer, frames: normalizeFrames(frames) };
      }

      // Find containing frame
      const targetIdx = frames.findIndex(
        (f) => frameIndex >= f.index && frameIndex < f.index + f.duration
      );
      if (targetIdx === -1) return layer;

      const target = frames[targetIdx];
      if (target.index === frameIndex) {
        if (blank) {
          frames[targetIdx] = { ...target, elements: [], tweenType: 'none' };
        }
        return { ...layer, frames };
      }

      // Evaluate tweened state at frameIndex so inserting a keyframe mid-tween preserves interpolated pose!
      const evaluated = evaluateLayerAtFrame(layer, frameIndex);
      const firstDur = frameIndex - target.index;
      const secondDur = target.duration - firstDur;

      const updatedFirst: FlaFrame = { ...target, duration: firstDur };
      const newKf: FlaFrame = {
        index: frameIndex,
        duration: secondDur,
        tweenType: target.tweenType,
        acceleration: target.acceleration,
        elements: blank ? [] : deepCloneElements(evaluated.elements),
      };

      frames.splice(targetIdx, 1, updatedFirst, newKf);
      return { ...layer, frames: normalizeFrames(frames) };
    }),
  };
}

export function clearKeyframeAt(
  timeline: FlaTimeline,
  layerId: string,
  frameIndex: number
): FlaTimeline {
  return {
    ...timeline,
    layers: timeline.layers.map((layer) => {
      if (layer.id !== layerId) return layer;
      const idx = layer.frames.findIndex(
        (f) => frameIndex >= f.index && frameIndex < f.index + f.duration
      );
      if (idx <= 0) return layer; // Can't clear frame 0 keyframe, only clear contents
      const frames = layer.frames.map((f) => ({ ...f }));
      const removed = frames[idx];
      frames[idx - 1].duration += removed.duration;
      frames.splice(idx, 1);
      return { ...layer, frames: normalizeFrames(frames) };
    }),
  };
}

export function setFrameTween(
  timeline: FlaTimeline,
  layerId: string,
  frameIndex: number,
  tweenType: FlaFrame['tweenType'],
  acceleration?: number
): FlaTimeline {
  return {
    ...timeline,
    layers: timeline.layers.map((layer) => {
      if (layer.id !== layerId) return layer;
      return {
        ...layer,
        frames: layer.frames.map((f) => {
          if (frameIndex >= f.index && frameIndex < f.index + f.duration) {
            return {
              ...f,
              tweenType,
              acceleration: acceleration ?? f.acceleration,
            };
          }
          return f;
        }),
      };
    }),
  };
}

export function updateElementsAtFrame(
  timeline: FlaTimeline,
  layerId: string,
  frameIndex: number,
  updater: (elements: FlaElement[]) => FlaElement[]
): FlaTimeline {
  // Ensure there is a keyframe at frameIndex if we are inside a tweened span or non-keyframe,
  // or update the owning keyframe if it's a static frame span
  const layer = timeline.layers.find((l) => l.id === layerId);
  if (!layer) return timeline;

  const { keyframe } = findFrameAt(layer, frameIndex);
  let targetTimeline = timeline;
  if (!keyframe || (keyframe.index !== frameIndex && keyframe.tweenType !== 'none')) {
    targetTimeline = insertKeyframeAt(timeline, layerId, frameIndex, false);
  }

  return {
    ...targetTimeline,
    layers: targetTimeline.layers.map((l) => {
      if (l.id !== layerId) return l;
      return {
        ...l,
        frames: l.frames.map((f) => {
          if (frameIndex >= f.index && frameIndex < f.index + f.duration) {
            return { ...f, elements: updater(f.elements) };
          }
          return f;
        }),
      };
    }),
  };
}

export function addLayerToTimeline(
  timeline: FlaTimeline,
  name?: string,
  layerType: FlaLayer['layerType'] = 'normal'
): { timeline: FlaTimeline; newLayerId: string } {
  const palette = ['#4F80FF', '#FF4F4F', '#4FD28E', '#F59E0B', '#A855F7', '#06B6D4'];
  const total = getTimelineTotalFrames(timeline);
  const newId = nextId('layer');
  const newLayer: FlaLayer = {
    id: newId,
    name: name || `Layer ${timeline.layers.length + 1}`,
    color: palette[timeline.layers.length % palette.length],
    visible: true,
    locked: false,
    outline: false,
    layerType,
    frames: [
      {
        index: 0,
        duration: total,
        tweenType: 'none',
        acceleration: 0,
        elements: [],
      },
    ],
  };

  return {
    timeline: {
      ...timeline,
      layers: [newLayer, ...timeline.layers],
    },
    newLayerId: newId,
  };
}

export function cloneElementWithOffset(el: FlaElement, dx = 20, dy = 20): FlaElement {
  const copy = deepCloneElement(el);
  copy.id = nextId(copy.kind);
  copy.matrix = cloneMatrix(copy.matrix);
  copy.matrix.tx += dx;
  copy.matrix.ty += dy;
  return copy;
}
