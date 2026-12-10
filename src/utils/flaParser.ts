import { unzlibSync } from 'fflate';
import JSZip from 'jszip';
import type {
  FlaBitmapInstance,
  FlaBitmapItem,
  FlaElement,
  FlaFillPath,
  FlaFillStyle,
  FlaFilter,
  FlaFrame,
  FlaLayer,
  FlaLibraryItem,
  FlaProject,
  FlaShapeElement,
  FlaSoundItem,
  FlaStrokePath,
  FlaStrokeStyle,
  FlaSymbolInstance,
  FlaSymbolItem,
  FlaTextElement,
  FlaTimeline,
  GradientEntry,
  Matrix2D,
  Point2D,
  RawEdgeRecord,
  VectorSegment,
} from '../types/fla';
import { IDENTITY_MATRIX, multiplyMatrices } from './matrixMath';
import { extractZipEntriesResilient } from './resilientZip';

let uidCounter = 1;
export function nextId(prefix = 'el'): string {
  uidCounter += 1;
  return `${prefix}_${Date.now().toString(36)}_${uidCounter}`;
}

function attr(el: Element | null | undefined, name: string, fallback = ''): string {
  if (!el) return fallback;
  return el.getAttribute(name) ?? fallback;
}

function numAttr(el: Element | null | undefined, name: string, fallback = 0): number {
  const raw = attr(el, name);
  if (!raw) return fallback;
  const n = parseFloat(raw);
  return Number.isFinite(n) ? n : fallback;
}

function boolAttr(el: Element | null | undefined, name: string, fallback = false): boolean {
  const raw = attr(el, name);
  if (!raw) return fallback;
  return raw === 'true' || raw === '1';
}

function childByTag(parent: Element, tagName: string): Element | null {
  for (let i = 0; i < parent.children.length; i++) {
    if (parent.children[i].tagName === tagName || parent.children[i].localName === tagName) {
      return parent.children[i];
    }
  }
  return null;
}

function childrenByTag(parent: Element, tagName: string): Element[] {
  const res: Element[] = [];
  for (let i = 0; i < parent.children.length; i++) {
    if (parent.children[i].tagName === tagName || parent.children[i].localName === tagName) {
      res.push(parent.children[i]);
    }
  }
  return res;
}

function parseMatrixElement(parent: Element): Matrix2D {
  const matrixWrapper = childByTag(parent, 'matrix');
  const mEl = matrixWrapper ? childByTag(matrixWrapper, 'Matrix') : childByTag(parent, 'Matrix');
  if (!mEl) return { ...IDENTITY_MATRIX };
  return {
    a: numAttr(mEl, 'a', 1),
    b: numAttr(mEl, 'b', 0),
    c: numAttr(mEl, 'c', 0),
    d: numAttr(mEl, 'd', 1),
    tx: numAttr(mEl, 'tx', 0),
    ty: numAttr(mEl, 'ty', 0),
  };
}

function parsePointElement(parent: Element, wrapperTag = 'transformationPoint'): Point2D {
  const wrapper = childByTag(parent, wrapperTag);
  const pEl = wrapper ? childByTag(wrapper, 'Point') : null;
  if (!pEl) return { x: 0, y: 0 };
  return {
    x: numAttr(pEl, 'x', 0),
    y: numAttr(pEl, 'y', 0),
  };
}

function normalizeHexColor(color: string, fallback = '#000000'): string {
  if (!color) return fallback;
  const trimmed = color.trim();
  if (/^#[0-9a-fA-F]{6}$/.test(trimmed)) return trimmed.toUpperCase();
  if (/^#[0-9a-fA-F]{8}$/.test(trimmed)) return trimmed.slice(0, 7).toUpperCase();
  if (/^#[0-9a-fA-F]{3}$/.test(trimmed)) {
    return (
      '#' +
      trimmed[1] +
      trimmed[1] +
      trimmed[2] +
      trimmed[2] +
      trimmed[3] +
      trimmed[3]
    ).toUpperCase();
  }
  return fallback;
}

// Parse Flash XFL twip numbers:
// - Standard decimal twips: "1200", "-45.5"
// - Fixed-point signed 32.8 hex twips: "#FFFFFFEC.00" -> -20 twips (-1 px), "#1A.80" -> 26.5 twips
function parseTwipNumber(token: string): number {
  const t = token.trim();
  if (!t) return 0;
  if (t.startsWith('#') || t.startsWith('-#')) {
    const neg = t.startsWith('-');
    const hexBody = neg ? t.slice(2) : t.slice(1);
    const dotIdx = hexBody.indexOf('.');
    const intHex = dotIdx !== -1 ? hexBody.slice(0, dotIdx) : hexBody;
    const fracHex = dotIdx !== -1 ? hexBody.slice(dotIdx + 1) : '';

    let intVal = parseInt(intHex || '0', 16);
    if (!Number.isFinite(intVal)) intVal = 0;

    // Signed two's complement hex integer in XFL (20-bit, 24-bit, 28-bit, or 32-bit)
    if (intHex.length > 8) {
      intVal = parseInt(intHex.slice(-8), 16) | 0;
    } else if (intHex.length === 8) {
      intVal = intVal | 0;
    } else if (intHex.length === 7 && intVal >= 0x8000000) {
      intVal = intVal - 0x10000000;
    } else if (intHex.length === 6 && intVal >= 0x800000) {
      intVal = intVal - 0x1000000;
    } else if (intHex.length === 5 && intVal >= 0x80000) {
      intVal = intVal - 0x100000;
    }

    const fracVal = fracHex
      ? parseInt(fracHex.padEnd(2, '0').slice(0, 2), 16) / 256
      : 0;

    const twips = neg ? -(intVal + fracVal) : intVal + fracVal;
    return twips / 20;
  }
  const n = parseFloat(t);
  return Number.isFinite(n) ? n / 20 : 0;
}

interface ParsedPrimitiveEdge {
  type: 'L' | 'Q';
  x0: number;
  y0: number;
  cx?: number;
  cy?: number;
  x1: number;
  y1: number;
}

function parseEdgeString(edgesStr: string): {
  primitives: ParsedPrimitiveEdge[];
  strokeSubpaths: VectorSegment[][];
} {
  const primitives: ParsedPrimitiveEdge[] = [];
  const strokeSubpaths: VectorSegment[][] = [];
  if (!edgesStr) return { primitives, strokeSubpaths };

  // Strip Flash inline selection flags (S1..S7) and parenthesized cubic markers before tokenizing
  // Note: S-flags are often attached directly after coordinates, e.g. "!2400S2 1800|3000S2 1800"
  const cleaned = edgesStr
    .replace(/\([^)]*\)/g, ' ')
    .replace(/S\d+/gi, ' ');

  const tokenRegex = /[!|/[\]]|-?#[0-9A-Fa-f]+(?:\.[0-9A-Fa-f]+)?|-?[0-9]+(?:\.[0-9]+)?(?:[eE][+-]?\d+)?/g;
  const tokens = cleaned.match(tokenRegex);
  if (!tokens) return { primitives, strokeSubpaths };

  const isCommand = (tok: string) =>
    tok === '!' || tok === '|' || tok === '/' || tok === '[' || tok === ']';

  let i = 0;
  let curX = 0;
  let curY = 0;
  let currentSubpath: VectorSegment[] = [];

  const flushSubpath = () => {
    if (currentSubpath.length > 1) {
      strokeSubpaths.push(currentSubpath);
    }
    currentSubpath = [];
  };

  while (i < tokens.length) {
    const tok = tokens[i];
    if (tok === '!') {
      if (i + 2 >= tokens.length) break;
      const nx = parseTwipNumber(tokens[i + 1]);
      const ny = parseTwipNumber(tokens[i + 2]);
      i += 3;
      if (
        currentSubpath.length === 0 ||
        Math.abs(nx - curX) > 0.01 ||
        Math.abs(ny - curY) > 0.01
      ) {
        flushSubpath();
        currentSubpath.push({ type: 'M', x: nx, y: ny });
      }
      curX = nx;
      curY = ny;
    } else if (tok === '|' || tok === '/') {
      if (i + 2 >= tokens.length) break;
      const nx = parseTwipNumber(tokens[i + 1]);
      const ny = parseTwipNumber(tokens[i + 2]);
      i += 3;
      if (currentSubpath.length === 0) {
        currentSubpath.push({ type: 'M', x: curX, y: curY });
      }
      currentSubpath.push({ type: 'L', x: nx, y: ny });
      primitives.push({ type: 'L', x0: curX, y0: curY, x1: nx, y1: ny });
      curX = nx;
      curY = ny;
    } else if (tok === '[' || tok === ']') {
      if (i + 4 >= tokens.length) break;
      const cx = parseTwipNumber(tokens[i + 1]);
      const cy = parseTwipNumber(tokens[i + 2]);
      const ax = parseTwipNumber(tokens[i + 3]);
      const ay = parseTwipNumber(tokens[i + 4]);
      i += 5;
      if (currentSubpath.length === 0) {
        currentSubpath.push({ type: 'M', x: curX, y: curY });
      }
      currentSubpath.push({ type: 'Q', cx, cy, x: ax, y: ay });
      primitives.push({ type: 'Q', x0: curX, y0: curY, cx, cy, x1: ax, y1: ay });
      curX = ax;
      curY = ay;
    } else if (!isCommand(tok) && i + 1 < tokens.length && !isCommand(tokens[i + 1])) {
      // Implicit continuation coordinates (treated as LineTo)
      const nx = parseTwipNumber(tok);
      const ny = parseTwipNumber(tokens[i + 1]);
      i += 2;
      if (currentSubpath.length === 0) {
        currentSubpath.push({ type: 'M', x: curX, y: curY });
      }
      currentSubpath.push({ type: 'L', x: nx, y: ny });
      primitives.push({ type: 'L', x0: curX, y0: curY, x1: nx, y1: ny });
      curX = nx;
      curY = ny;
    } else {
      i += 1;
    }
  }
  flushSubpath();
  return { primitives, strokeSubpaths };
}

function parseCubicsFallback(cubicsStr: string): {
  primitives: ParsedPrimitiveEdge[];
  strokeSubpaths: VectorSegment[][];
} {
  // Animate cubics format: !x0 y0(c1x,c1y;c2x,c2y;x1,y1;...) or !x0 y0|x1 y1
  const normalized = cubicsStr.replace(/\(([^)]*)\)/g, (_m, inner: string) => {
    const nums = inner.match(/-?#[0-9A-Fa-f]+(?:\.[0-9A-Fa-f]+)?|-?[0-9]+(?:\.[0-9]+)?/g);
    if (!nums) return ' ';
    if (nums.length >= 6) {
      // Approximate cubic (c1, c2, end) as quadratic via midpoint control point
      const c1x = parseTwipNumber(nums[0]) * 20;
      const c1y = parseTwipNumber(nums[1]) * 20;
      const c2x = parseTwipNumber(nums[2]) * 20;
      const c2y = parseTwipNumber(nums[3]) * 20;
      const ex = nums[4];
      const ey = nums[5];
      const qcx = Math.round((c1x + c2x) / 2);
      const qcy = Math.round((c1y + c2y) / 2);
      return ` [${qcx} ${qcy} ${ex} ${ey} `;
    }
    if (nums.length >= 4) {
      return ` [${nums[0]} ${nums[1]} ${nums[2]} ${nums[3]} `;
    }
    if (nums.length >= 2) {
      return ` |${nums[0]} ${nums[1]} `;
    }
    return ' ';
  });
  return parseEdgeString(normalized.replace(/[;,]/g, ' '));
}

function pointKey(x: number, y: number): string {
  return `${Math.round(x * 20)},${Math.round(y * 20)}`;
}

function chainHalfEdgesToSubpaths(edges: ParsedPrimitiveEdge[]): VectorSegment[][] {
  if (edges.length === 0) return [];
  const used = new Uint8Array(edges.length);
  const byStart = new Map<string, number[]>();

  for (let idx = 0; idx < edges.length; idx++) {
    const k = pointKey(edges[idx].x0, edges[idx].y0);
    const list = byStart.get(k);
    if (list) list.push(idx);
    else byStart.set(k, [idx]);
  }

  const pickNextAtJunction = (
    cur: ParsedPrimitiveEdge,
    candidates: number[]
  ): number => {
    let firstUnused = -1;
    let unusedCount = 0;
    for (const cIdx of candidates) {
      if (!used[cIdx]) {
        if (firstUnused === -1) firstUnused = cIdx;
        unusedCount++;
      }
    }
    if (unusedCount <= 1) return firstUnused;

    // At junctions where multiple half-edges start, use true arrival tangent (control->end for Q)
    // and pick the consistent rightmost turn so adjacent fill islands never cross
    const arrFromX =
      cur.type === 'Q' && cur.cx !== undefined && (Math.abs(cur.x1 - cur.cx) > 1e-4 || Math.abs(cur.y1 - cur.cy!) > 1e-4)
        ? cur.cx
        : cur.x0;
    const arrFromY =
      cur.type === 'Q' && cur.cy !== undefined && (Math.abs(cur.x1 - cur.cx!) > 1e-4 || Math.abs(cur.y1 - cur.cy) > 1e-4)
        ? cur.cy
        : cur.y0;
    const inAngle = Math.atan2(cur.y1 - arrFromY, cur.x1 - arrFromX);
    let bestIdx = firstUnused;
    let bestDelta = Infinity;
    for (const cIdx of candidates) {
      if (used[cIdx]) continue;
      const e = edges[cIdx];
      const hasDistinctCtrl =
        e.type === 'Q' &&
        e.cx !== undefined &&
        e.cy !== undefined &&
        (Math.abs(e.cx - e.x0) > 1e-4 || Math.abs(e.cy - e.y0) > 1e-4);
      const tx = hasDistinctCtrl ? e.cx! : e.x1;
      const ty = hasDistinctCtrl ? e.cy! : e.y1;
      const outAngle = Math.atan2(ty - e.y0, tx - e.x0);
      let delta = outAngle - (inAngle + Math.PI);
      while (delta <= -Math.PI) delta += Math.PI * 2;
      while (delta > Math.PI) delta -= Math.PI * 2;
      const score = delta >= 0 ? delta : delta + Math.PI * 2;
      if (score < bestDelta) {
        bestDelta = score;
        bestIdx = cIdx;
      }
    }
    return bestIdx;
  };

  const subpaths: VectorSegment[][] = [];

  for (let startIdx = 0; startIdx < edges.length; startIdx++) {
    if (used[startIdx]) continue;
    used[startIdx] = 1;
    const first = edges[startIdx];
    const loop: VectorSegment[] = [{ type: 'M', x: first.x0, y: first.y0 }];
    let cur = first;

    const pushSeg = (seg: ParsedPrimitiveEdge) => {
      if (seg.type === 'L') {
        loop.push({ type: 'L', x: seg.x1, y: seg.y1 });
      } else {
        loop.push({ type: 'Q', cx: seg.cx ?? seg.x0, cy: seg.cy ?? seg.y0, x: seg.x1, y: seg.y1 });
      }
    };
    pushSeg(cur);

    let safety = edges.length + 2;
    while (safety-- > 0) {
      const distToStart = Math.hypot(cur.x1 - first.x0, cur.y1 - first.y0);
      if (distToStart <= 0.15) {
        break;
      }
      const nextKey = pointKey(cur.x1, cur.y1);
      const candidates = byStart.get(nextKey);
      let foundIdx = candidates ? pickNextAtJunction(cur, candidates) : -1;

      if (foundIdx === -1) {
        if (distToStart <= 0.75) {
          break;
        }
        let bestDist = 1.0;
        for (let k = 0; k < edges.length; k++) {
          if (used[k]) continue;
          const d = Math.hypot(edges[k].x0 - cur.x1, edges[k].y0 - cur.y1);
          if (d < bestDist) {
            bestDist = d;
            foundIdx = k;
          }
        }
      }
      if (foundIdx === -1) break;
      used[foundIdx] = 1;
      cur = edges[foundIdx];
      pushSeg(cur);
    }

    if (loop.length >= 2) {
      subpaths.push(loop);
    }
  }

  return subpaths;
}

function parseFillStyleNode(fillStyleEl: Element): FlaFillStyle | null {
  const index = numAttr(fillStyleEl, 'index', 1);
  const solid = childByTag(fillStyleEl, 'SolidColor');
  if (solid) {
    return {
      index,
      type: 'solid',
      color: normalizeHexColor(attr(solid, 'color', '#000000')),
      alpha: numAttr(solid, 'alpha', 1),
    };
  }
  const linear = childByTag(fillStyleEl, 'LinearGradient');
  if (linear) {
    const entries: GradientEntry[] = childrenByTag(linear, 'GradientEntry').map((ge) => ({
      color: normalizeHexColor(attr(ge, 'color', '#000000')),
      alpha: numAttr(ge, 'alpha', 1),
      ratio: numAttr(ge, 'ratio', 0),
    }));
    return {
      index,
      type: 'linear',
      matrix: parseMatrixElement(linear),
      spreadMethod: attr(linear, 'spreadMethod', 'pad'),
      entries: entries.length
        ? entries
        : [
            { color: '#000000', alpha: 1, ratio: 0 },
            { color: '#FFFFFF', alpha: 1, ratio: 1 },
          ],
    };
  }
  const radial = childByTag(fillStyleEl, 'RadialGradient');
  if (radial) {
    const entries: GradientEntry[] = childrenByTag(radial, 'GradientEntry').map((ge) => ({
      color: normalizeHexColor(attr(ge, 'color', '#000000')),
      alpha: numAttr(ge, 'alpha', 1),
      ratio: numAttr(ge, 'ratio', 0),
    }));
    return {
      index,
      type: 'radial',
      matrix: parseMatrixElement(radial),
      focalPointRatio: numAttr(radial, 'focalPointRatio', 0),
      entries: entries.length
        ? entries
        : [
            { color: '#000000', alpha: 1, ratio: 0 },
            { color: '#FFFFFF', alpha: 1, ratio: 1 },
          ],
    };
  }
  const bitmapFill = childByTag(fillStyleEl, 'BitmapFill');
  if (bitmapFill) {
    return {
      index,
      type: 'bitmap',
      bitmapPath: attr(bitmapFill, 'bitmapPath', ''),
      matrix: parseMatrixElement(bitmapFill),
    };
  }
  return null;
}

function parseStrokeStyleNode(strokeStyleEl: Element): FlaStrokeStyle | null {
  const index = numAttr(strokeStyleEl, 'index', 1);
  const solidStroke =
    childByTag(strokeStyleEl, 'SolidStroke') ||
    childByTag(strokeStyleEl, 'DashedStroke') ||
    childByTag(strokeStyleEl, 'DottedStroke') ||
    strokeStyleEl.firstElementChild;
  if (!solidStroke) return null;

  const weight = numAttr(solidStroke, 'weight', 1);
  const fillWrapper = childByTag(solidStroke, 'fill');
  const solidColor = fillWrapper ? childByTag(fillWrapper, 'SolidColor') : null;
  let strokeColorHex = attr(solidColor, 'color', '');
  let strokeAlpha = numAttr(solidColor, 'alpha', 1);
  if (!strokeColorHex && fillWrapper) {
    const grad = childByTag(fillWrapper, 'LinearGradient') || childByTag(fillWrapper, 'RadialGradient');
    const firstGe = grad ? childByTag(grad, 'GradientEntry') : null;
    if (firstGe) {
      strokeColorHex = attr(firstGe, 'color', '#000000');
      strokeAlpha = numAttr(firstGe, 'alpha', 1);
    }
  }
  const capsRaw = attr(solidStroke, 'caps', 'round');
  const jointsRaw = attr(solidStroke, 'joints', 'round');

  return {
    index,
    weight,
    color: normalizeHexColor(strokeColorHex || '#000000'),
    alpha: strokeAlpha,
    caps: capsRaw === 'square' || capsRaw === 'none' ? capsRaw : 'round',
    joints: jointsRaw === 'miter' || jointsRaw === 'bevel' ? jointsRaw : 'round',
  };
}

function parseDOMShape(shapeEl: Element): FlaShapeElement {
  const fills: FlaFillStyle[] = [];
  const fillsEl = childByTag(shapeEl, 'fills');
  if (fillsEl) {
    for (const fs of childrenByTag(fillsEl, 'FillStyle')) {
      const parsed = parseFillStyleNode(fs);
      if (parsed) fills.push(parsed);
    }
  }

  const strokes: FlaStrokeStyle[] = [];
  const strokesEl = childByTag(shapeEl, 'strokes');
  if (strokesEl) {
    for (const ss of childrenByTag(strokesEl, 'StrokeStyle')) {
      const parsed = parseStrokeStyleNode(ss);
      if (parsed) strokes.push(parsed);
    }
  }

  const halfEdgesByFill = new Map<number, ParsedPrimitiveEdge[]>();
  const strokeSubpathsByStyle = new Map<number, VectorSegment[][]>();
  const rawEdges: RawEdgeRecord[] = [];

  const edgesEl = childByTag(shapeEl, 'edges');
  if (edgesEl) {
    for (const edgeNode of childrenByTag(edgesEl, 'Edge')) {
      const fill0 = numAttr(edgeNode, 'fillStyle0', 0);
      const fill1 = numAttr(edgeNode, 'fillStyle1', 0);
      const strokeIdx = numAttr(edgeNode, 'strokeStyle', 0);
      const rawEdgeAttr = attr(edgeNode, 'edges', '');
      const cubicsAttr = attr(edgeNode, 'cubics', '');
      const edgeStr = rawEdgeAttr || cubicsAttr;
      if (!edgeStr) continue;

      rawEdges.push({
        fillStyle0: fill0,
        fillStyle1: fill1,
        strokeStyle: strokeIdx,
        edges: rawEdgeAttr || edgeStr,
      });

      const { primitives, strokeSubpaths } = rawEdgeAttr
        ? parseEdgeString(rawEdgeAttr)
        : parseCubicsFallback(cubicsAttr);

      if (fill1 > 0) {
        const list = halfEdgesByFill.get(fill1) ?? [];
        for (const p of primitives) list.push(p);
        halfEdgesByFill.set(fill1, list);
      }

      if (fill0 > 0) {
        const list = halfEdgesByFill.get(fill0) ?? [];
        for (let k = primitives.length - 1; k >= 0; k--) {
          const p = primitives[k];
          list.push({
            type: p.type,
            x0: p.x1,
            y0: p.y1,
            cx: p.cx,
            cy: p.cy,
            x1: p.x0,
            y1: p.y0,
          });
        }
        halfEdgesByFill.set(fill0, list);
      }

      if (strokeIdx > 0 && strokeSubpaths.length > 0) {
        const list = strokeSubpathsByStyle.get(strokeIdx) ?? [];
        for (const sp of strokeSubpaths) list.push(sp);
        strokeSubpathsByStyle.set(strokeIdx, list);
      }
    }
  }

  const fillPaths: FlaFillPath[] = [];
  for (const [fillStyleIndex, edges] of halfEdgesByFill.entries()) {
    const subpaths = chainHalfEdgesToSubpaths(edges);
    if (subpaths.length > 0) {
      fillPaths.push({ fillStyleIndex, subpaths });
    }
  }

  const strokePaths: FlaStrokePath[] = [];
  for (const [strokeStyleIndex, subpaths] of strokeSubpathsByStyle.entries()) {
    strokePaths.push({ strokeStyleIndex, subpaths });
  }

  return {
    id: nextId('shape'),
    kind: 'shape',
    matrix: parseMatrixElement(shapeEl),
    transformationPoint: parsePointElement(shapeEl),
    fills,
    strokes,
    fillPaths,
    strokePaths,
    rawEdges,
  };
}

function parsePrimitiveRectOrOval(
  el: Element,
  kind: 'rect' | 'oval'
): FlaShapeElement {
  const x = numAttr(el, 'x', 0);
  const y = numAttr(el, 'y', 0);
  const w = numAttr(el, 'objectWidth', 100);
  const h = numAttr(el, 'objectHeight', 100);
  const matrix = parseMatrixElement(el);
  const transformationPoint = parsePointElement(el);

  const fills: FlaFillStyle[] = [];
  const fillWrapper = childByTag(el, 'fill');
  if (fillWrapper) {
    const parsed = parseFillStyleNode(fillWrapper);
    if (parsed) {
      parsed.index = 1;
      fills.push(parsed);
    }
  }

  const strokes: FlaStrokeStyle[] = [];
  const strokeWrapper = childByTag(el, 'stroke');
  if (strokeWrapper) {
    const parsed = parseStrokeStyleNode(strokeWrapper);
    if (parsed) {
      parsed.index = 1;
      strokes.push(parsed);
    }
  }

  let subpath: VectorSegment[] = [];
  if (kind === 'rect') {
    const rtl = Math.min(Math.max(0, numAttr(el, 'topLeftRadius', 0)), w / 2, h / 2);
    const rtr = Math.min(Math.max(0, numAttr(el, 'topRightRadius', rtl)), w / 2, h / 2);
    const rbr = Math.min(Math.max(0, numAttr(el, 'bottomRightRadius', rtl)), w / 2, h / 2);
    const rbl = Math.min(Math.max(0, numAttr(el, 'bottomLeftRadius', rtl)), w / 2, h / 2);
    if (rtl > 0 || rtr > 0 || rbr > 0 || rbl > 0) {
      subpath = [
        { type: 'M', x: x + rtl, y },
        { type: 'L', x: x + w - rtr, y },
        { type: 'Q', cx: x + w, cy: y, x: x + w, y: y + rtr },
        { type: 'L', x: x + w, y: y + h - rbr },
        { type: 'Q', cx: x + w, cy: y + h, x: x + w - rbr, y: y + h },
        { type: 'L', x: x + rbl, y: y + h },
        { type: 'Q', cx: x, cy: y + h, x, y: y + h - rbl },
        { type: 'L', x, y: y + rtl },
        { type: 'Q', cx: x, cy: y, x: x + rtl, y },
      ];
    } else {
      subpath = [
        { type: 'M', x, y },
        { type: 'L', x: x + w, y },
        { type: 'L', x: x + w, y: y + h },
        { type: 'L', x, y: y + h },
        { type: 'L', x, y },
      ];
    }
  } else {
    const cx = x + w / 2;
    const cy = y + h / 2;
    const rx = w / 2;
    const ry = h / 2;
    const c1 = 0.414213562;
    const c2 = 0.707106781;
    subpath = [
      { type: 'M', x: cx + rx, y: cy },
      { type: 'Q', cx: cx + rx, cy: cy + ry * c1, x: cx + rx * c2, y: cy + ry * c2 },
      { type: 'Q', cx: cx + rx * c1, cy: cy + ry, x: cx, y: cy + ry },
      { type: 'Q', cx: cx - rx * c1, cy: cy + ry, x: cx - rx * c2, y: cy + ry * c2 },
      { type: 'Q', cx: cx - rx, cy: cy + ry * c1, x: cx - rx, y: cy },
      { type: 'Q', cx: cx - rx, cy: cy - ry * c1, x: cx - rx * c2, y: cy - ry * c2 },
      { type: 'Q', cx: cx - rx * c1, cy: cy - ry, x: cx, y: cy - ry },
      { type: 'Q', cx: cx + rx * c1, cy: cy - ry, x: cx + rx * c2, y: cy - ry * c2 },
      { type: 'Q', cx: cx + rx, cy: cy - ry * c1, x: cx + rx, y: cy },
    ];
  }

  return {
    id: nextId('shape'),
    kind: 'shape',
    matrix,
    transformationPoint,
    fills,
    strokes,
    fillPaths: fills.length > 0 ? [{ fillStyleIndex: 1, subpaths: [subpath] }] : [],
    strokePaths: strokes.length > 0 ? [{ strokeStyleIndex: 1, subpaths: [subpath] }] : [],
  };
}

function parseFiltersContainer(parent: Element): FlaFilter[] | undefined {
  const wrapper = childByTag(parent, 'filters');
  if (!wrapper) return undefined;
  const out: FlaFilter[] = [];
  for (let i = 0; i < wrapper.children.length; i++) {
    const f = wrapper.children[i];
    if (attr(f, 'isEnabled', 'true') === 'false') continue;
    const tag = f.localName || f.tagName;
    if (tag === 'DropShadowFilter') {
      out.push({
        type: 'dropShadow',
        blurX: numAttr(f, 'blurX', 5),
        blurY: numAttr(f, 'blurY', 5),
        distance: numAttr(f, 'distance', 5),
        angle: numAttr(f, 'angle', 45),
        color: normalizeHexColor(attr(f, 'color', '#000000')),
        alpha: numAttr(f, 'alpha', 1),
      });
    } else if (tag === 'GlowFilter') {
      out.push({
        type: 'glow',
        blurX: numAttr(f, 'blurX', 5),
        blurY: numAttr(f, 'blurY', 5),
        color: normalizeHexColor(attr(f, 'color', '#FF0000')),
        alpha: numAttr(f, 'alpha', 1),
      });
    } else if (tag === 'BlurFilter') {
      out.push({
        type: 'blur',
        blurX: numAttr(f, 'blurX', 5),
        blurY: numAttr(f, 'blurY', 5),
      });
    }
  }
  return out.length > 0 ? out : undefined;
}

function parseElementsContainer(elementsEl: Element | null, parentMatrix?: Matrix2D): FlaElement[] {
  if (!elementsEl) return [];
  const results: FlaElement[] = [];

  for (let i = 0; i < elementsEl.children.length; i++) {
    const node = elementsEl.children[i];
    const tag = node.localName || node.tagName;

    if (tag === 'DOMShape') {
      const shape = parseDOMShape(node);
      if (parentMatrix) {
        shape.matrix = multiplyMatrices(parentMatrix, shape.matrix);
      }
      results.push(shape);
    } else if (tag === 'DOMRectangleObject') {
      const shape = parsePrimitiveRectOrOval(node, 'rect');
      if (parentMatrix) shape.matrix = multiplyMatrices(parentMatrix, shape.matrix);
      results.push(shape);
    } else if (tag === 'DOMOvalObject') {
      const shape = parsePrimitiveRectOrOval(node, 'oval');
      if (parentMatrix) shape.matrix = multiplyMatrices(parentMatrix, shape.matrix);
      results.push(shape);
    } else if (
      tag === 'DOMSymbolInstance' ||
      tag === 'DOMCompiledClipInstance' ||
      tag === 'DOMComponentInstance'
    ) {
      if (attr(node, 'isVisible', 'true') === 'false' || attr(node, 'visible', 'true') === 'false') {
        continue;
      }
      const explicitSymType = attr(node, 'symbolType', '');
      const hasLoopOrFirst = Boolean(attr(node, 'loop', '') || attr(node, 'firstFrame', ''));
      const symTypeRaw = explicitSymType || (hasLoopOrFirst ? 'graphic' : 'movie clip');
      const loopRaw = attr(node, 'loop', 'loop');
      const colorWrapper = childByTag(node, 'color');
      const colorEl = colorWrapper ? childByTag(colorWrapper, 'Color') : null;
      const alphaMultiplier = colorEl ? numAttr(colorEl, 'alphaMultiplier', 1) : 1;
      const tintColor = colorEl ? attr(colorEl, 'tintColor', '') : '';
      const tintMultiplier = colorEl ? numAttr(colorEl, 'tintMultiplier', 0) : 0;
      const brightness = colorEl ? numAttr(colorEl, 'brightness', 0) : 0;
      const redMultiplier = colorEl ? numAttr(colorEl, 'redMultiplier', 1) : 1;
      const greenMultiplier = colorEl ? numAttr(colorEl, 'greenMultiplier', 1) : 1;
      const blueMultiplier = colorEl ? numAttr(colorEl, 'blueMultiplier', 1) : 1;
      const redOffset = colorEl ? numAttr(colorEl, 'redOffset', 0) : 0;
      const greenOffset = colorEl ? numAttr(colorEl, 'greenOffset', 0) : 0;
      const blueOffset = colorEl ? numAttr(colorEl, 'blueOffset', 0) : 0;
      const alphaOffset = colorEl ? numAttr(colorEl, 'alphaOffset', 0) : 0;
      const blendMode = attr(node, 'blendMode', '');
      const filters = parseFiltersContainer(node);

      const mat = parseMatrixElement(node);
      const inst: FlaSymbolInstance = {
        id: nextId('sym'),
        kind: 'symbol',
        libraryItemName: attr(node, 'libraryItemName', 'Symbol 1').normalize('NFC').replace(/\\/g, '/'),
        symbolType:
          symTypeRaw === 'movie clip' || symTypeRaw === 'button' ? symTypeRaw : 'graphic',
        hasExplicitSymbolType: Boolean(explicitSymType),
        loop:
          loopRaw === 'play once' || loopRaw === 'single frame' ? loopRaw : 'loop',
        firstFrame: numAttr(node, 'firstFrame', 0),
        matrix: parentMatrix ? multiplyMatrices(parentMatrix, mat) : mat,
        transformationPoint: parsePointElement(node),
        alphaMultiplier,
        tintColor: tintColor ? normalizeHexColor(tintColor) : undefined,
        tintMultiplier: tintMultiplier || undefined,
        brightness: brightness || undefined,
        redMultiplier: redMultiplier !== 1 ? redMultiplier : undefined,
        greenMultiplier: greenMultiplier !== 1 ? greenMultiplier : undefined,
        blueMultiplier: blueMultiplier !== 1 ? blueMultiplier : undefined,
        redOffset: redOffset || undefined,
        greenOffset: greenOffset || undefined,
        blueOffset: blueOffset || undefined,
        alphaOffset: alphaOffset || undefined,
        blendMode: blendMode && blendMode !== 'normal' ? blendMode : undefined,
        filters,
      };
      results.push(inst);
    } else if (tag === 'DOMBitmapInstance') {
      if (attr(node, 'isVisible', 'true') === 'false' || attr(node, 'visible', 'true') === 'false') {
        continue;
      }
      const mat = parseMatrixElement(node);
      const bmp: FlaBitmapInstance = {
        id: nextId('bmp'),
        kind: 'bitmap',
        libraryItemName: attr(node, 'libraryItemName', '').normalize('NFC').replace(/\\/g, '/'),
        matrix: parentMatrix ? multiplyMatrices(parentMatrix, mat) : mat,
        transformationPoint: parsePointElement(node),
      };
      results.push(bmp);
    } else if (
      tag === 'DOMStaticText' ||
      tag === 'DOMDynamicText' ||
      tag === 'DOMInputText' ||
      tag === 'DOMTLFText'
    ) {
      const mat = parseMatrixElement(node);
      const textRunsEl = childByTag(node, 'textRuns');
      const runs = textRunsEl ? childrenByTag(textRunsEl, 'DOMTextRun') : [];
      let fullText = '';
      let fontSize = 20;
      let fontFamily = 'Plus Jakarta Sans, sans-serif';
      let color = '#000000';
      let align: 'left' | 'center' | 'right' = 'left';
      let bold = false;
      let italic = false;

      for (const run of runs) {
        const charsEl = childByTag(run, 'characters');
        if (charsEl && charsEl.textContent) {
          fullText += charsEl.textContent;
        }
        const attrsWrapper = childByTag(run, 'textAttrs');
        const attrsEl = attrsWrapper ? childByTag(attrsWrapper, 'DOMTextAttrs') : null;
        if (attrsEl) {
          fontSize = numAttr(attrsEl, 'size', fontSize);
          const face = attr(attrsEl, 'face', '');
          if (face) fontFamily = face.replace(/-Bold|-Italic/g, '');
          if (face.includes('Bold')) bold = true;
          if (face.includes('Italic')) italic = true;
          const fc = attr(attrsEl, 'fillColor', '');
          if (fc) color = normalizeHexColor(fc);
          const al = attr(attrsEl, 'alignment', '');
          if (al === 'center' || al === 'right' || al === 'left') align = al;
        }
      }

      if (!fullText && tag === 'DOMTLFText') {
        const flowText = (node.textContent || '').trim();
        if (flowText) fullText = flowText;
      }

      const txtEl: FlaTextElement = {
        id: nextId('txt'),
        kind: 'text',
        text: fullText || 'Text',
        width: numAttr(node, 'width', 200),
        height: numAttr(node, 'height', 40),
        fontSize,
        fontFamily,
        color,
        align,
        bold,
        italic,
        matrix: parentMatrix ? multiplyMatrices(parentMatrix, mat) : mat,
        transformationPoint: parsePointElement(node),
        filters: parseFiltersContainer(node),
      };
      results.push(txtEl);
    } else if (tag === 'DOMGroup') {
      const membersEl = childByTag(node, 'members');
      const groupMatrix = parseMatrixElement(node);
      const combined = parentMatrix ? multiplyMatrices(parentMatrix, groupMatrix) : groupMatrix;
      results.push(...parseElementsContainer(membersEl, combined));
    } else if (tag === 'MorphShape') {
      const mat = parseMatrixElement(node);
      const combined = parentMatrix ? multiplyMatrices(parentMatrix, mat) : mat;
      for (const childShape of childrenByTag(node, 'DOMShape')) {
        const shape = parseDOMShape(childShape);
        shape.matrix = multiplyMatrices(combined, shape.matrix);
        results.push(shape);
      }
    }
  }

  return results;
}

const DEFAULT_LAYER_COLORS = [
  '#4F80FF',
  '#FF4F4F',
  '#4FD28E',
  '#F59E0B',
  '#A855F7',
  '#06B6D4',
];

function parseTimelineNode(timelineEl: Element, fallbackName = 'Scene 1'): FlaTimeline {
  const name = attr(timelineEl, 'name', fallbackName);
  const layersEl = childByTag(timelineEl, 'layers');
  const layerNodes = layersEl ? childrenByTag(layersEl, 'DOMLayer') : [];

  const layers: FlaLayer[] = layerNodes.map((layerNode, idx) => {
    const layerTypeRaw = attr(layerNode, 'layerType', 'normal');
    const layerType: FlaLayer['layerType'] =
      layerTypeRaw === 'guide' ||
      layerTypeRaw === 'mask' ||
      layerTypeRaw === 'masked' ||
      layerTypeRaw === 'folder'
        ? layerTypeRaw
        : 'normal';

    const parentLayerIndexStr = attr(layerNode, 'parentLayerIndex', '');
    const parentLayerIndex = parentLayerIndexStr ? parseInt(parentLayerIndexStr, 10) : undefined;

    const framesEl = childByTag(layerNode, 'frames');
    const frameNodes = framesEl ? childrenByTag(framesEl, 'DOMFrame') : [];
    const frames: FlaFrame[] = [];

    for (const fNode of frameNodes) {
      const index = numAttr(fNode, 'index', 0);
      const duration = Math.max(1, numAttr(fNode, 'duration', 1));
      const tweenRaw = attr(fNode, 'tweenType', 'none');
      const isMotionObject = tweenRaw === 'motion object';
      const tweenType: FlaFrame['tweenType'] =
        tweenRaw === 'motion'
          ? 'motion'
          : tweenRaw === 'shape'
          ? 'shape'
          : 'none';
      let acceleration = numAttr(fNode, 'acceleration', 0);
      if (acceleration === 0) {
        const tweensEl = childByTag(fNode, 'tweens');
        const easeEl = tweensEl ? childByTag(tweensEl, 'Ease') : null;
        if (easeEl) {
          acceleration = numAttr(easeEl, 'intensity', 0);
        }
      }
      const rotRaw = attr(fNode, 'motionTweenRotate', 'none');
      const motionTweenRotate: FlaFrame['motionTweenRotate'] =
        rotRaw === 'clockwise' || rotRaw === 'counter-clockwise' || rotRaw === 'auto'
          ? rotRaw
          : undefined;
      const motionTweenRotateTimes = numAttr(fNode, 'motionTweenRotateTimes', 0) || undefined;
      const frameName = attr(fNode, 'name', '') || undefined;
      const soundName = attr(fNode, 'soundName', '').normalize('NFC').replace(/\\/g, '/') || undefined;
      const syncRaw = attr(fNode, 'soundSync', '');
      const soundSync: FlaFrame['soundSync'] =
        syncRaw === 'event' || syncRaw === 'start' || syncRaw === 'stop' || syncRaw === 'stream'
          ? syncRaw
          : undefined;
      const elementsEl = childByTag(fNode, 'elements');
      const elements = parseElementsContainer(elementsEl);

      // Parse Animate CC <motionObjectXML> keyframes if present on tweenType="motion object"
      const motionObjEl = isMotionObject ? childByTag(fNode, 'motionObjectXML') : null;
      const animCore = motionObjEl ? childByTag(motionObjEl, 'AnimationCore') : null;
      if (isMotionObject && animCore && elements.length > 0 && duration > 1) {
        const timeScale = numAttr(animCore, 'TimeScale', 24000);
        const animDur = numAttr(animCore, 'duration', duration * 1000);
        const ticksPerFrame = animDur > 0 ? animDur / duration : Math.max(1, timeScale / 24);
        const propCurves = new Map<string, Array<{ frameOffset: number; val: number }>>();

        const readProps = (container: Element) => {
          for (const prop of childrenByTag(container, 'Property')) {
            const pid = attr(prop, 'id', '');
            if (!pid || attr(prop, 'enabled', '1') === '0') continue;
            const kfs = childrenByTag(prop, 'Keyframe');
            if (kfs.length > 0) {
              const pts = kfs
                .map((kf) => {
                  const tVal = numAttr(kf, 'timevalue', 0);
                  const anchorParts = attr(kf, 'anchor', '0,0').split(',');
                  const val = parseFloat((anchorParts[1] ?? anchorParts[0] ?? '0').trim());
                  return {
                    frameOffset: Math.max(0, Math.min(duration - 1, Math.round(tVal / ticksPerFrame))),
                    val: Number.isFinite(val) ? val : 0,
                  };
                })
                .sort((a, b) => a.frameOffset - b.frameOffset);
              propCurves.set(pid, pts);
            }
          }
          for (const sub of childrenByTag(container, 'PropertyContainer')) {
            readProps(sub);
          }
        };
        readProps(animCore);

        const keyOffsets = new Set<number>([0]);
        for (const pts of propCurves.values()) {
          for (const pt of pts) keyOffsets.add(pt.frameOffset);
        }
        const sortedOffsets = Array.from(keyOffsets).sort((a, b) => a - b);

        if (sortedOffsets.length > 1) {
          const sampleCurve = (pid: string, offset: number, defVal: number): number => {
            const pts = propCurves.get(pid);
            if (!pts || pts.length === 0) return defVal;
            if (offset <= pts[0].frameOffset) return pts[0].val;
            if (offset >= pts[pts.length - 1].frameOffset) return pts[pts.length - 1].val;
            for (let k = 0; k < pts.length - 1; k++) {
              const a = pts[k];
              const b = pts[k + 1];
              if (offset >= a.frameOffset && offset <= b.frameOffset) {
                const span = Math.max(1, b.frameOffset - a.frameOffset);
                const t = (offset - a.frameOffset) / span;
                return a.val + (b.val - a.val) * t;
              }
            }
            return defVal;
          };

          for (let oi = 0; oi < sortedOffsets.length; oi++) {
            const off = sortedOffsets[oi];
            const nextOff = oi + 1 < sortedOffsets.length ? sortedOffsets[oi + 1] : duration;
            const subDur = Math.max(1, nextOff - off);
            const dx = sampleCurve('Motion_X', off, 0);
            const dy = sampleCurve('Motion_Y', off, 0);
            const sxPct = sampleCurve('Scale_X', off, 100);
            const syPct = sampleCurve('Scale_Y', off, 100);
            const rotDeg = sampleCurve('Rotation_Z', off, 0);
            const rad = (rotDeg * Math.PI) / 180;
            const cos = Math.cos(rad);
            const sin = Math.sin(rad);
            const sx = sxPct / 100;
            const sy = syPct / 100;

            const deltaMat: Matrix2D = {
              a: sx * cos,
              b: sx * sin,
              c: -sy * sin,
              d: sy * cos,
              tx: dx,
              ty: dy,
            };

            const frameEls = elements.map((baseEl) => {
              const cloned = JSON.parse(JSON.stringify(baseEl)) as FlaElement;
              const piv = cloned.transformationPoint;
              const orig = cloned.matrix;
              // Apply delta transform around transformationPoint + delta translation
              const rotScale = {
                a: deltaMat.a * orig.a + deltaMat.c * orig.b,
                b: deltaMat.b * orig.a + deltaMat.d * orig.b,
                c: deltaMat.a * orig.c + deltaMat.c * orig.d,
                d: deltaMat.b * orig.c + deltaMat.d * orig.d,
                tx: 0,
                ty: 0,
              };
              const pivOrigX = orig.a * piv.x + orig.c * piv.y + orig.tx;
              const pivOrigY = orig.b * piv.x + orig.d * piv.y + orig.ty;
              rotScale.tx = pivOrigX + dx - (rotScale.a * piv.x + rotScale.c * piv.y);
              rotScale.ty = pivOrigY + dy - (rotScale.b * piv.x + rotScale.d * piv.y);
              cloned.matrix = rotScale;
              return cloned;
            });

            frames.push({
              index: index + off,
              duration: subDur,
              name: off === 0 ? frameName : undefined,
              tweenType: oi + 1 < sortedOffsets.length ? 'motion' : 'none',
              acceleration,
              elements: frameEls,
              soundName: off === 0 ? soundName : undefined,
            });
          }
          continue;
        }
      }

      frames.push({
        index,
        duration,
        name: frameName,
        tweenType,
        acceleration,
        motionTweenRotate,
        motionTweenRotateTimes,
        elements,
        soundName,
        soundSync,
      });
    }

    frames.sort((a, b) => a.index - b.index);
    if (frames.length === 0) {
      frames.push({
        index: 0,
        duration: 1,
        tweenType: 'none',
        acceleration: 0,
        elements: [],
      });
    }

    return {
      id: nextId('layer'),
      name: attr(layerNode, 'name', `Layer ${idx + 1}`),
      color: normalizeHexColor(
        attr(layerNode, 'color', DEFAULT_LAYER_COLORS[idx % DEFAULT_LAYER_COLORS.length])
      ),
      visible: attr(layerNode, 'visible', 'true') !== 'false',
      locked: boolAttr(layerNode, 'locked', false),
      outline: boolAttr(layerNode, 'outline', false),
      layerType,
      parentLayerIndex: Number.isFinite(parentLayerIndex) ? parentLayerIndex : undefined,
      frames,
    };
  });

  if (layers.length === 0) {
    layers.push({
      id: nextId('layer'),
      name: 'Layer 1',
      color: DEFAULT_LAYER_COLORS[0],
      visible: true,
      locked: false,
      outline: false,
      layerType: 'normal',
      frames: [
        {
          index: 0,
          duration: 1,
          tweenType: 'none',
          acceleration: 0,
          elements: [],
        },
      ],
    });
  }

  return { name, layers };
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

function detectImageMime(bytes: Uint8Array, filename: string): string | null {
  if (bytes.length >= 4) {
    if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) {
      return 'image/png';
    }
    if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
      return 'image/jpeg';
    }
    if (bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46) {
      return 'image/gif';
    }
    if (bytes[0] === 0x42 && bytes[1] === 0x4d) {
      return 'image/bmp';
    }
  }
  const lower = filename.toLowerCase();
  if (lower.endsWith('.png')) return 'image/png';
  if (lower.endsWith('.jpg') || lower.endsWith('.jpeg')) return 'image/jpeg';
  if (lower.endsWith('.gif')) return 'image/gif';
  if (lower.endsWith('.webp')) return 'image/webp';
  if (lower.endsWith('.svg')) return 'image/svg+xml';
  if (lower.endsWith('.bmp')) return 'image/bmp';
  return null;
}

function detectAudioMime(bytes: Uint8Array, filename: string): string | null {
  if (bytes.length >= 4) {
    if (
      (bytes[0] === 0x49 && bytes[1] === 0x44 && bytes[2] === 0x33) || // ID3 MP3
      (bytes[0] === 0xff && (bytes[1] & 0xe0) === 0xe0) // MPEG frame sync
    ) {
      return 'audio/mpeg';
    }
    if (
      bytes[0] === 0x52 &&
      bytes[1] === 0x49 &&
      bytes[2] === 0x46 &&
      bytes[3] === 0x46
    ) {
      return 'audio/wav';
    }
    if (bytes[0] === 0x4f && bytes[1] === 0x67 && bytes[2] === 0x67 && bytes[3] === 0x53) {
      return 'audio/ogg';
    }
    if (bytes[0] === 0x66 && bytes[1] === 0x4c && bytes[2] === 0x61 && bytes[3] === 0x43) {
      return 'audio/flac';
    }
  }
  const lower = filename.toLowerCase();
  if (lower.endsWith('.mp3')) return 'audio/mpeg';
  if (lower.endsWith('.wav')) return 'audio/wav';
  if (lower.endsWith('.ogg')) return 'audio/ogg';
  if (lower.endsWith('.m4a') || lower.endsWith('.mp4')) return 'audio/mp4';
  if (lower.endsWith('.aac')) return 'audio/aac';
  if (lower.endsWith('.flac')) return 'audio/flac';
  return null;
}

async function decodeAnimateDatBitmap(
  bytes: Uint8Array,
  fallbackW: number,
  fallbackH: number
): Promise<{ dataUrl: string; width: number; height: number } | null> {
  try {
    if (bytes.length < 16) return null;
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    // Adobe Animate bin/*.dat lossless bitmap header:
    // Bytes 0..1: format (0x03 0x00 = 8-bit indexed, 0x04 0x00 = 16-bit RGB555, 0x05 0x00 = 32-bit ARGB)
    // Bytes 2..3: rowBytes (uint16 LE)
    // Bytes 4..5: width (uint16 LE)
    // Bytes 6..7: height (uint16 LE)
    const format = view.getUint16(0, true);
    const rowBytes = view.getUint16(2, true);
    const wCandidate = view.getUint16(4, true);
    const hCandidate = view.getUint16(6, true);
    const w = wCandidate > 0 && wCandidate <= 4096 ? wCandidate : fallbackW || 100;
    const h = hCandidate > 0 && hCandidate <= 4096 ? hCandidate : fallbackH || 100;
    if (w <= 0 || h <= 0 || w > 4096 || h > 4096) return null;

    // Check if an embedded PNG or JPEG exists inside the .dat container
    for (let i = 0; i < Math.min(bytes.length - 4, 256); i++) {
      if (bytes[i] === 0x89 && bytes[i + 1] === 0x50 && bytes[i + 2] === 0x4e && bytes[i + 3] === 0x47) {
        const sub = bytes.subarray(i);
        return { dataUrl: `data:image/png;base64,${bytesToBase64(sub)}`, width: w, height: h };
      }
      if (bytes[i] === 0xff && bytes[i + 1] === 0xd8 && bytes[i + 2] === 0xff) {
        const sub = bytes.subarray(i);
        return { dataUrl: `data:image/jpeg;base64,${bytesToBase64(sub)}`, width: w, height: h };
      }
    }

    let raw: Uint8Array | null = null;
    let zlibOffset = -1;
    const candidateOffsets: number[] = [];
    for (const stdOff of [25, 24, 26]) {
      if (
        stdOff + 1 < bytes.length &&
        bytes[stdOff] === 0x78 &&
        (bytes[stdOff + 1] === 0x9c ||
          bytes[stdOff + 1] === 0x5e ||
          bytes[stdOff + 1] === 0x01 ||
          bytes[stdOff + 1] === 0xda)
      ) {
        candidateOffsets.push(stdOff);
      }
    }
    for (let i = 20; i < Math.min(bytes.length - 2, 4096); i++) {
      if (
        !candidateOffsets.includes(i) &&
        bytes[i] === 0x78 &&
        (bytes[i + 1] === 0x9c || bytes[i + 1] === 0x5e || bytes[i + 1] === 0x01 || bytes[i + 1] === 0xda)
      ) {
        candidateOffsets.push(i);
      }
    }

    for (const off of candidateOffsets) {
      try {
        raw = unzlibSync(bytes.subarray(off));
        zlibOffset = off;
        break;
      } catch {
        if (typeof DecompressionStream !== 'undefined') {
          try {
            const compressed = bytes.slice(off);
            const ds = new DecompressionStream('deflate');
            const writer = ds.writable.getWriter();
            writer.write(compressed);
            writer.close();
            const rawBuf = await new Response(ds.readable).arrayBuffer();
            raw = new Uint8Array(rawBuf);
            zlibOffset = off;
            break;
          } catch {
            // Try next candidate zlib offset
          }
        }
      }
    }

    if (!raw) {
      if (bytes.length >= 25 + (rowBytes || w) * h) {
        raw = bytes.slice(25);
      } else if (bytes.length >= 24 + (rowBytes || w) * h) {
        raw = bytes.slice(24);
      }
    }

    if (!raw) return null;

    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;

    const imgData = ctx.createImageData(w, h);
    const dst = imgData.data;

    // Case 1: 32-bit ARGB lossless bitmap
    const argbStride = rowBytes >= w * 4 ? rowBytes : w * 4;
    if ((format === 5 || rowBytes >= w * 4) && (raw.length >= argbStride * h || raw.length >= w * h * 4)) {
      const effectiveStride = raw.length >= argbStride * h ? argbStride : w * 4;
      for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
          const sIdx = y * effectiveStride + x * 4;
          const dIdx = (y * w + x) * 4;
          const a = raw[sIdx];
          const r = raw[sIdx + 1];
          const g = raw[sIdx + 2];
          const b = raw[sIdx + 3];
          if (a > 0 && a < 255) {
            const inv = 255 / a;
            dst[dIdx] = Math.min(255, Math.round(r * inv));
            dst[dIdx + 1] = Math.min(255, Math.round(g * inv));
            dst[dIdx + 2] = Math.min(255, Math.round(b * inv));
            dst[dIdx + 3] = a;
          } else {
            dst[dIdx] = r;
            dst[dIdx + 1] = g;
            dst[dIdx + 2] = b;
            dst[dIdx + 3] = a;
          }
        }
      }
      ctx.putImageData(imgData, 0, 0);
      return { dataUrl: canvas.toDataURL('image/png'), width: w, height: h };
    }

    // Case 2: 8-bit paletted / indexed lossless bitmap (format 0x0300)
    const idxStride = rowBytes >= w ? rowBytes : w;
    if (format === 3 || raw.length >= idxStride * h) {
      const pixelBytesLen = idxStride * h;
      let palette: Uint8Array | null = null;
      let paletteBytesPerColor = 4;
      let pixelOffset = 0;
      const headerColorCount = bytes.length > 25 ? bytes[25] + 1 : 0;

      if (raw.length > pixelBytesLen) {
        const extra = raw.length - pixelBytesLen;
        if (headerColorCount > 0 && extra === headerColorCount * 3) {
          palette = raw.subarray(0, extra);
          paletteBytesPerColor = 3;
          pixelOffset = extra;
        } else if (headerColorCount > 0 && extra === headerColorCount * 4) {
          palette = raw.subarray(0, extra);
          paletteBytesPerColor = 4;
          pixelOffset = extra;
        } else if (extra === 768) {
          palette = raw.subarray(0, extra);
          paletteBytesPerColor = 3;
          pixelOffset = extra;
        } else if (extra <= 1024 && extra % 4 === 0) {
          palette = raw.subarray(0, extra);
          paletteBytesPerColor = 4;
          pixelOffset = extra;
        } else if (extra <= 768 && extra % 3 === 0) {
          palette = raw.subarray(0, extra);
          paletteBytesPerColor = 3;
          pixelOffset = extra;
        }
      } else if (zlibOffset > 26 && headerColorCount > 0) {
        if (zlibOffset >= 26 + headerColorCount * 4) {
          palette = bytes.subarray(26, 26 + headerColorCount * 4);
          paletteBytesPerColor = 4;
        } else if (zlibOffset >= 26 + headerColorCount * 3) {
          palette = bytes.subarray(26, 26 + headerColorCount * 3);
          paletteBytesPerColor = 3;
        }
      }

      if (palette && raw.length >= pixelOffset + idxStride * h) {
        const numColors = Math.floor(palette.length / paletteBytesPerColor);
        for (let y = 0; y < h; y++) {
          for (let x = 0; x < w; x++) {
            const cIdx = Math.min(numColors - 1, raw[pixelOffset + y * idxStride + x]);
            const pIdx = cIdx * paletteBytesPerColor;
            const dIdx = (y * w + x) * 4;
            if (paletteBytesPerColor === 4) {
              dst[dIdx] = palette[pIdx];
              dst[dIdx + 1] = palette[pIdx + 1];
              dst[dIdx + 2] = palette[pIdx + 2];
              dst[dIdx + 3] = palette[pIdx + 3];
            } else {
              dst[dIdx] = palette[pIdx];
              dst[dIdx + 1] = palette[pIdx + 1];
              dst[dIdx + 2] = palette[pIdx + 2];
              dst[dIdx + 3] = 255;
            }
          }
        }
        ctx.putImageData(imgData, 0, 0);
        return { dataUrl: canvas.toDataURL('image/png'), width: w, height: h };
      }
    }

    // Case 3: 24-bit RGB lossless bitmap
    const rgbStride = rowBytes >= w * 3 ? rowBytes : w * 3;
    if (raw.length >= rgbStride * h && rowBytes >= w * 3 && rowBytes < w * 4) {
      for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
          const sIdx = y * rgbStride + x * 3;
          const dIdx = (y * w + x) * 4;
          dst[dIdx] = raw[sIdx];
          dst[dIdx + 1] = raw[sIdx + 1];
          dst[dIdx + 2] = raw[sIdx + 2];
          dst[dIdx + 3] = 255;
        }
      }
      ctx.putImageData(imgData, 0, 0);
      return { dataUrl: canvas.toDataURL('image/png'), width: w, height: h };
    }

    // Case 4: 16-bit RGB555 lossless bitmap (format 0x0400)
    const r16Stride = rowBytes >= w * 2 ? rowBytes : w * 2;
    if (format === 4 && raw.length >= r16Stride * h) {
      for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
          const sIdx = y * r16Stride + x * 2;
          const pix = raw[sIdx] | (raw[sIdx + 1] << 8);
          const dIdx = (y * w + x) * 4;
          dst[dIdx] = ((pix >> 10) & 0x1f) * 8;
          dst[dIdx + 1] = ((pix >> 5) & 0x1f) * 8;
          dst[dIdx + 2] = (pix & 0x1f) * 8;
          dst[dIdx + 3] = 255;
        }
      }
      ctx.putImageData(imgData, 0, 0);
      return { dataUrl: canvas.toDataURL('image/png'), width: w, height: h };
    }

    return null;
  } catch {
    return null;
  }
}

function makeBitmapFallbackDataUrl(name: string, w: number, h: number): string {
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(32, Math.min(512, w || 128));
  canvas.height = Math.max(32, Math.min(512, h || 128));
  const ctx = canvas.getContext('2d');
  if (!ctx) return '';
  ctx.fillStyle = '#262930';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.strokeStyle = '#4B5563';
  ctx.lineWidth = 2;
  ctx.strokeRect(1, 1, canvas.width - 2, canvas.height - 2);
  ctx.fillStyle = '#9CA3AF';
  ctx.font = '12px sans-serif';
  ctx.textAlign = 'center';
  ctx.fillText(name.slice(0, 20), canvas.width / 2, canvas.height / 2);
  return canvas.toDataURL('image/png');
}

function parseXmlSafe(parser: DOMParser, rawXml: string): Document {
  const cleaned = rawXml
    .replace(/^\uFEFF/, '')
    .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F]/g, '');
  const doc = parser.parseFromString(cleaned, 'application/xml');
  if (!doc.querySelector('parsererror')) return doc;
  const escaped = cleaned.replace(
    /&(?!(?:amp|lt|gt|quot|apos|#\d+|#x[0-9a-fA-F]+);)/g,
    '&amp;'
  );
  return parser.parseFromString(escaped, 'application/xml');
}

function parseSymbolItemElement(symRoot: Element, fallbackName: string, hrefBase?: string): FlaSymbolItem {
  const rawSymName = attr(symRoot, 'name', fallbackName).normalize('NFC').replace(/\\/g, '/');
  const normHrefBase = hrefBase?.normalize('NFC').replace(/\\/g, '/');
  const symName =
    normHrefBase && !rawSymName.includes('/') && normHrefBase.includes('/')
      ? normHrefBase
      : rawSymName;

  const aliases = Array.from(
    new Set([symName, rawSymName, normHrefBase].filter((v): v is string => Boolean(v)))
  );

  const itemTypeRaw = attr(symRoot, 'symbolType', 'movie clip');
  const itemType: FlaSymbolItem['itemType'] =
    itemTypeRaw === 'graphic' || itemTypeRaw === 'button' ? itemTypeRaw : 'movie clip';

  const timelineWrapper = childByTag(symRoot, 'timeline');
  const timelineNode = timelineWrapper
    ? childByTag(timelineWrapper, 'DOMTimeline')
    : childByTag(symRoot, 'DOMTimeline');
  const timeline = timelineNode
    ? parseTimelineNode(timelineNode, symName)
    : {
        name: symName,
        layers: [
          {
            id: nextId('layer'),
            name: 'Layer 1',
            color: DEFAULT_LAYER_COLORS[0],
            visible: true,
            locked: false,
            outline: false,
            layerType: 'normal' as const,
            frames: [
              {
                index: 0,
                duration: 1,
                tweenType: 'none' as const,
                acceleration: 0,
                elements: [],
              },
            ],
          },
        ],
      };

  return {
    kind: 'symbol',
    name: symName,
    itemType,
    timeline,
    href: normHrefBase && normHrefBase !== symName ? normHrefBase : rawSymName !== symName ? rawSymName : undefined,
    aliases,
  };
}

function parseDOMDocumentXml(
  xmlText: string,
  projectName: string,
  sourceFormat: string
): {
  project: FlaProject;
  symbolHrefs: string[];
  inlineSymbols: FlaSymbolItem[];
  bitmapDefs: Array<{ name: string; href: string; datHref: string; width: number; height: number }>;
  soundDefs: Array<{ name: string; href: string }>;
} {
  const parser = new DOMParser();
  const doc = parseXmlSafe(parser, xmlText);
  const parseErr = doc.querySelector('parsererror');
  if (parseErr) {
    throw new Error('Could not parse DOMDocument.xml — invalid XML structure.');
  }

  const root = doc.documentElement;
  if (!root || (root.localName !== 'DOMDocument' && root.tagName !== 'DOMDocument')) {
    throw new Error('This file does not contain a valid Flash DOMDocument root.');
  }

  const width = numAttr(root, 'width', 1280);
  const height = numAttr(root, 'height', 720);
  const frameRate = numAttr(root, 'frameRate', 24);
  const backgroundColor = normalizeHexColor(attr(root, 'backgroundColor', '#FFFFFF'), '#FFFFFF');

  const symbolHrefs: string[] = [];
  const inlineSymbols: FlaSymbolItem[] = [];
  const symbolsEl = childByTag(root, 'symbols');
  if (symbolsEl) {
    for (const inc of childrenByTag(symbolsEl, 'Include')) {
      const href = attr(inc, 'href', '').replace(/\\/g, '/');
      if (href) symbolHrefs.push(href);
    }
    for (const inlineSym of childrenByTag(symbolsEl, 'DOMSymbolItem')) {
      inlineSymbols.push(parseSymbolItemElement(inlineSym, `Symbol ${inlineSymbols.length + 1}`));
    }
  }

  const bitmapDefs: Array<{
    name: string;
    href: string;
    datHref: string;
    width: number;
    height: number;
  }> = [];
  const soundDefs: Array<{ name: string; href: string }> = [];

  const mediaEl = childByTag(root, 'media');
  if (mediaEl) {
    for (const bmp of childrenByTag(mediaEl, 'DOMBitmapItem')) {
      const fRight = numAttr(bmp, 'frameRight', 0);
      const fBottom = numAttr(bmp, 'frameBottom', 0);
      bitmapDefs.push({
        name: attr(bmp, 'name', '').normalize('NFC').replace(/\\/g, '/'),
        href: attr(bmp, 'href', '').normalize('NFC').replace(/\\/g, '/'),
        datHref: attr(bmp, 'bitmapDataHRef', '').normalize('NFC').replace(/\\/g, '/'),
        width: fRight > 0 ? fRight / 20 : numAttr(bmp, 'width', 0),
        height: fBottom > 0 ? fBottom / 20 : numAttr(bmp, 'height', 0),
      });
    }
    for (const snd of childrenByTag(mediaEl, 'DOMSoundItem')) {
      soundDefs.push({
        name: attr(snd, 'name', '').normalize('NFC').replace(/\\/g, '/'),
        href: attr(snd, 'href', '').normalize('NFC').replace(/\\/g, '/'),
      });
    }
  }

  const timelinesEl = childByTag(root, 'timelines');
  const timelineNodes = timelinesEl ? childrenByTag(timelinesEl, 'DOMTimeline') : [];
  const scenes: FlaTimeline[] = timelineNodes.map((t, idx) =>
    parseTimelineNode(t, `Scene ${idx + 1}`)
  );

  if (scenes.length === 0) {
    scenes.push(parseTimelineNode(root, 'Scene 1'));
  }

  const currentTimeline1Based = numAttr(root, 'currentTimeline', 1);
  const currentSceneIndex = Math.max(0, Math.min(scenes.length - 1, currentTimeline1Based - 1));

  return {
    project: {
      id: nextId('proj'),
      name: projectName,
      width,
      height,
      frameRate,
      backgroundColor,
      scenes,
      currentSceneIndex,
      library: {},
      sourceFormat,
      parseWarnings: [],
      lastModified: Date.now(),
    },
    symbolHrefs,
    inlineSymbols,
    bitmapDefs,
    soundDefs,
  };
}

export async function parseFlaFile(file: File): Promise<FlaProject> {
  const buffer = await file.arrayBuffer();
  const bytes = new Uint8Array(buffer);
  const cleanName = file.name.replace(/\.(fla|xfl|xml)$/i, '') || 'Untitled Animation';

  // 1. Check for legacy binary Flash OLE2 Compound Document (Flash CS4 / CS3 / Flash 8)
  if (
    bytes.length >= 8 &&
    bytes[0] === 0xd0 &&
    bytes[1] === 0xcf &&
    bytes[2] === 0x11 &&
    bytes[3] === 0xe0
  ) {
    throw new Error(
      'This .fla was saved in legacy pre-CS5 binary format (Flash CS4/CS3/8 OLE2). Open it in Adobe Animate and use File > Save As to save it as a standard modern .fla (XFL) file, then load it here.'
    );
  }

  // 2. Check for raw XFL XML (DOMDocument.xml or .xfl text)
  const headText = new TextDecoder('utf-8', { fatal: false })
    .decode(bytes.subarray(0, Math.min(256, bytes.length)))
    .trimStart();

  if (headText.startsWith('<?xml') || headText.startsWith('<DOMDocument')) {
    const fullText = new TextDecoder('utf-8').decode(bytes);
    const { project, inlineSymbols } = parseDOMDocumentXml(fullText, cleanName, 'XFL XML');
    for (const sym of inlineSymbols) {
      project.library[sym.name] = sym;
    }
    return project;
  }

  // 3. Check for ZIP archive (Standard Adobe Animate / Flash CS5+ .fla)
  // Scan first 4KB for PK\x03\x04 in case of prepended wrapper bytes
  let hasPkSignature = false;
  for (let i = 0; i <= Math.min(bytes.length - 4, 4096); i++) {
    if (
      bytes[i] === 0x50 &&
      bytes[i + 1] === 0x4b &&
      (bytes[i + 2] === 0x03 || bytes[i + 2] === 0x05) &&
      (bytes[i + 3] === 0x04 || bytes[i + 3] === 0x06)
    ) {
      hasPkSignature = true;
      break;
    }
  }
  if (!hasPkSignature) {
    throw new Error(
      `Unrecognized file format in "${file.name}". Please load a valid Adobe Animate .fla (XFL ZIP) or DOMDocument.xml file.`
    );
  }

  const rawEntries = await extractZipEntriesResilient(buffer);
  const warnings: string[] = [];

  interface ZipFileEntry {
    name: string;
    bytes: Uint8Array;
  }

  const fileEntries: ZipFileEntry[] = Array.from(rawEntries.entries())
    .filter(([name]) => {
      const norm = name.replace(/\\/g, '/');
      if (/^__MACOSX\//i.test(norm) || norm.includes('/__MACOSX/')) return false;
      const base = norm.split('/').pop() || '';
      if (base.startsWith('._')) return false;
      return true;
    })
    .map(([name, entryBytes]) => ({
      name: name.normalize('NFC'),
      bytes: entryBytes,
    }));

  const lowerMap = new Map<string, ZipFileEntry>();
  const registerLookup = (rawKey: string, entry: ZipFileEntry) => {
    const k = rawKey.toLowerCase();
    if (!lowerMap.has(k)) lowerMap.set(k, entry);
    const nfc = rawKey.normalize('NFC').toLowerCase();
    if (!lowerMap.has(nfc)) lowerMap.set(nfc, entry);
    const nfd = rawKey.normalize('NFD').toLowerCase();
    if (!lowerMap.has(nfd)) lowerMap.set(nfd, entry);
  };

  for (const entry of fileEntries) {
    const normalized = entry.name.replace(/\\/g, '/').replace(/^\.\//, '');
    registerLookup(normalized, entry);
    try {
      registerLookup(decodeURIComponent(normalized), entry);
    } catch {
      // ignore malformed URI sequences
    }
  }

  // Locate DOMDocument.xml (at root or inside a subfolder)
  const domEntry =
    fileEntries.find((f) => f.name.replace(/\\/g, '/').toLowerCase() === 'domdocument.xml') ||
    fileEntries
      .filter((f) => f.name.replace(/\\/g, '/').toLowerCase().endsWith('/domdocument.xml'))
      .sort((a, b) => a.name.length - b.name.length)[0];

  if (!domEntry) {
    throw new Error(
      'This .fla archive does not contain DOMDocument.xml. Make sure it is a valid Adobe Animate / Flash CS5+ .fla file.'
    );
  }

  const domNormName = domEntry.name.replace(/\\/g, '/');
  const basePrefix = domNormName.slice(0, domNormName.length - 'DOMDocument.xml'.length);

  const findZipEntry = (relPath: string): ZipFileEntry | undefined => {
    const cleanRel = relPath.normalize('NFC').replace(/\\/g, '/').replace(/^\.\//, '').replace(/^\/+/, '');
    if (!cleanRel) return undefined;
    let decodedRel = cleanRel;
    try {
      decodedRel = decodeURIComponent(cleanRel);
    } catch {
      // ignore
    }
    const candidates = [
      basePrefix + cleanRel,
      basePrefix + 'LIBRARY/' + cleanRel,
      basePrefix + 'bin/' + cleanRel,
      basePrefix + decodedRel,
      basePrefix + 'LIBRARY/' + decodedRel,
      basePrefix + 'bin/' + decodedRel,
      cleanRel,
      'LIBRARY/' + cleanRel,
      'bin/' + cleanRel,
      decodedRel,
      'LIBRARY/' + decodedRel,
      'bin/' + decodedRel,
    ];
    for (const c of candidates) {
      const hit =
        lowerMap.get(c.toLowerCase()) ||
        lowerMap.get(c.normalize('NFD').toLowerCase());
      if (hit) return hit;
    }
    return undefined;
  };

  const utf8Decoder = new TextDecoder('utf-8');
  const domXmlText = utf8Decoder.decode(domEntry.bytes);
  const { project, symbolHrefs, inlineSymbols, bitmapDefs, soundDefs } = parseDOMDocumentXml(
    domXmlText,
    cleanName,
    'FLA (XFL Archive)'
  );

  const library: Record<string, FlaLibraryItem> = {};
  for (const sym of inlineSymbols) {
    library[sym.name] = sym;
  }
  const parser = new DOMParser();

  // Collect all <Include href="..."/> PLUS any LIBRARY/*.xml files inside the zip (deduplicated canonically)
  const symbolPathByCanon = new Map<string, string>();
  const addSymbolPath = (p: string) => {
    const clean = p.normalize('NFC').replace(/\\/g, '/').replace(/^\.\//, '').replace(/^\/+/, '');
    let dec = clean;
    try {
      dec = decodeURIComponent(clean);
    } catch {
      // ignore
    }
    const canon = dec.toLowerCase();
    if (!symbolPathByCanon.has(canon)) {
      symbolPathByCanon.set(canon, clean);
    }
  };

  for (const h of symbolHrefs) addSymbolPath(h);
  const basePrefixLower = basePrefix.toLowerCase();
  const parsedSymbolZipPaths = new Set<string>();

  for (const entry of fileEntries) {
    const norm = entry.name.replace(/\\/g, '/').replace(/^\.\//, '');
    const rel = norm.toLowerCase().startsWith(basePrefixLower)
      ? norm.slice(basePrefix.length).replace(/^\.\//, '')
      : norm;
    if (/^library\/.*\.xml$/i.test(rel)) {
      addSymbolPath(rel.replace(/^library\//i, ''));
    }
  }

  for (const href of symbolPathByCanon.values()) {
    const entry = findZipEntry(href) || findZipEntry('LIBRARY/' + href);
    if (!entry) {
      warnings.push(`Missing symbol file: LIBRARY/${href}`);
      continue;
    }
    parsedSymbolZipPaths.add(entry.name.toLowerCase());
    try {
      const symXml = utf8Decoder.decode(entry.bytes);
      const symDoc = parseXmlSafe(parser, symXml);
      const symRoot = symDoc.documentElement;
      if (!symRoot || (symRoot.localName !== 'DOMSymbolItem' && symRoot.tagName !== 'DOMSymbolItem')) {
        if (symDoc.querySelector('parsererror')) {
          warnings.push(`XML parse error in symbol: ${href}`);
        }
        continue;
      }
      const hrefBase = href.replace(/\.xml$/i, '').replace(/\\/g, '/');
      let decodedHrefBase = hrefBase;
      try {
        decodedHrefBase = decodeURIComponent(hrefBase);
      } catch {
        // ignore
      }
      const symItem = parseSymbolItemElement(symRoot, decodedHrefBase, decodedHrefBase);
      library[symItem.name] = symItem;
    } catch {
      warnings.push(`Failed to parse symbol: ${href}`);
    }
  }

  // Catch any stray <DOMSymbolItem> XMLs outside LIBRARY/ as well
  for (const entry of fileEntries) {
    if (parsedSymbolZipPaths.has(entry.name.toLowerCase())) continue;
    const norm = entry.name.replace(/\\/g, '/');
    if (!/\.xml$/i.test(norm)) continue;
    if (/domdocument\.xml$|metadata\.xml$|publishsettings\.xml$|mobilesettings\.xml$/i.test(norm)) continue;
    try {
      const symXml = utf8Decoder.decode(entry.bytes);
      if (!symXml.includes('DOMSymbolItem')) continue;
      const symDoc = parseXmlSafe(parser, symXml);
      const symRoot = symDoc.documentElement;
      if (!symRoot || (symRoot.localName !== 'DOMSymbolItem' && symRoot.tagName !== 'DOMSymbolItem')) continue;
      const hrefBase = norm.replace(/\.xml$/i, '');
      const symItem = parseSymbolItemElement(symRoot, hrefBase, hrefBase);
      if (!library[symItem.name]) {
        library[symItem.name] = symItem;
      }
    } catch {
      // ignore non-symbol XML
    }
  }

  // Parse Bitmaps from LIBRARY/ or bin/*.dat (try href image first, then datHref fallback)
  const decodedBitmapZipPaths = new Set<string>();
  const measureDataUrl = async (dataUrl: string, fallbackW: number, fallbackH: number): Promise<{ w: number; h: number }> => {
    if (typeof Image === 'undefined' || !dataUrl) {
      return { w: fallbackW || 100, h: fallbackH || 100 };
    }
    return new Promise((resolve) => {
      const img = new Image();
      const timer = setTimeout(() => resolve({ w: fallbackW || 100, h: fallbackH || 100 }), 1200);
      img.onload = () => {
        clearTimeout(timer);
        resolve({
          w: img.naturalWidth > 0 ? img.naturalWidth : fallbackW || 100,
          h: img.naturalHeight > 0 ? img.naturalHeight : fallbackH || 100,
        });
      };
      img.onerror = () => {
        clearTimeout(timer);
        resolve({ w: fallbackW || 100, h: fallbackH || 100 });
      };
      img.src = dataUrl;
    });
  };

  for (const bmp of bitmapDefs) {
    if (!bmp.name) continue;
    const primaryEntry =
      (bmp.href ? findZipEntry(bmp.href) || findZipEntry('LIBRARY/' + bmp.href) : undefined) ||
      findZipEntry('LIBRARY/' + bmp.name) ||
      findZipEntry(bmp.name);
    const datEntry = bmp.datHref
      ? findZipEntry(bmp.datHref) || findZipEntry('bin/' + bmp.datHref)
      : undefined;

    let dataUrl = '';
    let finalW = bmp.width || 0;
    let finalH = bmp.height || 0;

    const tryEntry = async (entry: ZipFileEntry | undefined) => {
      if (!entry) return false;
      const bmpBytes = entry.bytes;
      const mime = detectImageMime(bmpBytes, entry.name);
      if (mime && mime !== 'image/bmp') {
        dataUrl = `data:${mime};base64,${bytesToBase64(bmpBytes)}`;
        decodedBitmapZipPaths.add(entry.name.toLowerCase());
        return true;
      }
      const decoded = await decodeAnimateDatBitmap(bmpBytes, finalW || 100, finalH || 100);
      if (decoded) {
        dataUrl = decoded.dataUrl;
        finalW = finalW || decoded.width;
        finalH = finalH || decoded.height;
        decodedBitmapZipPaths.add(entry.name.toLowerCase());
        return true;
      }
      if (mime === 'image/bmp') {
        dataUrl = `data:image/bmp;base64,${bytesToBase64(bmpBytes)}`;
        decodedBitmapZipPaths.add(entry.name.toLowerCase());
        return true;
      }
      return false;
    };

    const okPrimary = await tryEntry(primaryEntry);
    if (!okPrimary && datEntry && datEntry !== primaryEntry) {
      await tryEntry(datEntry);
    }

    if (dataUrl && (finalW <= 0 || finalH <= 0)) {
      const measured = await measureDataUrl(dataUrl, finalW || 100, finalH || 100);
      finalW = measured.w;
      finalH = measured.h;
    }

    if (!dataUrl) {
      warnings.push(`Could not decode bitmap: ${bmp.name}`);
      finalW = finalW || 100;
      finalH = finalH || 100;
      dataUrl = makeBitmapFallbackDataUrl(bmp.name, finalW, finalH);
    }

    const aliases = Array.from(
      new Set([bmp.name, bmp.href, bmp.datHref].filter((v): v is string => Boolean(v)))
    );

    const item: FlaBitmapItem = {
      kind: 'bitmap',
      name: bmp.name,
      width: Math.max(1, Math.round(finalW)),
      height: Math.max(1, Math.round(finalH)),
      dataUrl,
      href: bmp.href || bmp.name,
      aliases,
    };
    library[bmp.name] = item;
  }

  // Register any unindexed image files present under LIBRARY/ (measuring real pixel dimensions)
  for (const entry of fileEntries) {
    if (decodedBitmapZipPaths.has(entry.name.toLowerCase())) continue;
    const norm = entry.name.replace(/\\/g, '/').replace(/^\.\//, '');
    const rel = norm.toLowerCase().startsWith(basePrefixLower)
      ? norm.slice(basePrefix.length).replace(/^\.\//, '')
      : norm;
    if (!/^library\//i.test(rel)) continue;
    const mime = detectImageMime(entry.bytes, rel);
    if (!mime) continue;
    const libName = rel.replace(/^library\//i, '');
    if (!library[libName]) {
      const dataUrl = `data:${mime};base64,${bytesToBase64(entry.bytes)}`;
      const measured = await measureDataUrl(dataUrl, 128, 128);
      library[libName] = {
        kind: 'bitmap',
        name: libName,
        width: Math.max(1, Math.round(measured.w)),
        height: Math.max(1, Math.round(measured.h)),
        dataUrl,
        href: libName,
        aliases: [libName],
      };
    }
  }

  // Extract indexed and unindexed audio files (MP3, WAV, OGG, M4A, AAC)
  const decodedAudioZipPaths = new Set<string>();
  for (const snd of soundDefs) {
    if (!snd.name) continue;
    const sndEntry =
      (snd.href ? findZipEntry(snd.href) || findZipEntry('LIBRARY/' + snd.href) : undefined) ||
      findZipEntry('LIBRARY/' + snd.name) ||
      findZipEntry(snd.name);
    let dataUrl: string | undefined;
    if (sndEntry) {
      const mime = detectAudioMime(sndEntry.bytes, sndEntry.name) || 'audio/mpeg';
      dataUrl = `data:${mime};base64,${bytesToBase64(sndEntry.bytes)}`;
      decodedAudioZipPaths.add(sndEntry.name.toLowerCase());
    }
    library[snd.name] = {
      kind: 'sound',
      name: snd.name,
      href: snd.href,
      dataUrl,
      aliases: Array.from(new Set([snd.name, snd.href].filter((v): v is string => Boolean(v)))),
    };
  }

  for (const entry of fileEntries) {
    if (decodedAudioZipPaths.has(entry.name.toLowerCase())) continue;
    const norm = entry.name.replace(/\\/g, '/').replace(/^\.\//, '');
    const rel = norm.toLowerCase().startsWith(basePrefixLower)
      ? norm.slice(basePrefix.length).replace(/^\.\//, '')
      : norm;
    if (!/^library\//i.test(rel)) continue;
    const mime = detectAudioMime(entry.bytes, rel);
    if (!mime) continue;
    const libName = rel.replace(/^library\//i, '');
    if (!library[libName]) {
      library[libName] = {
        kind: 'sound',
        name: libName,
        href: libName,
        dataUrl: `data:${mime};base64,${bytesToBase64(entry.bytes)}`,
        aliases: [libName],
      };
    }
  }

  // Post-pass: Sync symbolType from library DOMSymbolItem when <DOMSymbolInstance> omitted explicit symbolType
  const libByClean = new Map<string, FlaLibraryItem>();
  for (const item of Object.values(library)) {
    const keys = [item.name, item.href, ...(item.aliases || [])].filter((v): v is string => Boolean(v));
    for (const k of keys) {
      libByClean.set(k.replace(/\\/g, '/').replace(/\.xml$/i, '').toLowerCase(), item);
    }
  }
  const syncTimelineInstances = (tl: FlaTimeline) => {
    for (const layer of tl.layers) {
      for (const frame of layer.frames) {
        for (const el of frame.elements) {
          if (el.kind === 'symbol' && !el.hasExplicitSymbolType) {
            const matched = libByClean.get(
              el.libraryItemName.replace(/\\/g, '/').replace(/\.xml$/i, '').toLowerCase()
            );
            if (matched && matched.kind === 'symbol') {
              el.symbolType = matched.itemType;
            }
          }
        }
      }
    }
  };
  for (const sc of project.scenes) syncTimelineInstances(sc);
  for (const item of Object.values(library)) {
    if (item.kind === 'symbol') syncTimelineInstances(item.timeline);
  }

  project.library = library;
  project.parseWarnings = warnings;
  return project;
}

// ============================================================================
// REAL XFL .FLA EXPORTER (Writes valid Adobe Animate / XFL ZIP archive)
// ============================================================================

function escapeXml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function serializeMatrixXml(m: Matrix2D, indent: string): string {
  return `${indent}<matrix>\n${indent}  <Matrix a="${m.a.toFixed(6)}" b="${m.b.toFixed(6)}" c="${m.c.toFixed(6)}" d="${m.d.toFixed(6)}" tx="${m.tx.toFixed(2)}" ty="${m.ty.toFixed(2)}"/>\n${indent}</matrix>`;
}

function serializePointXml(p: Point2D, indent: string): string {
  return `${indent}<transformationPoint>\n${indent}  <Point x="${p.x.toFixed(2)}" y="${p.y.toFixed(2)}"/>\n${indent}</transformationPoint>`;
}

function subpathsToEdgeString(subpaths: VectorSegment[][]): string {
  const parts: string[] = [];
  for (const sp of subpaths) {
    for (const seg of sp) {
      if (seg.type === 'M') {
        parts.push(`!${Math.round(seg.x * 20)} ${Math.round(seg.y * 20)}`);
      } else if (seg.type === 'L') {
        parts.push(`|${Math.round(seg.x * 20)} ${Math.round(seg.y * 20)}`);
      } else if (seg.type === 'Q') {
        parts.push(
          `[${Math.round(seg.cx * 20)} ${Math.round(seg.cy * 20)} ${Math.round(seg.x * 20)} ${Math.round(seg.y * 20)}`
        );
      }
    }
  }
  return parts.join('');
}

function serializeFillStyleXml(f: FlaFillStyle, indent: string): string {
  if (f.type === 'solid') {
    const alphaAttr = f.alpha < 1 ? ` alpha="${f.alpha.toFixed(3)}"` : '';
    return `${indent}<FillStyle index="${f.index}">\n${indent}  <SolidColor color="${escapeXml(f.color)}"${alphaAttr}/>\n${indent}</FillStyle>`;
  }
  if (f.type === 'linear' || f.type === 'radial') {
    const tag = f.type === 'linear' ? 'LinearGradient' : 'RadialGradient';
    const entriesXml = f.entries
      .map(
        (e) =>
          `${indent}    <GradientEntry color="${escapeXml(e.color)}" alpha="${e.alpha.toFixed(3)}" ratio="${e.ratio.toFixed(3)}"/>`
      )
      .join('\n');
    return `${indent}<FillStyle index="${f.index}">\n${indent}  <${tag}>\n${serializeMatrixXml(f.matrix, indent + '    ')}\n${entriesXml}\n${indent}  </${tag}>\n${indent}</FillStyle>`;
  }
  return `${indent}<FillStyle index="${f.index}">\n${indent}  <SolidColor color="#888888"/>\n${indent}</FillStyle>`;
}

function serializeStrokeStyleXml(s: FlaStrokeStyle, indent: string): string {
  const alphaAttr = s.alpha < 1 ? ` alpha="${s.alpha.toFixed(3)}"` : '';
  return (
    `${indent}<StrokeStyle index="${s.index}">\n` +
    `${indent}  <SolidStroke scaleMode="normal" weight="${s.weight}" caps="${s.caps || 'round'}" joints="${s.joints || 'round'}">\n` +
    `${indent}    <fill>\n` +
    `${indent}      <SolidColor color="${escapeXml(s.color)}"${alphaAttr}/>\n` +
    `${indent}    </fill>\n` +
    `${indent}  </SolidStroke>\n` +
    `${indent}</StrokeStyle>`
  );
}

function serializeElementXml(el: FlaElement, indent: string): string {
  if (el.kind === 'shape') {
    const fillsXml = el.fills.length
      ? `${indent}  <fills>\n${el.fills.map((f) => serializeFillStyleXml(f, indent + '    ')).join('\n')}\n${indent}  </fills>\n`
      : '';
    const strokesXml = el.strokes.length
      ? `${indent}  <strokes>\n${el.strokes.map((s) => serializeStrokeStyleXml(s, indent + '    ')).join('\n')}\n${indent}  </strokes>\n`
      : '';

    let edgesInner = '';
    if (el.rawEdges && el.rawEdges.length > 0 && el.fillPaths.length === 0 && el.strokePaths.length === 0) {
      edgesInner = el.rawEdges
        .map(
          (re) =>
            `${indent}    <Edge fillStyle0="${re.fillStyle0}" fillStyle1="${re.fillStyle1}" strokeStyle="${re.strokeStyle}" edges="${escapeXml(re.edges)}"/>`
        )
        .join('\n');
    } else {
      const edgeTags: string[] = [];
      for (const fp of el.fillPaths) {
        const edgeStr = subpathsToEdgeString(fp.subpaths);
        if (edgeStr) {
          edgeTags.push(
            `${indent}    <Edge fillStyle1="${fp.fillStyleIndex}" edges="${escapeXml(edgeStr)}"/>`
          );
        }
      }
      for (const sp of el.strokePaths) {
        const edgeStr = subpathsToEdgeString(sp.subpaths);
        if (edgeStr) {
          edgeTags.push(
            `${indent}    <Edge strokeStyle="${sp.strokeStyleIndex}" edges="${escapeXml(edgeStr)}"/>`
          );
        }
      }
      edgesInner = edgeTags.join('\n');
    }

    const edgesXml = edgesInner ? `${indent}  <edges>\n${edgesInner}\n${indent}  </edges>\n` : '';
    return (
      `${indent}<DOMShape>\n` +
      `${serializeMatrixXml(el.matrix, indent + '  ')}\n` +
      `${serializePointXml(el.transformationPoint, indent + '  ')}\n` +
      fillsXml +
      strokesXml +
      edgesXml +
      `${indent}</DOMShape>`
    );
  }

  if (el.kind === 'symbol') {
    const colorAttrs: string[] = [];
    if (el.alphaMultiplier < 1) colorAttrs.push(`alphaMultiplier="${el.alphaMultiplier.toFixed(3)}"`);
    if (el.tintColor) {
      colorAttrs.push(`tintColor="${escapeXml(el.tintColor)}"`);
      colorAttrs.push(`tintMultiplier="${(el.tintMultiplier ?? 0).toFixed(3)}"`);
    }
    if (el.brightness) colorAttrs.push(`brightness="${el.brightness.toFixed(3)}"`);
    const colorXml = colorAttrs.length
      ? `${indent}  <color>\n${indent}    <Color ${colorAttrs.join(' ')}/>\n${indent}  </color>\n`
      : '';
    const filtersXml = el.filters && el.filters.length
      ? `${indent}  <filters>\n` +
        el.filters
          .map((flt) => {
            if (flt.type === 'dropShadow') {
              return `${indent}    <DropShadowFilter blurX="${flt.blurX}" blurY="${flt.blurY}" distance="${flt.distance}" angle="${flt.angle}" color="${escapeXml(flt.color)}" alpha="${flt.alpha}"/>`;
            }
            if (flt.type === 'glow') {
              return `${indent}    <GlowFilter blurX="${flt.blurX}" blurY="${flt.blurY}" color="${escapeXml(flt.color)}" alpha="${flt.alpha}"/>`;
            }
            return `${indent}    <BlurFilter blurX="${flt.blurX}" blurY="${flt.blurY}"/>`;
          })
          .join('\n') +
        `\n${indent}  </filters>\n`
      : '';
    const blendAttr = el.blendMode ? ` blendMode="${escapeXml(el.blendMode)}"` : '';
    return (
      `${indent}<DOMSymbolInstance libraryItemName="${escapeXml(el.libraryItemName)}" symbolType="${el.symbolType}" loop="${el.loop}" firstFrame="${el.firstFrame}"${blendAttr}>\n` +
      `${serializeMatrixXml(el.matrix, indent + '  ')}\n` +
      `${serializePointXml(el.transformationPoint, indent + '  ')}\n` +
      colorXml +
      filtersXml +
      `${indent}</DOMSymbolInstance>`
    );
  }

  if (el.kind === 'bitmap') {
    return (
      `${indent}<DOMBitmapInstance libraryItemName="${escapeXml(el.libraryItemName)}">\n` +
      `${serializeMatrixXml(el.matrix, indent + '  ')}\n` +
      `${serializePointXml(el.transformationPoint, indent + '  ')}\n` +
      `${indent}</DOMBitmapInstance>`
    );
  }

  return (
    `${indent}<DOMStaticText width="${el.width}" height="${el.height}" isSelectable="true">\n` +
    `${serializeMatrixXml(el.matrix, indent + '  ')}\n` +
    `${serializePointXml(el.transformationPoint, indent + '  ')}\n` +
    `${indent}  <textRuns>\n` +
    `${indent}    <DOMTextRun>\n` +
    `${indent}      <characters>${escapeXml(el.text)}</characters>\n` +
    `${indent}      <textAttrs>\n` +
    `${indent}        <DOMTextAttrs alignment="${el.align}" size="${el.fontSize}" face="${escapeXml(el.fontFamily)}" fillColor="${escapeXml(el.color)}"/>\n` +
    `${indent}      </textAttrs>\n` +
    `${indent}    </DOMTextRun>\n` +
    `${indent}  </textRuns>\n` +
    `${indent}</DOMStaticText>`
  );
}

function serializeTimelineXml(tl: FlaTimeline, indent: string): string {
  const layersXml = tl.layers
    .map((layer) => {
      const framesXml = layer.frames
        .map((frame) => {
          const attrs = [
            `index="${frame.index}"`,
            frame.duration > 1 ? `duration="${frame.duration}"` : '',
            frame.name ? `name="${escapeXml(frame.name)}"` : '',
            frame.tweenType !== 'none' ? `tweenType="${frame.tweenType}"` : '',
            frame.acceleration !== 0 ? `acceleration="${frame.acceleration}"` : '',
            frame.motionTweenRotate ? `motionTweenRotate="${frame.motionTweenRotate}"` : '',
            frame.motionTweenRotateTimes ? `motionTweenRotateTimes="${frame.motionTweenRotateTimes}"` : '',
            frame.soundName ? `soundName="${escapeXml(frame.soundName)}"` : '',
            frame.soundSync ? `soundSync="${frame.soundSync}"` : '',
            `keyMode="9728"`,
          ]
            .filter(Boolean)
            .join(' ');
          const elementsXml = frame.elements
            .map((el) => serializeElementXml(el, indent + '          '))
            .join('\n');
          return (
            `${indent}      <DOMFrame ${attrs}>\n` +
            `${indent}        <elements>\n` +
            (elementsXml ? `${elementsXml}\n` : '') +
            `${indent}        </elements>\n` +
            `${indent}      </DOMFrame>`
          );
        })
        .join('\n');

      const layerAttrs = [
        `name="${escapeXml(layer.name)}"`,
        `color="${escapeXml(layer.color)}"`,
        !layer.visible ? `visible="false"` : '',
        layer.locked ? `locked="true"` : '',
        layer.outline ? `outline="true"` : '',
        layer.layerType !== 'normal' ? `layerType="${layer.layerType}"` : '',
      ]
        .filter(Boolean)
        .join(' ');

      return (
        `${indent}    <DOMLayer ${layerAttrs}>\n` +
        `${indent}      <frames>\n` +
        `${framesXml}\n` +
        `${indent}      </frames>\n` +
        `${indent}    </DOMLayer>`
      );
    })
    .join('\n');

  return (
    `${indent}<DOMTimeline name="${escapeXml(tl.name)}">\n` +
    `${indent}  <layers>\n` +
    `${layersXml}\n` +
    `${indent}  </layers>\n` +
    `${indent}</DOMTimeline>`
  );
}

export async function exportFlaFile(project: FlaProject): Promise<Blob> {
  const zip = new JSZip();
  zip.file('mimetype', 'application/vnd.adobe.xfl', { compression: 'STORE' });
  zip.file(
    'META-INF/metadata.xml',
    `<?xml version="1.0" encoding="UTF-8"?>\n<x:xmpmeta xmlns:x="adobe:ns:meta/">\n  <rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">\n    <rdf:Description rdf:about="" xmlns:xmp="http://ns.adobe.com/xap/1.0/">\n      <xmp:CreatorTool>Abode AniWeb</xmp:CreatorTool>\n    </rdf:Description>\n  </rdf:RDF>\n</x:xmpmeta>`
  );

  const symbolIncludes: string[] = [];
  const bitmapItemsXml: string[] = [];

  for (const item of Object.values(project.library)) {
    if (item.kind === 'symbol') {
      const safeFile = `${item.name}.xml`;
      symbolIncludes.push(`    <Include href="${escapeXml(safeFile)}" loadImmediate="false"/>`);
      const symXml =
        `<DOMSymbolItem xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xmlns="http://ns.adobe.com/xfl/2008/" name="${escapeXml(item.name)}" symbolType="${item.itemType}">\n` +
        `  <timeline>\n` +
        `${serializeTimelineXml(item.timeline, '    ')}\n` +
        `  </timeline>\n` +
        `</DOMSymbolItem>`;
      zip.file(`LIBRARY/${safeFile}`, symXml);
    } else if (item.kind === 'bitmap') {
      const href = item.href || `${item.name}.png`;
      bitmapItemsXml.push(
        `    <DOMBitmapItem name="${escapeXml(item.name)}" href="${escapeXml(href)}" frameRight="${item.width * 20}" frameBottom="${item.height * 20}"/>`
      );
      if (item.dataUrl.startsWith('data:')) {
        const base64 = item.dataUrl.split(',')[1];
        if (base64) {
          zip.file(`LIBRARY/${href}`, base64, { base64: true, compression: 'STORE' });
        }
      }
    }
  }

  const mediaSection = bitmapItemsXml.length
    ? `  <media>\n${bitmapItemsXml.join('\n')}\n  </media>\n`
    : '';
  const symbolsSection = symbolIncludes.length
    ? `  <symbols>\n${symbolIncludes.join('\n')}\n  </symbols>\n`
    : '';

  const timelinesXml = project.scenes
    .map((scene) => serializeTimelineXml(scene, '    '))
    .join('\n');

  const domDocXml =
    `<DOMDocument xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xmlns="http://ns.adobe.com/xfl/2008/" width="${project.width}" height="${project.height}" frameRate="${project.frameRate}" backgroundColor="${escapeXml(project.backgroundColor)}" currentTimeline="${project.currentSceneIndex + 1}" xflVersion="2.971">\n` +
    mediaSection +
    symbolsSection +
    `  <timelines>\n` +
    `${timelinesXml}\n` +
    `  </timelines>\n` +
    `</DOMDocument>`;

  zip.file('DOMDocument.xml', domDocXml);

  return zip.generateAsync({
    type: 'blob',
    compression: 'DEFLATE',
    compressionOptions: { level: 1 },
  });
}
