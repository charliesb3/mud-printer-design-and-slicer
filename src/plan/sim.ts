import type { PrintPlan, Timing } from './plan';
import type { Vec } from '../geom/vec';

export interface SimState {
  t: number;
  move: number;
  p: Vec;
  kind: 'print' | 'travel' | 'done';
  layer: number;
  lift: number;
  /** fraction of the move completed */
  f: number;
}

/** Index of the move active at time t (binary search on cumulative times). */
export function moveAt(timing: Timing, t: number): number {
  const T = timing.t;
  let lo = 0;
  let hi = T.length - 1;
  if (t <= 0) return 0;
  if (t >= T[hi]) return hi - 1;
  while (hi - lo > 1) {
    const m = (lo + hi) >> 1;
    if (T[m] <= t) lo = m;
    else hi = m;
  }
  return lo;
}

/** Point reached after travelling `d` along a polyline. */
export function along(pts: Vec[], d: number): Vec {
  let acc = 0;
  for (let i = 1; i < pts.length; i++) {
    const l = Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y);
    if (acc + l >= d) {
      const f = l > 0 ? (d - acc) / l : 0;
      return { x: pts[i - 1].x + (pts[i].x - pts[i - 1].x) * f, y: pts[i - 1].y + (pts[i].y - pts[i - 1].y) * f };
    }
    acc += l;
  }
  return pts[pts.length - 1];
}

/** Simulation state at time t: exactly the plan's motion, timed by `timing`. */
export function positionAt(plan: PrintPlan, timing: Timing, t: number): SimState {
  if (plan.moves.length === 0) return { t, move: 0, p: { x: 0, y: 0 }, kind: 'done', layer: 0, lift: 0, f: 0 };
  const total = timing.total;
  const tt = Math.max(0, Math.min(total, t));
  const m = moveAt(timing, tt);
  const mv = plan.moves[m];
  const dt = timing.t[m + 1] - timing.t[m];
  const f = dt > 0 ? (tt - timing.t[m]) / dt : 1;
  return { t: tt, move: m, p: along(mv.pts, f * mv.length), kind: tt >= total ? 'done' : mv.kind, layer: mv.layer, lift: mv.lift, f };
}

/** Time at which the simulation reaches each vertex of each move. */
export function vertexTimes(plan: PrintPlan, timing: Timing): { move: number; k: number; t: number }[] {
  const out: { move: number; k: number; t: number }[] = [];
  plan.moves.forEach((mv, m) => {
    const t0 = timing.t[m];
    const t1 = timing.t[m + 1];
    let acc = 0;
    for (let k = 1; k < mv.pts.length; k++) {
      acc += Math.hypot(mv.pts[k].x - mv.pts[k - 1].x, mv.pts[k].y - mv.pts[k - 1].y);
      // sample just before the vertex time so we stay within this move
      out.push({ move: m, k, t: mv.length > 0 ? t0 + ((t1 - t0) * acc) / mv.length : t1 });
    }
  });
  return out;
}
