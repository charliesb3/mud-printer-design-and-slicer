import type { HostCurve } from '../geom/curve';
import { frameAt } from '../geom/curve';
import { Vec, add, mul } from '../geom/vec';

/**
 * Map host-local (s, t) to world: P(s) + t·N(s). Beyond the ends of an open
 * host the frame is extrapolated linearly along the end tangent.
 */
export function mapST(c: HostCurve, s: number, t: number): Vec {
  if (!c.closed && (s < 0 || s > c.length)) {
    const se = s < 0 ? 0 : c.length;
    const f = frameAt(c, se);
    const p = add(f.p, mul(f.t, s - se));
    return add(p, mul(f.n, t));
  }
  const f = frameAt(c, s);
  return add(f.p, mul(f.n, t));
}

export function tangentAt(c: HostCurve, s: number): Vec {
  if (!c.closed && (s < 0 || s > c.length)) return frameAt(c, s < 0 ? 0 : c.length).t;
  return frameAt(c, s).t;
}

/** Sample a function t(s) over [a, b] into world points at ~step spacing. */
export function sampleST(c: HostCurve, a: number, b: number, tOf: (s: number) => number, step = 0.2): Vec[] {
  const n = Math.max(1, Math.ceil(Math.abs(b - a) / step));
  const out: Vec[] = [];
  for (let i = 0; i <= n; i++) {
    const s = a + ((b - a) * i) / n;
    out.push(mapST(c, s, tOf(s)));
  }
  return out;
}

/** Sample a parametric (s(u), t(u)) curve, u∈[0,1]. */
export function sampleParam(c: HostCurve, n: number, f: (u: number) => { s: number; t: number }): Vec[] {
  const out: Vec[] = [];
  for (let i = 0; i <= n; i++) {
    const q = f(i / n);
    out.push(mapST(c, q.s, q.t));
  }
  return out;
}

/** Cubic Bézier in world. */
export function cubic(p0: Vec, p1: Vec, p2: Vec, p3: Vec, n = 24): Vec[] {
  const out: Vec[] = [];
  for (let i = 0; i <= n; i++) {
    const t = i / n;
    const u = 1 - t;
    out.push({
      x: u * u * u * p0.x + 3 * u * u * t * p1.x + 3 * u * t * t * p2.x + t * t * t * p3.x,
      y: u * u * u * p0.y + 3 * u * u * t * p1.y + 3 * u * t * t * p2.y + t * t * t * p3.y,
    });
  }
  return out;
}
