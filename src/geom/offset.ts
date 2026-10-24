import type { HostCurve } from './curve';
import { frameAt, subPoints, cornersBetween } from './curve';
import { Vec, add, sub, mul, norm, dot, lineIntersect, dist, angleBetween, perp } from './vec';

export type JoinStyle = 'miter' | 'round';

/** Corners with |turn| below this are passed through smoothly (no motif). */
export const MINOR_CORNER = (8 * Math.PI) / 180;
const MITER_LIMIT = 4;

function pieceOffset(c: HostCurve, a: number, b: number, t: number): Vec[] {
  const sp = subPoints(c, a, b);
  const n = sp.pts.length;
  if (n < 2) return sp.pts.map((p) => p);
  const out: Vec[] = [];
  for (let i = 0; i < n; i++) {
    let tan: Vec;
    if (i === 0) tan = norm(sub(sp.pts[1], sp.pts[0]));
    else if (i === n - 1) tan = norm(sub(sp.pts[n - 1], sp.pts[n - 2]));
    else tan = frameAt(c, sp.s[i]).t;
    const nn = perp(tan);
    out.push(add(sp.pts[i], mul(nn, t)));
  }
  return out;
}

function endTangent(pts: Vec[], atEnd: boolean): Vec {
  const n = pts.length;
  for (let k = 1; k < n; k++) {
    const a = atEnd ? pts[n - 1 - k] : pts[k - 1];
    const b = atEnd ? pts[n - k] : pts[k];
    if (dist(a, b) > 1e-9) return norm(sub(b, a));
  }
  return { x: 1, y: 0 };
}

/**
 * Offset of the host between s0 and s1 at lateral distance t (left positive),
 * joined at authored corners: outer side miter/round, inner side trimmed to the
 * intersection. Smooth curvature is followed sample by sample.
 */
export function offsetPath(
  c: HostCurve,
  s0: number,
  s1: number,
  t: number,
  joinAt: (cornerS: number) => JoinStyle = () => 'miter',
): Vec[] {
  const corners = cornersBetween(c, s0, s1);
  const cuts = [s0, ...corners.map((k) => k.s), s1];
  let pts = pieceOffset(c, cuts[0], cuts[1], t);
  for (let k = 0; k < corners.length; k++) {
    const next = pieceOffset(c, cuts[k + 1], cuts[k + 2], t);
    pts = joinPieces(pts, next, frameAt(c, corners[k].s).p, t, corners[k].angle, joinAt(corners[k].s));
  }
  return pts;
}

export function joinPieces(A: Vec[], B: Vec[], corner: Vec, t: number, angle: number, style: JoinStyle): Vec[] {
  if (A.length < 2) return [...A, ...B];
  if (B.length < 2) return [...A, ...B];
  const ta = endTangent(A, true);
  const tb = endTangent(B, false);
  const aEnd = A[A.length - 1];
  const bStart = B[0];
  if (Math.abs(t) < 1e-9 || Math.abs(angle) < 1e-6) {
    return [...A, ...(dist(aEnd, bStart) < 1e-9 ? B.slice(1) : B)];
  }
  const inner = Math.sign(angle) * t > 0;
  if (inner) {
    const X = lineIntersect(aEnd, ta, bStart, tb);
    if (!X) return [...A, ...B];
    const keepA = A.filter((p, i) => i === 0 || dot(sub(p, X.p), ta) < -1e-9);
    const keepB = B.filter((p, i) => i === B.length - 1 || dot(sub(p, X.p), tb) > 1e-9);
    return [...keepA, X.p, ...keepB];
  }
  // outer side
  if (style === 'round') {
    const r = Math.abs(t);
    const a0 = Math.atan2(aEnd.y - corner.y, aEnd.x - corner.x);
    let sweep = angleBetween(sub(aEnd, corner), sub(bStart, corner));
    // outer arc turns the same way as the path
    if (Math.sign(sweep) !== Math.sign(angle) && Math.abs(sweep) > 1e-9) sweep += Math.sign(angle) * 2 * Math.PI;
    const n = Math.max(2, Math.ceil(Math.abs(sweep) / (Math.PI / 36)));
    const arc: Vec[] = [];
    for (let i = 1; i < n; i++) {
      const th = a0 + (sweep * i) / n;
      arc.push({ x: corner.x + r * Math.cos(th), y: corner.y + r * Math.sin(th) });
    }
    return [...A, ...arc, ...B];
  }
  const X = lineIntersect(aEnd, ta, bStart, tb);
  if (!X || X.t < 0 || dist(X.p, corner) > MITER_LIMIT * Math.abs(t)) {
    return [...A, ...B]; // bevel
  }
  return [...A, X.p, ...B];
}

/** Offset of an entire closed host (full loop) as a closed ring (first == last). */
export function offsetLoop(c: HostCurve, t: number, joinAt: (cornerS: number) => JoinStyle = () => 'miter'): Vec[] {
  if (c.corners.length === 0) {
    const pts = c.pts.map((p, i) => add(p, mul(perp(c.tan[i]), t)));
    pts[pts.length - 1] = { ...pts[0] };
    return pts;
  }
  const k = c.corners[0];
  const s0 = k.s;
  const body = offsetPath(c, s0, s0 + c.length, t, joinAt);
  const corner = frameAt(c, s0).p;
  const ta = endTangent(body, true);
  const tb = endTangent(body, false);
  const aEnd = body[body.length - 1];
  const bStart = body[0];
  const inner = Math.sign(k.angle) * t > 0;
  if (Math.abs(t) < 1e-9) return [...body.slice(0, -1), { ...body[0] }];
  if (inner) {
    const X = lineIntersect(aEnd, ta, bStart, tb);
    if (!X) return [...body, { ...body[0] }];
    const kept = body.filter((p) => dot(sub(p, X.p), ta) < -1e-9 && dot(sub(p, X.p), tb) > 1e-9);
    return [X.p, ...kept, { ...X.p }];
  }
  const joined = joinPieces(body, [bStart, body[1]], corner, t, k.angle, joinAt(s0));
  // joined ends with [..., join pts, bStart, body[1]] → close the ring at bStart
  const ring = joined.slice(0, joined.length - 1);
  return ring;
}
