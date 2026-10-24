import { Vec, add, mul, sub, dist } from '../geom/vec';
import { cubic } from './mapping';
import type { EndStyle } from '../model/types';

/**
 * A strand/lane terminal that a motif connects.
 * World: `p`, `d` (exact outward tangent). Host-local: `s`, `t` and the
 * outward direction (`ds`, `dt`) in (s, t) space.
 */
export interface Term {
  p: Vec;
  d: Vec;
  s: number;
  t: number;
  ds: number;
  dt: number;
  beadId: number;
  end: 0 | 1;
}

/** (u, v) cap space: u = distance outward past the tip line (≤ 0 inside), v = lateral t. */
interface UV {
  u: number;
  v: number;
}

function cubicUV(a: UV, b: UV, c: UV, d: UV, n: number): UV[] {
  return cubic({ x: a.u, y: a.v }, { x: b.u, y: b.v }, { x: c.u, y: c.v }, { x: d.u, y: d.v }, n).map((q) => ({ u: q.x, v: q.y }));
}

/**
 * Cap joining two terminals inside a bound zone, built in (u, v) so it
 * follows the host (curved hosts included). `uA/uB` are the terminals' u.
 */
export function capPairUV(A: { u: number; v: number; du: number; dv: number }, B: { u: number; v: number; du: number; dv: number }, style: EndStyle, bead: number): UV[] {
  const ZA = Math.max(0.05, -A.u);
  const ZB = Math.max(0.05, -B.u);
  const pa = { u: A.u, v: A.v };
  const pb = { u: B.u, v: B.v };
  const sg = Math.sign(B.v - A.v) || 1;
  if (style === 'flat') {
    const fil = Math.max(0.1, Math.min(bead * 0.6, Math.abs(A.v - B.v) / 4, Math.min(ZA, ZB) * 0.8));
    const Q1 = { u: -fil, v: A.v };
    const R1 = { u: 0, v: A.v + sg * fil };
    const R2 = { u: 0, v: B.v - sg * fil };
    const Q2 = { u: -fil, v: B.v };
    const hA = Math.max(0.05, (ZA - fil) / 3);
    const hB = Math.max(0.05, (ZB - fil) / 3);
    const k = 0.5523 * fil;
    const a1 = cubicUV(pa, { u: pa.u + A.du * hA, v: pa.v + A.dv * hA }, { u: Q1.u - hA, v: Q1.v }, Q1, 8);
    const a2 = cubicUV(Q1, { u: Q1.u + k, v: Q1.v }, { u: R1.u, v: R1.v - sg * k }, R1, 6);
    const a4 = cubicUV(R2, { u: R2.u, v: R2.v + sg * k }, { u: Q2.u + k, v: Q2.v }, Q2, 6);
    const a5 = cubicUV(Q2, { u: Q2.u - hB, v: Q2.v }, { u: pb.u + B.du * hB, v: pb.v + B.dv * hB }, pb, 8);
    return [...a1, ...a2.slice(1), R2, ...a4.slice(1), ...a5.slice(1)];
  }
  if (style === 'looped') {
    // α-loop: each strand sweeps across toward the other side, the loop turns at the tip
    const D = Math.abs(A.v - B.v);
    const T = { u: 0, v: (A.v + B.v) / 2 };
    const k = D * 0.75;
    const c1 = cubicUV(pa, { u: pa.u + A.du * ZA * 0.9, v: pa.v + A.dv * ZA * 0.9 }, { u: T.u, v: T.v + sg * k }, T, 28);
    const c2 = cubicUV(T, { u: T.u, v: T.v - sg * k }, { u: pb.u + B.du * ZB * 0.9, v: pb.v + B.dv * ZB * 0.9 }, pb, 28);
    return [...c1, ...c2.slice(1)];
  }
  const h = (4 / 3) * Math.max(ZA, ZB);
  return cubicUV(pa, { u: pa.u + A.du * h, v: pa.v + A.dv * h }, { u: pb.u + B.du * h, v: pb.v + B.dv * h }, pb, 32);
}

/** Ear for an unpaired terminal: an out-and-back hairpin ending beside it (open end). */
export function earUV(A: { u: number; v: number; du: number; dv: number }, bead: number, towardV: number): UV[] {
  const Z = Math.max(0.05, -A.u);
  const back = { u: A.u, v: A.v + Math.sign(towardV - A.v || 1) * bead * 0.9 };
  const h = (4 / 3) * Z;
  return cubicUV({ u: A.u, v: A.v }, { u: A.u + A.du * h, v: A.v + A.dv * h }, { u: back.u + h, v: back.v }, back, 20);
}

/** Smooth connector from an outgoing terminal A to an incoming terminal B (dB points along travel at B). */
export function connector(A: Vec, dA: Vec, B: Vec, dB: Vec, n = 20): Vec[] {
  const L = dist(A, B);
  if (L < 1e-6) return [A, B];
  const h = L * 0.38;
  return cubic(A, add(A, mul(dA, h)), sub(B, mul(dB, h)), B, n);
}
