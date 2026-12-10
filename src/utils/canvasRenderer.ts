import type {
  BoundsBox,
  FlaBitmapItem,
  FlaElement,
  FlaFillStyle,
  FlaFilter,
  FlaLayer,
  FlaLibraryItem,
  FlaProject,
  FlaShapeElement,
  FlaSymbolItem,
  FlaTextElement,
  FlaTimeline,
  Point2D,
  RenderQuality,
  VectorSegment,
} from '../types/fla';
import { nextId } from './flaParser';
import { IDENTITY_MATRIX, invertMatrix, transformPoint } from './matrixMath';
import { evaluateLayerAtFrame, getTimelineTotalFrames } from './timelineEngine';

const imageCache = new Map<string, HTMLImageElement>();
const rgbaCache = new Map<string, string>();
const libraryLookupCache = new WeakMap<
  Record<string, FlaLibraryItem>,
  Map<string, FlaLibraryItem | null>
>();

interface CompiledShapePaths {
  fills: Array<Path2D | null>;
  strokes: Array<Path2D | null>;
}
const compiledShapeCache = new WeakMap<FlaShapeElement, CompiledShapePaths>();

interface CachedSymbolSprite {
  canvas: HTMLCanvasElement;
  bx: number;
  by: number;
  bw: number;
  bh: number;
  byteSize: number;
  lastUsed: number;
}
const symbolSpriteCache = new WeakMap<
  Record<string, FlaLibraryItem>,
  Map<string, CachedSymbolSprite>
>();
const MAX_SPRITE_CACHE_BYTES = 48 * 1024 * 1024;
let spriteUseClock = 0;

function cleanLookupKey(s: string): string {
  let out = s.normalize('NFC').replace(/\\/g, '/').replace(/^\.\//, '').replace(/\.xml$/i, '');
  try {
    out = decodeURIComponent(out);
  } catch {
    // ignore
  }
  return out.normalize('NFC').toLowerCase();
}

function stripBitmapExt(s: string): string {
  return s.replace(/\.(png|jpe?g|gif|webp|bmp|svg)$/i, '');
}

export function resolveLibraryItem(
  library: Record<string, FlaLibraryItem>,
  name: string
): FlaLibraryItem | undefined {
  if (!name) return undefined;
  if (library[name]) return library[name];
  const nfc = name.normalize('NFC');
  if (library[nfc]) return library[nfc];

  let cache = libraryLookupCache.get(library);
  if (!cache) {
    cache = new Map();
    libraryLookupCache.set(library, cache);
  }
  const cached = cache.get(name);
  if (cached !== undefined) return cached ?? undefined;

  const norm = nfc.replace(/\\/g, '/').replace(/^\.\//, '').replace(/\.xml$/i, '');
  if (library[norm]) {
    cache.set(name, library[norm]);
    return library[norm];
  }
  let decoded = norm;
  try {
    decoded = decodeURIComponent(norm).normalize('NFC');
  } catch {
    // ignore
  }
  if (library[decoded]) {
    cache.set(name, library[decoded]);
    return library[decoded];
  }

  const lower = cleanLookupKey(decoded);
  const lowerNoExt = stripBitmapExt(lower);
  const lowerBase = lower.split('/').pop() || lower;
  const lowerBaseNoExt = stripBitmapExt(lowerBase);
  const entries = Object.entries(library);

  const itemCandidates = (k: string, v: FlaLibraryItem): string[] => {
    const raw: string[] = [k];
    if (v.href) raw.push(v.href);
    if (v.aliases) raw.push(...v.aliases);
    return raw.map(cleanLookupKey);
  };

  for (const [k, v] of entries) {
    const cands = itemCandidates(k, v);
    if (cands.includes(lower)) {
      cache.set(name, v);
      return v;
    }
  }

  for (const [k, v] of entries) {
    if (v.kind !== 'bitmap') continue;
    const cands = itemCandidates(k, v).map(stripBitmapExt);
    if (cands.includes(lowerNoExt)) {
      cache.set(name, v);
      return v;
    }
  }

  for (const [k, v] of entries) {
    const cands = itemCandidates(k, v);
    for (const c of cands) {
      if (
        c.endsWith('/' + lower) ||
        lower.endsWith('/' + c) ||
        c === lowerBase ||
        (v.kind === 'bitmap' &&
          (stripBitmapExt(c) === lowerBaseNoExt || stripBitmapExt(c).endsWith('/' + lowerBaseNoExt)))
      ) {
        cache.set(name, v);
        return v;
      }
    }
  }

  cache.set(name, null);
  return undefined;
}

function getCachedImage(
  dataUrl: string,
  onLoad?: () => void,
  assetTracker?: { missing: boolean }
): HTMLImageElement | null {
  if (!dataUrl) return null;
  let img = imageCache.get(dataUrl);
  if (!img) {
    img = new Image();
    img.onload = () => {
      if (onLoad) onLoad();
    };
    img.src = dataUrl;
    imageCache.set(dataUrl, img);
  }
  if (img.complete && img.naturalWidth > 0) {
    return img;
  }
  if (assetTracker) assetTracker.missing = true;
  return null;
}

export async function preloadLibraryImages(
  library: Record<string, FlaLibraryItem>
): Promise<void> {
  const jobs: Promise<void>[] = [];
  for (const item of Object.values(library)) {
    if (item.kind !== 'bitmap' || !item.dataUrl) continue;
    let img = imageCache.get(item.dataUrl);
    if (!img) {
      img = new Image();
      img.src = item.dataUrl;
      imageCache.set(item.dataUrl, img);
    }
    if (img.complete && img.naturalWidth > 0) continue;
    jobs.push(
      new Promise<void>((resolve) => {
        const done = () => resolve();
        img!.addEventListener('load', done, { once: true });
        img!.addEventListener('error', done, { once: true });
        if (typeof img!.decode === 'function') {
          img!.decode().then(done).catch(() => {});
        }
      })
    );
  }
  if (jobs.length > 0) {
    await Promise.all(jobs);
  }
}

function hexToRgba(hex: string, alpha = 1): string {
  const qAlpha = Math.round(Math.max(0, Math.min(1, alpha)) * 1000) / 1000;
  const key = `${hex}_${qAlpha}`;
  const hit = rgbaCache.get(key);
  if (hit) return hit;

  const clean = hex.replace('#', '');
  let res: string;
  if (clean.length !== 6) {
    res = `rgba(0,0,0,${qAlpha})`;
  } else {
    const r = parseInt(clean.slice(0, 2), 16);
    const g = parseInt(clean.slice(2, 4), 16);
    const b = parseInt(clean.slice(4, 6), 16);
    res = qAlpha >= 1 ? `#${clean}` : `rgba(${r},${g},${b},${qAlpha})`;
  }
  if (rgbaCache.size > 4096) rgbaCache.clear();
  rgbaCache.set(key, res);
  return res;
}

function buildPath2D(subpaths: VectorSegment[][], close = false): Path2D | null {
  if (typeof Path2D === 'undefined') return null;
  const p = new Path2D();
  for (const sp of subpaths) {
    for (const seg of sp) {
      if (seg.type === 'M') {
        p.moveTo(seg.x, seg.y);
      } else if (seg.type === 'L') {
        p.lineTo(seg.x, seg.y);
      } else if (seg.type === 'Q') {
        p.quadraticCurveTo(seg.cx, seg.cy, seg.x, seg.y);
      }
    }
    if (close) p.closePath();
  }
  return p;
}

function getCompiledShape(el: FlaShapeElement): CompiledShapePaths {
  const existing = compiledShapeCache.get(el);
  if (existing) return existing;
  const compiled: CompiledShapePaths = {
    fills: el.fillPaths.map((fp) => buildPath2D(fp.subpaths, true)),
    strokes: el.strokePaths.map((sp) => buildPath2D(sp.subpaths, false)),
  };
  compiledShapeCache.set(el, compiled);
  return compiled;
}

function traceSubpaths(ctx: CanvasRenderingContext2D, subpaths: VectorSegment[][], close = false) {
  ctx.beginPath();
  for (const sp of subpaths) {
    for (const seg of sp) {
      if (seg.type === 'M') {
        ctx.moveTo(seg.x, seg.y);
      } else if (seg.type === 'L') {
        ctx.lineTo(seg.x, seg.y);
      } else if (seg.type === 'Q') {
        ctx.quadraticCurveTo(seg.cx, seg.cy, seg.x, seg.y);
      }
    }
    if (close) ctx.closePath();
  }
}

function fillPathWithStyle(
  ctx: CanvasRenderingContext2D,
  subpaths: VectorSegment[][],
  compiledPath: Path2D | null,
  fill: FlaFillStyle,
  library: Record<string, FlaLibraryItem>,
  tintColor?: string,
  onAssetLoad?: () => void,
  assetTracker?: { missing: boolean }
) {
  if (tintColor) {
    ctx.fillStyle = hexToRgba(tintColor, 0.35);
    if (compiledPath) ctx.fill(compiledPath, 'evenodd');
    else {
      traceSubpaths(ctx, subpaths, true);
      ctx.fill('evenodd');
    }
    return;
  }

  if (fill.type === 'solid') {
    ctx.fillStyle = hexToRgba(fill.color, fill.alpha);
    if (compiledPath) ctx.fill(compiledPath, 'evenodd');
    else {
      traceSubpaths(ctx, subpaths, true);
      ctx.fill('evenodd');
    }
    return;
  }

  if (fill.type === 'linear' || fill.type === 'radial') {
    if (fill.entries.length === 0) {
      ctx.fillStyle = '#888888';
      if (compiledPath) ctx.fill(compiledPath, 'evenodd');
      else {
        traceSubpaths(ctx, subpaths, true);
        ctx.fill('evenodd');
      }
      return;
    }

    const m = fill.matrix;
    const det = m.a * m.d - m.b * m.c;
    if (!Number.isFinite(det) || Math.abs(det) < 1e-7) {
      ctx.fillStyle = hexToRgba(fill.entries[0].color, fill.entries[0].alpha);
      if (compiledPath) ctx.fill(compiledPath, 'evenodd');
      else {
        traceSubpaths(ctx, subpaths, true);
        ctx.fill('evenodd');
      }
      return;
    }

    // Build path in element coordinates first, then transform gradient matrix into Flash gradient space
    // so elliptical, skewed, and focal radial gradients match Flash pixel-for-pixel.
    traceSubpaths(ctx, subpaths, true);
    ctx.save();
    ctx.transform(m.a, m.b, m.c, m.d, m.tx, m.ty);
    const grad =
      fill.type === 'linear'
        ? ctx.createLinearGradient(-819.2, 0, 819.2, 0)
        : ctx.createRadialGradient(
            Math.max(-800, Math.min(800, (fill.focalPointRatio ?? 0) * 819.2)),
            0,
            0,
            0,
            0,
            819.2
          );
    for (const e of fill.entries) {
      grad.addColorStop(Math.max(0, Math.min(1, e.ratio)), hexToRgba(e.color, e.alpha));
    }
    ctx.fillStyle = grad;
    ctx.fill('evenodd');
    ctx.restore();
    return;
  }

  if (fill.type === 'bitmap') {
    const bmp = resolveLibraryItem(library, fill.bitmapPath) as FlaBitmapItem | undefined;
    if (bmp && bmp.kind === 'bitmap') {
      const img = getCachedImage(bmp.dataUrl, onAssetLoad, assetTracker);
      if (img) {
        const pat = ctx.createPattern(img, 'repeat');
        if (pat) {
          if (typeof pat.setTransform === 'function' && fill.matrix && typeof DOMMatrix !== 'undefined') {
            pat.setTransform(
              new DOMMatrix([
                fill.matrix.a / 20,
                fill.matrix.b / 20,
                fill.matrix.c / 20,
                fill.matrix.d / 20,
                fill.matrix.tx,
                fill.matrix.ty,
              ])
            );
          }
          ctx.fillStyle = pat;
          if (compiledPath) ctx.fill(compiledPath, 'evenodd');
          else {
            traceSubpaths(ctx, subpaths, true);
            ctx.fill('evenodd');
          }
          return;
        }
      }
    }
  }

  ctx.fillStyle = '#888888';
  if (compiledPath) ctx.fill(compiledPath, 'evenodd');
  else {
    traceSubpaths(ctx, subpaths, true);
    ctx.fill('evenodd');
  }
}

export interface RenderOptions {
  outlineColor?: string;
  tintColor?: string;
  alpha?: number;
  showGuides?: boolean;
  onAssetLoad?: () => void;
  depth?: number;
  keyframeStartIndex?: number;
  quality?: RenderQuality;
  assetTracker?: { missing: boolean };
  disableSpriteCache?: boolean;
}

function mapBlendMode(mode?: string): GlobalCompositeOperation {
  switch (mode) {
    case 'multiply':
      return 'multiply';
    case 'screen':
      return 'screen';
    case 'lighten':
      return 'lighten';
    case 'darken':
      return 'darken';
    case 'difference':
    case 'invert':
      return 'difference';
    case 'add':
      return 'lighter';
    case 'overlay':
      return 'overlay';
    case 'hardlight':
      return 'hard-light';
    default:
      return 'source-over';
  }
}

function buildCanvasFilterString(filters?: FlaFilter[]): string {
  if (!filters || filters.length === 0) return 'none';
  const parts: string[] = [];
  for (const f of filters) {
    if (f.type === 'blur') {
      const r = Math.max(0, (f.blurX + f.blurY) * 0.25);
      if (r > 0.1) parts.push(`blur(${r.toFixed(2)}px)`);
    } else if (f.type === 'dropShadow') {
      const rad = (f.angle * Math.PI) / 180;
      const dx = Math.cos(rad) * f.distance;
      const dy = Math.sin(rad) * f.distance;
      const blur = Math.max(0, (f.blurX + f.blurY) * 0.35);
      parts.push(
        `drop-shadow(${dx.toFixed(1)}px ${dy.toFixed(1)}px ${blur.toFixed(1)}px ${hexToRgba(f.color, f.alpha)})`
      );
    } else if (f.type === 'glow') {
      const blur = Math.max(0, (f.blurX + f.blurY) * 0.35);
      parts.push(`drop-shadow(0px 0px ${blur.toFixed(1)}px ${hexToRgba(f.color, f.alpha)})`);
    }
  }
  return parts.length > 0 ? parts.join(' ') : 'none';
}

let scratchCanvas: HTMLCanvasElement | null = null;
let ssaaCanvas: HTMLCanvasElement | null = null;

function getScratchCanvas(): HTMLCanvasElement | null {
  if (typeof document === 'undefined') return null;
  if (!scratchCanvas) {
    scratchCanvas = document.createElement('canvas');
  }
  return scratchCanvas;
}

function getSsaaCanvas(): HTMLCanvasElement | null {
  if (typeof document === 'undefined') return null;
  if (!ssaaCanvas) {
    ssaaCanvas = document.createElement('canvas');
  }
  return ssaaCanvas;
}

function getSymbolFrameLocalBounds(
  symbol: FlaSymbolItem,
  frameIndex: number,
  library: Record<string, FlaLibraryItem>,
  depth: number
): BoundsBox | null {
  const b = { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity };
  for (const layer of symbol.timeline.layers) {
    if (layer.layerType === 'folder' || layer.layerType === 'guide' || layer.layerType === 'mask') continue;
    const ev = evaluateLayerAtFrame(layer, frameIndex);
    for (const child of ev.elements) {
      const cb = getElementWorldBounds(child, library, depth + 1);
      expandBounds(b, { x: cb.x, y: cb.y });
      expandBounds(b, { x: cb.x + cb.width, y: cb.y + cb.height });
    }
  }
  if (!Number.isFinite(b.minX)) return null;
  return {
    x: b.minX,
    y: b.minY,
    width: Math.max(4, b.maxX - b.minX),
    height: Math.max(4, b.maxY - b.minY),
  };
}

function getOrBuildSymbolSprite(
  library: Record<string, FlaLibraryItem>,
  symbol: FlaSymbolItem,
  symFrame: number,
  lodScale: number,
  depth: number,
  quality: RenderQuality,
  onAssetLoad?: () => void
): CachedSymbolSprite | null {
  if (typeof document === 'undefined') return null;

  let libMap = symbolSpriteCache.get(library);
  if (!libMap) {
    libMap = new Map();
    symbolSpriteCache.set(library, libMap);
  }

  const key = `${symbol.name}@${symFrame}@${lodScale}`;
  const cached = libMap.get(key);
  if (cached) {
    cached.lastUsed = ++spriteUseClock;
    return cached;
  }

  const bounds = getSymbolFrameLocalBounds(symbol, symFrame, library, depth);
  if (!bounds) return null;

  const pad = 20;
  const bx = bounds.x - pad;
  const by = bounds.y - pad;
  const bw = bounds.width + pad * 2;
  const bh = bounds.height + pad * 2;
  const pxW = Math.min(1600, Math.max(8, Math.ceil(bw * lodScale)));
  const pxH = Math.min(1600, Math.max(8, Math.ceil(bh * lodScale)));
  if (pxW <= 0 || pxH <= 0) return null;

  const off = document.createElement('canvas');
  off.width = pxW;
  off.height = pxH;
  const octx = off.getContext('2d');
  if (!octx) return null;

  octx.imageSmoothingEnabled = true;
  octx.imageSmoothingQuality = quality === 'ultra' ? 'high' : 'medium';

  const tracker = { missing: false };
  octx.save();
  octx.scale(pxW / bw, pxH / bh);
  octx.translate(-bx, -by);
  renderTimeline(octx, symbol.timeline, symFrame, library, {
    quality,
    onAssetLoad,
    depth: depth + 1,
    assetTracker: tracker,
  });
  octx.restore();

  if (tracker.missing) {
    return null;
  }

  const entry: CachedSymbolSprite = {
    canvas: off,
    bx,
    by,
    bw,
    bh,
    byteSize: pxW * pxH * 4,
    lastUsed: ++spriteUseClock,
  };
  libMap.set(key, entry);

  // Enforce memory budget via LRU eviction
  let totalBytes = 0;
  for (const s of libMap.values()) totalBytes += s.byteSize;
  if (totalBytes > MAX_SPRITE_CACHE_BYTES || libMap.size > 320) {
    const sorted = Array.from(libMap.entries()).sort((a, b) => a[1].lastUsed - b[1].lastUsed);
    for (const [evictKey, evictVal] of sorted) {
      if (totalBytes <= MAX_SPRITE_CACHE_BYTES * 0.75 && libMap.size <= 240) break;
      libMap.delete(evictKey);
      totalBytes -= evictVal.byteSize;
    }
  }

  return entry;
}

function quantizeLodScale(rawScale: number, quality: RenderQuality): number {
  const mult = quality === 'ultra' ? 2.0 : quality === 'high' ? 1.25 : 0.75;
  const target = rawScale * mult;
  if (target <= 0.65) return 0.5;
  if (target <= 1.25) return 1;
  if (target <= 2.3) return 2;
  return 3.5;
}

export function renderElement(
  ctx: CanvasRenderingContext2D,
  el: FlaElement,
  library: Record<string, FlaLibraryItem>,
  parentFrameIndex: number,
  opts: RenderOptions = {}
) {
  const depth = opts.depth ?? 0;
  if (depth > 24) return;
  const quality: RenderQuality = opts.quality ?? 'high';

  ctx.save();
  ctx.transform(el.matrix.a, el.matrix.b, el.matrix.c, el.matrix.d, el.matrix.tx, el.matrix.ty);

  if (el.kind === 'shape') {
    const compiled = getCompiledShape(el);
    if (!opts.outlineColor) {
      for (let i = 0; i < el.fillPaths.length; i++) {
        const fp = el.fillPaths[i];
        const fillStyle = el.fills.find((f) => f.index === fp.fillStyleIndex) ?? el.fills[0];
        if (!fillStyle) continue;
        fillPathWithStyle(
          ctx,
          fp.subpaths,
          compiled.fills[i] ?? null,
          fillStyle,
          library,
          opts.tintColor,
          opts.onAssetLoad,
          opts.assetTracker
        );
      }
    }

    for (let i = 0; i < el.strokePaths.length; i++) {
      const sp = el.strokePaths[i];
      const strokeStyle = el.strokes.find((s) => s.index === sp.strokeStyleIndex) ?? el.strokes[0];
      if (!strokeStyle && !opts.outlineColor) continue;
      ctx.strokeStyle = opts.outlineColor
        ? opts.outlineColor
        : opts.tintColor
        ? hexToRgba(opts.tintColor, 0.7)
        : hexToRgba(strokeStyle!.color, strokeStyle!.alpha);
      ctx.lineWidth = opts.outlineColor ? 1.25 : Math.max(0.5, strokeStyle?.weight ?? 1);
      ctx.lineCap = strokeStyle?.caps === 'square' ? 'square' : strokeStyle?.caps === 'none' ? 'butt' : 'round';
      ctx.lineJoin = strokeStyle?.joints === 'miter' ? 'miter' : strokeStyle?.joints === 'bevel' ? 'bevel' : 'round';
      ctx.miterLimit = 4;
      const p = compiled.strokes[i];
      if (p) {
        ctx.stroke(p);
      } else {
        traceSubpaths(ctx, sp.subpaths, false);
        ctx.stroke();
      }
    }

    if (opts.outlineColor && el.strokePaths.length === 0) {
      for (let i = 0; i < el.fillPaths.length; i++) {
        ctx.strokeStyle = opts.outlineColor;
        ctx.lineWidth = 1.25;
        const p = compiled.fills[i];
        if (p) ctx.stroke(p);
        else {
          traceSubpaths(ctx, el.fillPaths[i].subpaths, true);
          ctx.stroke();
        }
      }
    }
  } else if (el.kind === 'symbol') {
    const item = resolveLibraryItem(library, el.libraryItemName);
    if (item && item.kind === 'symbol') {
      const total = Math.max(1, getTimelineTotalFrames(item.timeline));
      const elapsed =
        el.symbolType === 'graphic'
          ? Math.max(0, parentFrameIndex - (opts.keyframeStartIndex ?? 0))
          : parentFrameIndex;

      let symFrame = Math.min(total - 1, Math.max(0, el.firstFrame));
      if (el.symbolType === 'button') {
        symFrame = 0;
      } else if (el.loop === 'loop') {
        symFrame = (Math.max(0, el.firstFrame) + elapsed) % total;
      } else if (el.loop === 'play once') {
        symFrame = Math.min(total - 1, Math.max(0, el.firstFrame) + elapsed);
      }

      const prevAlpha = ctx.globalAlpha;
      const prevComp = ctx.globalCompositeOperation;
      const prevFilter = 'filter' in ctx ? ctx.filter : 'none';
      ctx.globalAlpha = prevAlpha * Math.max(0, Math.min(1, el.alphaMultiplier));
      if (el.blendMode && !opts.outlineColor) {
        ctx.globalCompositeOperation = mapBlendMode(el.blendMode);
      }
      if (quality !== 'draft' && !opts.outlineColor && !opts.tintColor && el.filters?.length && 'filter' in ctx) {
        ctx.filter = buildCanvasFilterString(el.filters);
      }

      const hasTint = Boolean(el.tintColor && (el.tintMultiplier ?? 0) > 0.005);
      const hasBrightness = typeof el.brightness === 'number' && Math.abs(el.brightness) > 0.005;
      const hasChannelTransform =
        (el.redMultiplier !== undefined && Math.abs(el.redMultiplier - 1) > 0.005) ||
        (el.greenMultiplier !== undefined && Math.abs(el.greenMultiplier - 1) > 0.005) ||
        (el.blueMultiplier !== undefined && Math.abs(el.blueMultiplier - 1) > 0.005) ||
        (el.redOffset !== undefined && Math.abs(el.redOffset) > 0.5) ||
        (el.greenOffset !== undefined && Math.abs(el.greenOffset) > 0.5) ||
        (el.blueOffset !== undefined && Math.abs(el.blueOffset) > 0.5) ||
        (el.alphaOffset !== undefined && Math.abs(el.alphaOffset) > 0.5);

      const canUseSpriteCache =
        quality !== 'draft' &&
        !opts.disableSpriteCache &&
        !opts.outlineColor &&
        !opts.tintColor &&
        !hasTint &&
        !hasBrightness &&
        !hasChannelTransform &&
        depth <= 3;

      let drewFromSprite = false;
      if (canUseSpriteCache) {
        const ctm = typeof ctx.getTransform === 'function' ? ctx.getTransform() : null;
        const worldScale = ctm
          ? Math.max(Math.hypot(ctm.a, ctm.b), Math.hypot(ctm.c, ctm.d))
          : 1;
        const lod = quantizeLodScale(worldScale, quality);
        const sprite = getOrBuildSymbolSprite(
          library,
          item,
          symFrame,
          lod,
          depth,
          quality,
          opts.onAssetLoad
        );
        if (sprite) {
          ctx.drawImage(sprite.canvas, sprite.bx, sprite.by, sprite.bw, sprite.bh);
          drewFromSprite = true;
        }
      }

      let drewWithEffects = false;
      if (!drewFromSprite && !opts.outlineColor && !opts.tintColor && (hasTint || hasBrightness || hasChannelTransform)) {
        const bounds = getSymbolFrameLocalBounds(item, symFrame, library, depth);
        const off = getScratchCanvas();
        if (bounds && off) {
          const pad = 24;
          const bx = bounds.x - pad;
          const by = bounds.y - pad;
          const bw = bounds.width + pad * 2;
          const bh = bounds.height + pad * 2;
          const axisScale = Math.max(Math.hypot(el.matrix.a, el.matrix.b), Math.hypot(el.matrix.c, el.matrix.d));
          const resScale = Math.max(1, Math.min(quality === 'ultra' ? 2.5 : 2, axisScale || 1));
          const pxW = Math.min(1600, Math.max(8, Math.ceil(bw * resScale)));
          const pxH = Math.min(1600, Math.max(8, Math.ceil(bh * resScale)));

          if (off.width !== pxW) off.width = pxW;
          if (off.height !== pxH) off.height = pxH;
          const octx = off.getContext('2d');
          if (octx) {
            octx.setTransform(1, 0, 0, 1, 0, 0);
            octx.clearRect(0, 0, pxW, pxH);
            octx.save();
            octx.scale(pxW / bw, pxH / bh);
            octx.translate(-bx, -by);
            renderTimeline(octx, item.timeline, symFrame, library, {
              ...opts,
              keyframeStartIndex: undefined,
              depth: depth + 1,
            });
            octx.restore();

            if (hasChannelTransform) {
              try {
                const imgData = octx.getImageData(0, 0, pxW, pxH);
                const d = imgData.data;
                const rm = el.redMultiplier ?? 1;
                const gm = el.greenMultiplier ?? 1;
                const bm = el.blueMultiplier ?? 1;
                const ro = el.redOffset ?? 0;
                const go = el.greenOffset ?? 0;
                const bo = el.blueOffset ?? 0;
                const ao = el.alphaOffset ?? 0;
                for (let p = 0; p < d.length; p += 4) {
                  if (d[p + 3] === 0 && ao <= 0) continue;
                  d[p] = Math.max(0, Math.min(255, d[p] * rm + ro));
                  d[p + 1] = Math.max(0, Math.min(255, d[p + 1] * gm + go));
                  d[p + 2] = Math.max(0, Math.min(255, d[p + 2] * bm + bo));
                  if (ao !== 0) {
                    d[p + 3] = Math.max(0, Math.min(255, d[p + 3] + ao));
                  }
                }
                octx.putImageData(imgData, 0, 0);
              } catch {
                // ignore if canvas is tainted
              }
            }

            if (hasTint && el.tintColor) {
              octx.save();
              octx.globalCompositeOperation = 'source-atop';
              octx.fillStyle = hexToRgba(
                el.tintColor,
                Math.max(0, Math.min(1, el.tintMultiplier ?? 1))
              );
              octx.fillRect(0, 0, pxW, pxH);
              octx.restore();
            }

            if (hasBrightness && el.brightness) {
              octx.save();
              octx.globalCompositeOperation = 'source-atop';
              octx.fillStyle =
                el.brightness > 0
                  ? hexToRgba('#FFFFFF', Math.min(1, el.brightness))
                  : hexToRgba('#000000', Math.min(1, -el.brightness));
              octx.fillRect(0, 0, pxW, pxH);
              octx.restore();
            }

            ctx.drawImage(off, bx, by, bw, bh);
            drewWithEffects = true;
          }
        }
      }

      if (!drewFromSprite && !drewWithEffects) {
        renderTimeline(ctx, item.timeline, symFrame, library, {
          ...opts,
          keyframeStartIndex: undefined,
          depth: depth + 1,
        });
      }

      if ('filter' in ctx) ctx.filter = prevFilter;
      ctx.globalCompositeOperation = prevComp;
      ctx.globalAlpha = prevAlpha;
    }
  } else if (el.kind === 'bitmap') {
    const item = resolveLibraryItem(library, el.libraryItemName);
    if (item && item.kind === 'bitmap') {
      const img = getCachedImage(item.dataUrl, opts.onAssetLoad, opts.assetTracker);
      if (img) {
        const drawW = item.width > 0 ? item.width : img.naturalWidth || 100;
        const drawH = item.height > 0 ? item.height : img.naturalHeight || 100;
        if (opts.outlineColor) {
          ctx.strokeStyle = opts.outlineColor;
          ctx.lineWidth = 1.5;
          ctx.strokeRect(0, 0, drawW, drawH);
        } else {
          ctx.drawImage(img, 0, 0, drawW, drawH);
        }
      }
    }
  } else if (el.kind === 'text') {
    const prevFilter = 'filter' in ctx ? ctx.filter : 'none';
    if (quality !== 'draft' && !opts.outlineColor && !opts.tintColor && el.filters?.length && 'filter' in ctx) {
      ctx.filter = buildCanvasFilterString(el.filters);
    }
    if (opts.outlineColor) {
      ctx.strokeStyle = opts.outlineColor;
      ctx.lineWidth = 1;
      ctx.strokeRect(0, 0, el.width, el.height);
    } else {
      ctx.fillStyle = opts.tintColor ? hexToRgba(opts.tintColor, 0.7) : el.color;
      ctx.font = `${el.italic ? 'italic ' : ''}${el.bold ? 'bold ' : ''}${el.fontSize}px "${el.fontFamily}", sans-serif`;
      ctx.textBaseline = 'top';
      ctx.textAlign = el.align;
      const xPos = el.align === 'center' ? el.width / 2 : el.align === 'right' ? el.width : 0;
      const lines = el.text.split('\n');
      lines.forEach((line, idx) => {
        ctx.fillText(line, xPos, idx * el.fontSize * 1.25);
      });
    }
    if ('filter' in ctx) ctx.filter = prevFilter;
  }

  ctx.restore();
}

function traceElementMaskPaths(
  ctx: CanvasRenderingContext2D,
  el: FlaElement,
  library: Record<string, FlaLibraryItem>,
  parentFrameIndex: number,
  keyframeStartIndex: number,
  depth = 0
): boolean {
  if (depth > 10) return false;
  let traced = false;
  ctx.save();
  ctx.transform(el.matrix.a, el.matrix.b, el.matrix.c, el.matrix.d, el.matrix.tx, el.matrix.ty);

  if (el.kind === 'shape') {
    const paths = el.fillPaths.length > 0 ? el.fillPaths : el.strokePaths;
    for (const p of paths) {
      for (const sp of p.subpaths) {
        if (sp.length === 0) continue;
        for (const seg of sp) {
          if (seg.type === 'M') ctx.moveTo(seg.x, seg.y);
          else if (seg.type === 'L') ctx.lineTo(seg.x, seg.y);
          else if (seg.type === 'Q') ctx.quadraticCurveTo(seg.cx, seg.cy, seg.x, seg.y);
        }
        ctx.closePath();
        traced = true;
      }
    }
  } else if (el.kind === 'symbol') {
    const item = resolveLibraryItem(library, el.libraryItemName);
    if (item && item.kind === 'symbol') {
      const total = Math.max(1, getTimelineTotalFrames(item.timeline));
      const elapsed =
        el.symbolType === 'graphic'
          ? Math.max(0, parentFrameIndex - keyframeStartIndex)
          : parentFrameIndex;
      let symFrame = Math.min(total - 1, Math.max(0, el.firstFrame));
      if (el.symbolType === 'button') {
        symFrame = 0;
      } else if (el.loop === 'loop') {
        symFrame = (Math.max(0, el.firstFrame) + elapsed) % total;
      } else if (el.loop === 'play once') {
        symFrame = Math.min(total - 1, Math.max(0, el.firstFrame) + elapsed);
      }

      for (let i = item.timeline.layers.length - 1; i >= 0; i--) {
        const subLayer = item.timeline.layers[i];
        if (!subLayer.visible || subLayer.layerType === 'folder' || subLayer.layerType === 'guide') continue;
        const subEval = evaluateLayerAtFrame(subLayer, symFrame);
        const subKfStart = subEval.keyframe?.index ?? 0;
        for (const child of subEval.elements) {
          if (traceElementMaskPaths(ctx, child, library, symFrame, subKfStart, depth + 1)) {
            traced = true;
          }
        }
      }
    }
  } else if (el.kind === 'bitmap') {
    const item = resolveLibraryItem(library, el.libraryItemName);
    if (item && item.kind === 'bitmap') {
      ctx.rect(0, 0, item.width, item.height);
      traced = true;
    }
  } else if (el.kind === 'text') {
    ctx.rect(0, 0, Math.max(1, el.width), Math.max(1, el.height));
    traced = true;
  }

  ctx.restore();
  return traced;
}

function isLayerEffectivelyVisible(layers: FlaLayer[], layerIdx: number): boolean {
  let cur: FlaLayer | undefined = layers[layerIdx];
  let guard = 0;
  while (cur && guard++ < 16) {
    if (!cur.visible) return false;
    if (cur.parentLayerIndex === undefined || cur.parentLayerIndex < 0 || cur.parentLayerIndex >= layers.length) {
      break;
    }
    const parent: FlaLayer | undefined = layers[cur.parentLayerIndex];
    if (!parent || parent.layerType === 'mask') break;
    cur = parent;
  }
  return true;
}

export function renderTimeline(
  ctx: CanvasRenderingContext2D,
  timeline: FlaTimeline,
  frameIndex: number,
  library: Record<string, FlaLibraryItem>,
  opts: RenderOptions = {}
) {
  const layers = timeline.layers;
  for (let i = layers.length - 1; i >= 0; i--) {
    const layer = layers[i];
    if (!isLayerEffectivelyVisible(layers, i)) continue;
    if (layer.layerType === 'folder') continue;
    if (layer.layerType === 'guide' && !opts.showGuides) continue;
    if (layer.layerType === 'mask') continue;

    let maskLayer: FlaLayer | null = null;
    if (layer.parentLayerIndex !== undefined) {
      const candidate = layers[layer.parentLayerIndex];
      if (candidate && candidate.layerType === 'mask') {
        maskLayer = candidate;
      }
    }

    ctx.save();
    if (maskLayer) {
      const maskEval = evaluateLayerAtFrame(maskLayer, frameIndex);
      if (maskEval.elements.length === 0) {
        ctx.restore();
        continue;
      }
      ctx.beginPath();
      const maskKfStart = maskEval.keyframe?.index ?? 0;
      let hasMaskGeometry = false;
      for (const mEl of maskEval.elements) {
        if (traceElementMaskPaths(ctx, mEl, library, frameIndex, maskKfStart, 0)) {
          hasMaskGeometry = true;
        }
      }
      if (hasMaskGeometry) {
        ctx.clip('evenodd');
      } else {
        ctx.restore();
        continue;
      }
    }

    const evaluated = evaluateLayerAtFrame(layer, frameIndex);
    const layerOutline = opts.outlineColor || (layer.outline ? layer.color : undefined);
    const layerAlpha = layer.layerType === 'guide' ? 0.35 : 1;
    if (layerAlpha < 1) ctx.globalAlpha *= layerAlpha;

    const kfStart = evaluated.keyframe?.index ?? 0;
    for (const el of evaluated.elements) {
      renderElement(ctx, el, library, frameIndex, {
        ...opts,
        outlineColor: layerOutline,
        keyframeStartIndex: kfStart,
      });
    }
    ctx.restore();
  }
}

export function renderProjectFrame(
  ctx: CanvasRenderingContext2D,
  project: FlaProject,
  timeline: FlaTimeline,
  frameIndex: number,
  options: {
    showBackground?: boolean;
    showGuides?: boolean;
    onionSkin?: { enabled: boolean; prev: number; next: number };
    onAssetLoad?: () => void;
    quality?: RenderQuality;
  } = {}
) {
  const quality: RenderQuality = options.quality ?? 'high';
  ctx.imageSmoothingEnabled = quality !== 'draft';
  ctx.imageSmoothingQuality = quality === 'draft' ? 'low' : 'high';

  const drawFrameScene = (targetCtx: CanvasRenderingContext2D, disableSpriteCache = false) => {
    if (options.showBackground !== false) {
      targetCtx.fillStyle = project.backgroundColor || '#FFFFFF';
      targetCtx.fillRect(0, 0, project.width, project.height);
    }

    if (options.onionSkin?.enabled) {
      for (let d = options.onionSkin.prev; d >= 1; d--) {
        const f = frameIndex - d;
        if (f < 0) continue;
        targetCtx.save();
        targetCtx.globalAlpha = 0.16 + (0.14 * (options.onionSkin.prev - d + 1)) / Math.max(1, options.onionSkin.prev);
        renderTimeline(targetCtx, timeline, f, project.library, {
          tintColor: '#3B82F6',
          onAssetLoad: options.onAssetLoad,
          quality,
          disableSpriteCache: true,
        });
        targetCtx.restore();
      }
      for (let d = options.onionSkin.next; d >= 1; d--) {
        const f = frameIndex + d;
        targetCtx.save();
        targetCtx.globalAlpha = 0.16 + (0.14 * (options.onionSkin.next - d + 1)) / Math.max(1, options.onionSkin.next);
        renderTimeline(targetCtx, timeline, f, project.library, {
          tintColor: '#10B981',
          onAssetLoad: options.onAssetLoad,
          quality,
          disableSpriteCache: true,
        });
        targetCtx.restore();
      }
    }

    renderTimeline(targetCtx, timeline, frameIndex, project.library, {
      showGuides: options.showGuides,
      onAssetLoad: options.onAssetLoad,
      quality,
      disableSpriteCache,
    });
  };

  // True 2x SSAA supersampled pass for Ultra quality at standard zoom/export;
  // when zoomed in >= 1.9x, direct vector rasterization is already higher resolution.
  const ctm = typeof ctx.getTransform === 'function' ? ctx.getTransform() : null;
  const currentScale = ctm ? Math.max(Math.hypot(ctm.a, ctm.b), Math.hypot(ctm.c, ctm.d)) : 1;
  if (quality === 'ultra' && currentScale < 1.9 && project.width * 2 <= 3840 && project.height * 2 <= 2160) {
    const ssaa = getSsaaCanvas();
    const sctx = ssaa?.getContext('2d');
    if (ssaa && sctx) {
      const sw = Math.max(2, Math.round(project.width * 2));
      const sh = Math.max(2, Math.round(project.height * 2));
      if (ssaa.width !== sw) ssaa.width = sw;
      if (ssaa.height !== sh) ssaa.height = sh;
      sctx.setTransform(1, 0, 0, 1, 0, 0);
      sctx.clearRect(0, 0, sw, sh);
      sctx.imageSmoothingEnabled = true;
      sctx.imageSmoothingQuality = 'high';
      sctx.save();
      sctx.scale(2, 2);
      drawFrameScene(sctx, false);
      sctx.restore();
      ctx.drawImage(ssaa, 0, 0, project.width, project.height);
      return;
    }
  }

  drawFrameScene(ctx, false);
}

// ============================================================================
// BOUNDING BOXES & HIT TESTING
// ============================================================================

function expandBounds(b: { minX: number; minY: number; maxX: number; maxY: number }, p: Point2D) {
  if (p.x < b.minX) b.minX = p.x;
  if (p.y < b.minY) b.minY = p.y;
  if (p.x > b.maxX) b.maxX = p.x;
  if (p.y > b.maxY) b.maxY = p.y;
}

export function getElementLocalBounds(
  el: FlaElement,
  library: Record<string, FlaLibraryItem>,
  depth = 0
): BoundsBox {
  if (depth > 8) return { x: 0, y: 0, width: 40, height: 40 };

  if (el.kind === 'shape') {
    const b = { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity };
    const scan = (subpaths: VectorSegment[][]) => {
      for (const sp of subpaths) {
        for (const seg of sp) {
          expandBounds(b, { x: seg.x, y: seg.y });
          if (seg.type === 'Q') {
            expandBounds(b, { x: seg.cx, y: seg.cy });
          }
        }
      }
    };
    for (const fp of el.fillPaths) scan(fp.subpaths);
    for (const sp of el.strokePaths) scan(sp.subpaths);
    if (!Number.isFinite(b.minX)) return { x: 0, y: 0, width: 20, height: 20 };
    return {
      x: b.minX,
      y: b.minY,
      width: Math.max(4, b.maxX - b.minX),
      height: Math.max(4, b.maxY - b.minY),
    };
  }

  if (el.kind === 'bitmap') {
    const item = resolveLibraryItem(library, el.libraryItemName);
    if (item && item.kind === 'bitmap') {
      return { x: 0, y: 0, width: item.width, height: item.height };
    }
    return { x: 0, y: 0, width: 100, height: 100 };
  }

  if (el.kind === 'text') {
    return { x: 0, y: 0, width: Math.max(40, el.width), height: Math.max(20, el.height) };
  }

  if (el.kind === 'symbol') {
    const item = resolveLibraryItem(library, el.libraryItemName) as FlaSymbolItem | undefined;
    if (!item || item.kind !== 'symbol') return { x: -25, y: -25, width: 50, height: 50 };
    const b = { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity };
    for (const layer of item.timeline.layers) {
      const ev = evaluateLayerAtFrame(layer, el.firstFrame);
      for (const child of ev.elements) {
        const cb = getElementWorldBounds(child, library, depth + 1);
        expandBounds(b, { x: cb.x, y: cb.y });
        expandBounds(b, { x: cb.x + cb.width, y: cb.y + cb.height });
      }
    }
    if (!Number.isFinite(b.minX)) return { x: -25, y: -25, width: 50, height: 50 };
    return {
      x: b.minX,
      y: b.minY,
      width: Math.max(8, b.maxX - b.minX),
      height: Math.max(8, b.maxY - b.minY),
    };
  }

  return { x: 0, y: 0, width: 40, height: 40 };
}

export function getElementWorldBounds(
  el: FlaElement,
  library: Record<string, FlaLibraryItem>,
  depth = 0
): BoundsBox {
  const local = getElementLocalBounds(el, library, depth);
  const corners = [
    transformPoint(el.matrix, { x: local.x, y: local.y }),
    transformPoint(el.matrix, { x: local.x + local.width, y: local.y }),
    transformPoint(el.matrix, { x: local.x + local.width, y: local.y + local.height }),
    transformPoint(el.matrix, { x: local.x, y: local.y + local.height }),
  ];
  let minX = Infinity,
    minY = Infinity,
    maxX = -Infinity,
    maxY = -Infinity;
  for (const c of corners) {
    if (c.x < minX) minX = c.x;
    if (c.y < minY) minY = c.y;
    if (c.x > maxX) maxX = c.x;
    if (c.y > maxY) maxY = c.y;
  }
  return {
    x: minX,
    y: minY,
    width: Math.max(4, maxX - minX),
    height: Math.max(4, maxY - minY),
  };
}

export function hitTestTimeline(
  timeline: FlaTimeline,
  frameIndex: number,
  stagePoint: Point2D,
  library: Record<string, FlaLibraryItem>
): { layerId: string; element: FlaElement } | null {
  for (let i = 0; i < timeline.layers.length; i++) {
    const layer = timeline.layers[i];
    if (!layer.visible || layer.locked || layer.layerType === 'folder') continue;
    const ev = evaluateLayerAtFrame(layer, frameIndex);
    for (let j = ev.elements.length - 1; j >= 0; j--) {
      const el = ev.elements[j];
      const inv = invertMatrix(el.matrix);
      const localPt = transformPoint(inv, stagePoint);
      const localBox = getElementLocalBounds(el, library);
      const pad = 6;
      if (
        localPt.x >= localBox.x - pad &&
        localPt.x <= localBox.x + localBox.width + pad &&
        localPt.y >= localBox.y - pad &&
        localPt.y <= localBox.y + localBox.height + pad
      ) {
        return { layerId: layer.id, element: el };
      }
    }
  }
  return null;
}

export function renderSymbolFrameThumbnail(
  canvas: HTMLCanvasElement,
  symbol: FlaSymbolItem,
  frameIndex: number,
  library: Record<string, FlaLibraryItem>,
  onAssetLoad?: () => void
) {
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  ctx.clearRect(0, 0, canvas.width, canvas.height);

  let minX = Infinity,
    minY = Infinity,
    maxX = -Infinity,
    maxY = -Infinity;
  for (const layer of symbol.timeline.layers) {
    if (!layer.visible || layer.layerType === 'folder' || layer.layerType === 'guide' || layer.layerType === 'mask') {
      continue;
    }
    const ev = evaluateLayerAtFrame(layer, frameIndex);
    for (const el of ev.elements) {
      const b = getElementWorldBounds(el, library);
      minX = Math.min(minX, b.x);
      minY = Math.min(minY, b.y);
      maxX = Math.max(maxX, b.x + b.width);
      maxY = Math.max(maxY, b.y + b.height);
    }
  }

  if (!Number.isFinite(minX)) return;
  const w = Math.max(10, maxX - minX);
  const h = Math.max(10, maxY - minY);
  const scale = Math.min((canvas.width - 10) / w, (canvas.height - 10) / h, 2.5);

  ctx.save();
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.translate(canvas.width / 2, canvas.height / 2);
  ctx.scale(scale, scale);
  ctx.translate(-(minX + w / 2), -(minY + h / 2));
  renderTimeline(ctx, symbol.timeline, frameIndex, library, {
    onAssetLoad,
    quality: 'high',
    disableSpriteCache: true,
  });
  ctx.restore();
}

export function renderSymbolThumbnail(
  canvas: HTMLCanvasElement,
  symbol: FlaSymbolItem,
  library: Record<string, FlaLibraryItem>,
  onAssetLoad?: () => void
) {
  renderSymbolFrameThumbnail(canvas, symbol, 0, library, onAssetLoad);
}

// ============================================================================
// SHAPE CREATION FACTORIES (FOR DRAWING TOOLS)
// ============================================================================

export function createRectShape(
  x: number,
  y: number,
  w: number,
  h: number,
  fillColor: string,
  strokeColor: string,
  strokeWeight: number,
  fillAlpha = 1
): FlaShapeElement {
  const rx = w < 0 ? x + w : x;
  const ry = h < 0 ? y + h : y;
  const rw = Math.abs(w);
  const rh = Math.abs(h);
  const sub: VectorSegment[] = [
    { type: 'M', x: 0, y: 0 },
    { type: 'L', x: rw, y: 0 },
    { type: 'L', x: rw, y: rh },
    { type: 'L', x: 0, y: rh },
    { type: 'L', x: 0, y: 0 },
  ];
  return {
    id: nextId('shape'),
    kind: 'shape',
    matrix: { a: 1, b: 0, c: 0, d: 1, tx: rx, ty: ry },
    transformationPoint: { x: rw / 2, y: rh / 2 },
    fills: fillColor !== 'none' ? [{ index: 1, type: 'solid', color: fillColor, alpha: fillAlpha }] : [],
    strokes:
      strokeColor !== 'none' && strokeWeight > 0
        ? [{ index: 1, weight: strokeWeight, color: strokeColor, alpha: 1, caps: 'round', joints: 'round' }]
        : [],
    fillPaths: fillColor !== 'none' ? [{ fillStyleIndex: 1, subpaths: [sub] }] : [],
    strokePaths: strokeColor !== 'none' && strokeWeight > 0 ? [{ strokeStyleIndex: 1, subpaths: [sub] }] : [],
  };
}

export function createOvalShape(
  x: number,
  y: number,
  w: number,
  h: number,
  fillColor: string,
  strokeColor: string,
  strokeWeight: number,
  fillAlpha = 1
): FlaShapeElement {
  const rx = w < 0 ? x + w : x;
  const ry = h < 0 ? y + h : y;
  const rw = Math.abs(w);
  const rh = Math.abs(h);
  const cx = rw / 2;
  const cy = rh / 2;
  const radX = rw / 2;
  const radY = rh / 2;
  const c1 = 0.414213562;
  const c2 = 0.707106781;

  const sub: VectorSegment[] = [
    { type: 'M', x: cx + radX, y: cy },
    { type: 'Q', cx: cx + radX, cy: cy + radY * c1, x: cx + radX * c2, y: cy + radY * c2 },
    { type: 'Q', cx: cx + radX * c1, cy: cy + radY, x: cx, y: cy + radY },
    { type: 'Q', cx: cx - radX * c1, cy: cy + radY, x: cx - radX * c2, y: cy + radY * c2 },
    { type: 'Q', cx: cx - radX, cy: cy + radY * c1, x: cx - radX, y: cy },
    { type: 'Q', cx: cx - radX, cy: cy - radY * c1, x: cx - radX * c2, y: cy - radY * c2 },
    { type: 'Q', cx: cx - radX * c1, cy: cy - radY, x: cx, y: cy - radY },
    { type: 'Q', cx: cx + radX * c1, cy: cy - radY, x: cx + radX * c2, y: cy - radY * c2 },
    { type: 'Q', cx: cx + radX, cy: cy - radY * c1, x: cx + radX, y: cy },
  ];

  return {
    id: nextId('shape'),
    kind: 'shape',
    matrix: { a: 1, b: 0, c: 0, d: 1, tx: rx, ty: ry },
    transformationPoint: { x: cx, y: cy },
    fills: fillColor !== 'none' ? [{ index: 1, type: 'solid', color: fillColor, alpha: fillAlpha }] : [],
    strokes:
      strokeColor !== 'none' && strokeWeight > 0
        ? [{ index: 1, weight: strokeWeight, color: strokeColor, alpha: 1, caps: 'round', joints: 'round' }]
        : [],
    fillPaths: fillColor !== 'none' ? [{ fillStyleIndex: 1, subpaths: [sub] }] : [],
    strokePaths: strokeColor !== 'none' && strokeWeight > 0 ? [{ strokeStyleIndex: 1, subpaths: [sub] }] : [],
  };
}

export function createStrokePolylineShape(
  points: Point2D[],
  color: string,
  weight: number
): FlaShapeElement {
  if (points.length === 0) {
    return createRectShape(0, 0, 10, 10, 'none', color, weight);
  }
  let minX = Infinity,
    minY = Infinity,
    maxX = -Infinity,
    maxY = -Infinity;
  for (const p of points) {
    minX = Math.min(minX, p.x);
    minY = Math.min(minY, p.y);
    maxX = Math.max(maxX, p.x);
    maxY = Math.max(maxY, p.y);
  }
  const sub: VectorSegment[] = [{ type: 'M', x: points[0].x - minX, y: points[0].y - minY }];
  for (let i = 1; i < points.length; i++) {
    if (i < points.length - 1) {
      const midX = (points[i].x + points[i + 1].x) / 2 - minX;
      const midY = (points[i].y + points[i + 1].y) / 2 - minY;
      sub.push({ type: 'Q', cx: points[i].x - minX, cy: points[i].y - minY, x: midX, y: midY });
    } else {
      sub.push({ type: 'L', x: points[i].x - minX, y: points[i].y - minY });
    }
  }
  return {
    id: nextId('shape'),
    kind: 'shape',
    matrix: { a: 1, b: 0, c: 0, d: 1, tx: minX, ty: minY },
    transformationPoint: { x: (maxX - minX) / 2, y: (maxY - minY) / 2 },
    fills: [],
    strokes: [{ index: 1, weight, color, alpha: 1, caps: 'round', joints: 'round' }],
    fillPaths: [],
    strokePaths: [{ strokeStyleIndex: 1, subpaths: [sub] }],
  };
}

export function createTextElementAt(
  x: number,
  y: number,
  text: string,
  color: string,
  fontSize = 32
): FlaTextElement {
  return {
    id: nextId('txt'),
    kind: 'text',
    text,
    width: Math.max(120, text.length * fontSize * 0.6),
    height: fontSize * 1.4,
    fontSize,
    fontFamily: 'Plus Jakarta Sans',
    color,
    align: 'left',
    bold: true,
    italic: false,
    matrix: { ...IDENTITY_MATRIX, tx: x, ty: y },
    transformationPoint: { x: 60, y: fontSize * 0.7 },
  };
}
