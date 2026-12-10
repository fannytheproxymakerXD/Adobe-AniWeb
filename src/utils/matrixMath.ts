import type { Matrix2D, Point2D } from '../types/fla';

export const IDENTITY_MATRIX: Matrix2D = {
  a: 1,
  b: 0,
  c: 0,
  d: 1,
  tx: 0,
  ty: 0,
};

export function cloneMatrix(m: Matrix2D): Matrix2D {
  return { a: m.a, b: m.b, c: m.c, d: m.d, tx: m.tx, ty: m.ty };
}

export function multiplyMatrices(m1: Matrix2D, m2: Matrix2D): Matrix2D {
  return {
    a: m1.a * m2.a + m1.c * m2.b,
    b: m1.b * m2.a + m1.d * m2.b,
    c: m1.a * m2.c + m1.c * m2.d,
    d: m1.b * m2.c + m1.d * m2.d,
    tx: m1.a * m2.tx + m1.c * m2.ty + m1.tx,
    ty: m1.b * m2.tx + m1.d * m2.ty + m1.ty,
  };
}

export function invertMatrix(m: Matrix2D): Matrix2D {
  const det = m.a * m.d - m.b * m.c;
  if (Math.abs(det) < 1e-8) {
    return { ...IDENTITY_MATRIX };
  }
  const invDet = 1 / det;
  return {
    a: m.d * invDet,
    b: -m.b * invDet,
    c: -m.c * invDet,
    d: m.a * invDet,
    tx: (m.c * m.ty - m.d * m.tx) * invDet,
    ty: (m.b * m.tx - m.a * m.ty) * invDet,
  };
}

export function transformPoint(m: Matrix2D, p: Point2D): Point2D {
  return {
    x: m.a * p.x + m.c * p.y + m.tx,
    y: m.b * p.x + m.d * p.y + m.ty,
  };
}

export interface DecomposedMatrix {
  tx: number;
  ty: number;
  scaleX: number;
  scaleY: number;
  rotationDeg: number;
  skewXDeg: number;
  skewYDeg: number;
}

export function decomposeMatrix(m: Matrix2D): DecomposedMatrix {
  const scaleX = Math.hypot(m.a, m.b);
  const scaleYMag = Math.hypot(m.c, m.d);
  const det = m.a * m.d - m.b * m.c;
  const signedScaleY = det < 0 ? -scaleYMag : scaleYMag;

  // Handle degenerate zero-scale gracefully without flipping rotation
  const skewYRad = scaleX > 1e-6 ? Math.atan2(m.b, m.a) : signedScaleY < 0 ? Math.atan2(m.c, -m.d) : Math.atan2(-m.c, m.d);
  const skewXRad =
    scaleYMag > 1e-6
      ? signedScaleY < 0
        ? Math.atan2(m.c, -m.d)
        : Math.atan2(-m.c, m.d)
      : skewYRad;

  return {
    tx: m.tx,
    ty: m.ty,
    scaleX,
    scaleY: signedScaleY,
    rotationDeg: (skewYRad * 180) / Math.PI,
    skewXDeg: ((skewXRad - skewYRad) * 180) / Math.PI,
    skewYDeg: (skewYRad * 180) / Math.PI,
  };
}

export function composeMatrix(
  tx: number,
  ty: number,
  scaleX: number,
  scaleY: number,
  rotationDeg: number,
  skewXDeg = 0
): Matrix2D {
  const rotRad = (rotationDeg * Math.PI) / 180;
  const skewRad = ((rotationDeg + skewXDeg) * Math.PI) / 180;
  return {
    a: scaleX * Math.cos(rotRad),
    b: scaleX * Math.sin(rotRad),
    c: -scaleY * Math.sin(skewRad),
    d: scaleY * Math.cos(skewRad),
    tx,
    ty,
  };
}

export function applyFlashEasing(t: number, acceleration: number): number {
  if (!acceleration) return t;
  const clamped = Math.max(-100, Math.min(100, acceleration)) / 100;
  if (clamped > 0) {
    const power = 1 + clamped * 1.5;
    return 1 - Math.pow(1 - t, power);
  } else {
    const power = 1 + Math.abs(clamped) * 1.5;
    return Math.pow(t, power);
  }
}

function shortestAngleDelta(fromDeg: number, toDeg: number): number {
  let diff = ((toDeg - fromDeg + 180) % 360) - 180;
  if (diff < -180) diff += 360;
  return diff;
}

export function interpolateMatrices(
  m1: Matrix2D,
  m2: Matrix2D,
  rawT: number,
  acceleration = 0,
  pivot: Point2D = { x: 0, y: 0 },
  rotateMode?: 'none' | 'auto' | 'clockwise' | 'counter-clockwise',
  rotateTimes = 0
): Matrix2D {
  const t = applyFlashEasing(Math.max(0, Math.min(1, rawT)), acceleration);
  const d1 = decomposeMatrix(m1);
  const d2 = decomposeMatrix(m2);

  // If one matrix is flipped and the other isn't, or skew flips across 180, interpolate matrix elements directly
  // around the pivot to avoid unwanted 180-degree spin artifacts.
  const sameFlip = (d1.scaleY < 0) === (d2.scaleY < 0);
  if (!sameFlip) {
    return {
      a: m1.a + (m2.a - m1.a) * t,
      b: m1.b + (m2.b - m1.b) * t,
      c: m1.c + (m2.c - m1.c) * t,
      d: m1.d + (m2.d - m1.d) * t,
      tx: m1.tx + (m2.tx - m1.tx) * t,
      ty: m1.ty + (m2.ty - m1.ty) * t,
    };
  }

  const p1 = transformPoint(m1, pivot);
  const p2 = transformPoint(m2, pivot);
  const px = p1.x + (p2.x - p1.x) * t;
  const py = p1.y + (p2.y - p1.y) * t;

  const scaleX = d1.scaleX + (d2.scaleX - d1.scaleX) * t;
  const scaleY = d1.scaleY + (d2.scaleY - d1.scaleY) * t;

  let rotDelta = shortestAngleDelta(d1.rotationDeg, d2.rotationDeg);
  const extraSpins = Math.max(0, Math.round(rotateTimes || 0)) * 360;
  if (rotateMode === 'clockwise') {
    const cw = (((d2.rotationDeg - d1.rotationDeg) % 360) + 360) % 360;
    rotDelta = cw + extraSpins;
  } else if (rotateMode === 'counter-clockwise') {
    const ccw = (((d2.rotationDeg - d1.rotationDeg) % 360) - 360) % 360;
    rotDelta = ccw - extraSpins;
  }

  const rot = d1.rotationDeg + rotDelta * t;
  const skewX = d1.skewXDeg + shortestAngleDelta(d1.skewXDeg, d2.skewXDeg) * t;

  const linear = composeMatrix(0, 0, scaleX, scaleY, rot, skewX);
  return {
    ...linear,
    tx: px - (linear.a * pivot.x + linear.c * pivot.y),
    ty: py - (linear.b * pivot.x + linear.d * pivot.y),
  };
}
