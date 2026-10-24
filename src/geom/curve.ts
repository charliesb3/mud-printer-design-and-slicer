import type { Shape, PathNode } from '../model/types';
import { Vec, add, sub, mul, norm, dist, rot, angleBetween, closestOnSegment, perp, TAU } from './vec';

/**
 * A host curve: dense arc-length parameterized polyline with exact tangents
 * and explicit *authored* corners. Smooth curves (circles, ellipses, smooth
 * Bézier joins) never carry corners, regardless of sampling density.
 */
export interface HostCurve {
  pts: Vec[];
  /** cumulative arc length at each sample */
  s: number[];
  /** unit tangent at each sample (outgoing tangent at corners) */
  tan: Vec[];
  /** incoming tangent where it differs (corners) */
  tanIn: (Vec | null)[];
  closed: boolean;
  length: number;
  /** arc lengths of authored corners (sorted) with turn angle (signed, rad) */
  corners: { s: number; i: number; angle: number }[];
}

const MAX_STEP = 0.25;

function bez(p0: Vec, p1: Vec, p2: Vec, p3: Vec, t: number): Vec {
  const u = 1 - t;
  const a = u * u * u;
  const b = 3 * u * u * t;
  const c = 3 * u * t * t;
  const d = t * t * t;
  return { x: a * p0.x + b * p1.x + c * p2.x + d * p3.x, y: a * p0.y + b * p1.y + c * p2.y + d * p3.y };
}

function bezD(p0: Vec, p1: Vec, p2: Vec, p3: Vec, t: number): Vec {
  const u = 1 - t;
  const a = 3 * u * u;
  const b = 6 * u * t;
  const c = 3 * t * t;
  return {
    x: a * (p1.x - p0.x) + b * (p2.x - p1.x) + c * (p3.x - p2.x),
    y: a * (p1.y - p0.y) + b * (p2.y - p1.y) + c * (p3.y - p2.y),
  };
}

interface RawSeg {
  pts: Vec[];
  tans: Vec[];
}

function sampleCubic(p0: Vec, p1: Vec, p2: Vec, p3: Vec): RawSeg {
  // estimate length via control polygon, then pick step count
  const est = dist(p0, p1) + dist(p1, p2) + dist(p2, p3);
  const n = Math.max(8, Math.ceil(est / (MAX_STEP * 0.5)));
  const pts: Vec[] = [];
  const tans: Vec[] = [];
  for (let k = 0; k <= n; k++) {
    const t = k / n;
    pts.push(bez(p0, p1, p2, p3, t));
    let d = bezD(p0, p1, p2, p3, t);
    if (Math.hypot(d.x, d.y) < 1e-9) {
      // degenerate handle at endpoint: use nearby derivative
      d = bezD(p0, p1, p2, p3, Math.min(1, Math.max(0, t + (t < 0.5 ? 1e-3 : -1e-3))));
    }
    tans.push(norm(d));
  }
  return { pts, tans };
}

function sampleLine(a: Vec, b: Vec): RawSeg {
  const L = dist(a, b);
  const n = Math.max(1, Math.ceil(L / MAX_STEP));
  const t = norm(sub(b, a));
  const pts: Vec[] = [];
  const tans: Vec[] = [];
  for (let k = 0; k <= n; k++) {
    pts.push({ x: a.x + ((b.x - a.x) * k) / n, y: a.y + ((b.y - a.y) * k) / n });
    tans.push(t);
  }
  return { pts, tans };
}

function nodeSegment(a: PathNode, b: PathNode): RawSeg {
  const pa = { x: a.x, y: a.y };
  const pb = { x: b.x, y: b.y };
  const ho = a.hout;
  const hi = b.hin;
  if ((ho && (ho.x || ho.y)) || (hi && (hi.x || hi.y))) {
    return sampleCubic(pa, ho ? add(pa, ho) : pa, hi ? add(pb, hi) : pb, pb);
  }
  return sampleLine(pa, pb);
}

const CORNER_EPS = 1e-3; // rad: authored tangent discontinuity

function fromSegments(segs: RawSeg[], closed: boolean): HostCurve {
  const pts: Vec[] = [];
  const tan: Vec[] = [];
  const tanIn: (Vec | null)[] = [];
  const cornerIdx: { i: number; angle: number }[] = [];
  segs.forEach((seg, k) => {
    const start = k === 0 ? 0 : 1;
    if (k > 0) {
      // junction between segments: last point already pushed
      const i = pts.length - 1;
      const tin = tan[i];
      const tout = seg.tans[0];
      const ang = angleBetween(tin, tout);
      if (Math.abs(ang) > CORNER_EPS) {
        tanIn[i] = tin;
        cornerIdx.push({ i, angle: ang });
      }
      tan[i] = tout;
    }
    for (let j = start; j < seg.pts.length; j++) {
      pts.push(seg.pts[j]);
      tan.push(seg.tans[j]);
      tanIn.push(null);
    }
  });
  if (closed && pts.length > 1) {
    // closing: last point equals first; check corner at seam
    const last = pts.length - 1;
    const ang = angleBetween(tan[last], tan[0]);
    if (Math.abs(ang) > CORNER_EPS) {
      tanIn[0] = tan[last];
      cornerIdx.push({ i: 0, angle: ang });
    }
  }
  const s: number[] = [0];
  for (let i = 1; i < pts.length; i++) s.push(s[i - 1] + dist(pts[i - 1], pts[i]));
  const corners = cornerIdx.map((c) => ({ s: s[c.i], i: c.i, angle: c.angle })).sort((a, b) => a.s - b.s);
  return { pts, s, tan, tanIn, closed, length: s[s.length - 1], corners };
}

export function shapeToCurve(shape: Shape): HostCurve {
  switch (shape.type) {
    case 'path': {
      const nodes = shape.nodes;
      const segs: RawSeg[] = [];
      for (let i = 0; i + 1 < nodes.length; i++) segs.push(nodeSegment(nodes[i], nodes[i + 1]));
      if (shape.closed && nodes.length > 2) segs.push(nodeSegment(nodes[nodes.length - 1], nodes[0]));
      if (segs.length === 0) segs.push(sampleLine(nodes[0], nodes[0]));
      return fromSegments(segs, shape.closed && nodes.length > 2);
    }
    case 'rect': {
      const c = rectCorners(shape);
      const segs = [0, 1, 2, 3].map((i) => sampleLine(c[i], c[(i + 1) % 4]));
      return fromSegments(segs, true);
    }
    case 'circle':
      return ellipseCurve(shape.cx, shape.cy, shape.r, shape.r, 0);
    case 'ellipse':
      return ellipseCurve(shape.cx, shape.cy, shape.rx, shape.ry, shape.rot);
  }
}

export function rectCorners(r: { cx: number; cy: number; w: number; h: number; rot: number }): Vec[] {
  const a = (r.rot * Math.PI) / 180;
  const hw = r.w / 2;
  const hh = r.h / 2;
  // counter-clockwise starting at bottom-left (seam on bottom-left corner)
  return [
    { x: -hw, y: -hh },
    { x: hw, y: -hh },
    { x: hw, y: hh },
    { x: -hw, y: hh },
  ].map((p) => add({ x: r.cx, y: r.cy }, rot(p, a)));
}

function ellipseCurve(cx: number, cy: number, rx: number, ry: number, rotDeg: number): HostCurve {
  const a = (rotDeg * Math.PI) / 180;
  const per = Math.PI * (3 * (rx + ry) - Math.sqrt((3 * rx + ry) * (rx + 3 * ry)));
  const minR = Math.min(rx, ry);
  const stepAng = Math.min(MAX_STEP / Math.max(rx, ry), Math.PI / 180);
  const n = Math.max(48, Math.ceil(TAU / stepAng), Math.ceil(per / MAX_STEP));
  void minR;
  const pts: Vec[] = [];
  const tans: Vec[] = [];
  for (let k = 0; k <= n; k++) {
    const th = (TAU * k) / n;
    const p = { x: rx * Math.cos(th), y: ry * Math.sin(th) };
    const d = { x: -rx * Math.sin(th), y: ry * Math.cos(th) };
    pts.push(add({ x: cx, y: cy }, rot(p, a)));
    tans.push(norm(rot(d, a)));
  }
  pts[n] = { ...pts[0] };
  return fromSegments([{ pts, tans }], true);
}

// ---------------------------------------------------------------------------
// Queries

/** Index of the sample segment containing arc length s (s clamped / wrapped). */
function segIndex(c: HostCurve, s: number): number {
  const S = c.s;
  let lo = 0;
  let hi = S.length - 1;
  while (hi - lo > 1) {
    const m = (lo + hi) >> 1;
    if (S[m] <= s) lo = m;
    else hi = m;
  }
  return lo;
}

export function wrapS(c: HostCurve, s: number): number {
  if (!c.closed) return Math.max(0, Math.min(c.length, s));
  const L = c.length;
  return ((s % L) + L) % L;
}

export interface Frame {
  p: Vec;
  t: Vec;
  n: Vec; // left normal
}

export function frameAt(c: HostCurve, sIn: number): Frame {
  const s = wrapS(c, sIn);
  const i = segIndex(c, s);
  const j = Math.min(i + 1, c.pts.length - 1);
  const ds = c.s[j] - c.s[i];
  const f = ds > 0 ? (s - c.s[i]) / ds : 0;
  const p = { x: c.pts[i].x + (c.pts[j].x - c.pts[i].x) * f, y: c.pts[i].y + (c.pts[j].y - c.pts[i].y) * f };
  const ta = c.tan[i];
  const tb = c.tanIn[j] ?? c.tan[j];
  const t = norm({ x: ta.x + (tb.x - ta.x) * f, y: ta.y + (tb.y - ta.y) * f });
  return { p, t, n: perp(t) };
}

export function pointAt(c: HostCurve, s: number): Vec {
  return frameAt(c, s).p;
}

/** Nearest arc length to p. Optionally restrict to a window around a hint. */
export function project(c: HostCurve, p: Vec, hint?: number, window?: number): { s: number; d: number } {
  let best = Infinity;
  let bestS = 0;
  let i0 = 0;
  let i1 = c.pts.length - 1;
  const scan = (a: number, b: number) => {
    for (let i = a; i < b; i++) {
      const r = closestOnSegment(p, c.pts[i], c.pts[i + 1]);
      if (r.d2 < best) {
        best = r.d2;
        bestS = c.s[i] + (c.s[i + 1] - c.s[i]) * r.t;
      }
    }
  };
  if (hint !== undefined && window !== undefined) {
    const lo = hint - window;
    const hi = hint + window;
    if (c.closed && (lo < 0 || hi > c.length)) {
      scan(0, c.pts.length - 1);
    } else {
      i0 = segIndex(c, Math.max(0, lo));
      i1 = Math.min(c.pts.length - 1, segIndex(c, Math.min(c.length, hi)) + 1);
      scan(i0, i1);
    }
  } else {
    scan(i0, i1);
  }
  return { s: bestS, d: Math.sqrt(best) };
}

/** Sub-polyline of the host between s0 and s1 (s0<s1; wraps on closed curves).
 * Returned s values are continuous (may exceed [0, L] on closed curves). */
export function subPoints(c: HostCurve, s0: number, s1: number): { pts: Vec[]; s: number[] } {
  const out: Vec[] = [];
  const ss: number[] = [];
  if (!(s1 > s0)) return { pts: out, s: ss };
  const L = c.length;
  const pushRange = (a: number, b: number, offset: number, skipFirst: boolean) => {
    if (!skipFirst) {
      out.push(frameAt(c, a).p);
      ss.push(a + offset);
    }
    const ia = segIndex(c, a);
    const ib = segIndex(c, b);
    for (let i = ia + 1; i <= ib; i++) {
      if (c.s[i] > a + 1e-9 && c.s[i] < b - 1e-9) {
        out.push(c.pts[i]);
        ss.push(c.s[i] + offset);
      }
    }
    out.push(b >= L ? c.pts[c.pts.length - 1] : frameAt(c, b).p);
    ss.push(b + offset);
  };
  if (!c.closed) {
    pushRange(Math.max(0, s0), Math.min(L, s1), 0, false);
    return { pts: out, s: ss };
  }
  let a = wrapS(c, s0);
  let off = s0 - a;
  let remaining = s1 - s0;
  let first = true;
  while (remaining > 1e-12) {
    const b = Math.min(L, a + remaining);
    pushRange(a, b, off, !first);
    remaining -= b - a;
    a = 0;
    off += L;
    first = false;
  }
  return { pts: out, s: ss };
}

/** Authored corners strictly inside (s0, s1). */
export function cornersBetween(c: HostCurve, s0: number, s1: number): { s: number; angle: number; i: number }[] {
  const res: { s: number; angle: number; i: number }[] = [];
  const L = c.length;
  for (const k of c.corners) {
    for (const shift of c.closed ? [-L, 0, L] : [0]) {
      const s = k.s + shift;
      if (s > s0 + 1e-9 && s < s1 - 1e-9) res.push({ s, angle: k.angle, i: k.i });
    }
  }
  return res.sort((a, b) => a.s - b.s);
}

/** Curvature radius estimate (min) of a curve; Infinity for straight. */
export function minRadius(c: HostCurve): number {
  let minR = Infinity;
  for (let i = 1; i + 1 < c.pts.length; i++) {
    if (c.tanIn[i]) continue;
    const ds = c.s[i + 1] - c.s[i - 1];
    if (ds <= 0) continue;
    const ang = Math.abs(angleBetween(c.tan[i - 1], c.tan[i + 1]));
    if (ang > 1e-9) minR = Math.min(minR, ds / ang);
  }
  return minR;
}

export function transformCurve(c: HostCurve, f: (p: Vec) => Vec, rotRad: number, scale: number): HostCurve {
  const pts = c.pts.map(f);
  const r = (t: Vec) => rot(t, rotRad);
  return {
    pts,
    s: c.s.map((x) => x * scale),
    tan: c.tan.map(r),
    tanIn: c.tanIn.map((t) => (t ? r(t) : null)),
    closed: c.closed,
    length: c.length * scale,
    corners: c.corners.map((k) => ({ s: k.s * scale, i: k.i, angle: k.angle })),
  };
}

export { mul };
