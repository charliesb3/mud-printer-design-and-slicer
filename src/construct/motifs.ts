import { Vec, add, mul, sub, dot, dist } from '../geom/vec';
import { cubic } from './mapping';
import type { EndStyle } from '../model/types';

/** A strand/lane end that a motif connects. `d` points outward (toward the bound). */
export interface Term {
  p: Vec;
  d: Vec;
  /** lateral coordinate (chain orientation) */
  t: number;
  beadId: number;
  end: 0 | 1;
}

/** Local frame at a bound tip: `out` points out of the territory, `n` lateral (+t). */
export interface TipFrame {
  tip: Vec; // tip centre point (on the tip line, lateral t = 0 of chain centreline)
  out: Vec;
  n: Vec;
  tc: number; // lateral coordinate of `tip`
}

function toWorld(f: TipFrame, u: number, v: number): Vec {
  return add(f.tip, add(mul(f.out, u), mul(f.n, v - f.tc)));
}

function depthTo(f: TipFrame, p: Vec): number {
  return Math.max(0.05, dot(sub(f.tip, p), f.out));
}

/** Cap joining two terminals inside the bound zone. */
export function capPair(A: Term, B: Term, f: TipFrame, style: EndStyle, bead: number): Vec[] {
  const ZA = depthTo(f, A.p);
  const ZB = depthTo(f, B.p);
  if (style === 'flat') {
    const fil = Math.max(0.1, Math.min(bead * 0.6, Math.abs(A.t - B.t) / 4, Math.min(ZA, ZB) * 0.8));
    const sg = Math.sign(B.t - A.t) || 1;
    const Q1 = toWorld(f, -fil, A.t);
    const R1 = toWorld(f, 0, A.t + sg * fil);
    const R2 = toWorld(f, 0, B.t - sg * fil);
    const Q2 = toWorld(f, -fil, B.t);
    const hA = Math.max(0.05, (ZA - fil) / 3);
    const hB = Math.max(0.05, (ZB - fil) / 3);
    const k = 0.5523 * fil;
    const a1 = cubic(A.p, add(A.p, mul(A.d, hA)), sub(Q1, mul(f.out, hA)), Q1, 8);
    const a2 = cubic(Q1, add(Q1, mul(f.out, k)), sub(R1, mul(f.n, sg * k)), R1, 6);
    const a3 = [R1, R2];
    const a4 = cubic(R2, add(R2, mul(f.n, sg * k)), add(Q2, mul(f.out, k)), Q2, 6);
    const a5 = cubic(Q2, sub(Q2, mul(f.out, hB)), add(B.p, mul(B.d, hB)), B.p, 8);
    return [...a1, ...a2.slice(1), ...a3.slice(1), ...a4.slice(1), ...a5.slice(1)];
  }
  if (style === 'looped') {
    const D = Math.abs(A.t - B.t);
    const sg = Math.sign(B.t - A.t) || 1;
    const T = toWorld(f, 0, (A.t + B.t) / 2);
    const k = D * 0.75;
    // A sweeps across to approach the tip from B's side, then the loop turns back across to B: α-loop
    const c1 = cubic(A.p, add(A.p, mul(A.d, ZA * 0.9)), sub(T, mul(f.n, -sg * k)), T, 28);
    const c2 = cubic(T, add(T, mul(f.n, -sg * k)), add(B.p, mul(B.d, ZB * 0.9)), B.p, 28);
    return [...c1, ...c2.slice(1)];
  }
  // rounded
  const h = (4 / 3) * Math.max(ZA, ZB);
  return cubic(A.p, add(A.p, mul(A.d, h)), add(B.p, mul(B.d, h)), B.p, 32);
}

/** Ear for an unpaired terminal: an out-and-back hairpin ending beside it (open end). */
export function ear(A: Term, f: TipFrame, bead: number, towardT: number): Vec[] {
  const Z = depthTo(f, A.p);
  const back = add(A.p, mul(f.n, Math.sign(towardT - A.t || 1) * bead * 0.9));
  const h = (4 / 3) * Z;
  return cubic(A.p, add(A.p, mul(A.d, h)), add(back, mul(f.out, h)), back, 20);
}

/** Smooth connector from an outgoing terminal A to an incoming terminal B (dB points along travel at B). */
export function connector(A: Vec, dA: Vec, B: Vec, dB: Vec, n = 20): Vec[] {
  const L = dist(A, B);
  if (L < 1e-6) return [A, B];
  const h = L * 0.38;
  return cubic(A, add(A, mul(dA, h)), sub(B, mul(dB, h)), B, n);
}
