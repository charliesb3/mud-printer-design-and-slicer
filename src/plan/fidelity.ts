import type { PrintPlan } from './plan';
import type { MudJob } from './mudjob';
import { DECIMALS } from './mudjob';
import type { Timing } from './plan';
import { vertexTimes, positionAt, along } from './sim';

export interface MotionPoint {
  x: number;
  y: number;
  kind: 'print' | 'travel';
  layer: number;
  lift: number;
}

/** Ordered motion targets of the authoritative plan (what the machine must visit). */
export function planMotion(plan: PrintPlan): MotionPoint[] {
  const out: MotionPoint[] = [];
  for (const m of plan.moves) {
    if (m.kind === 'travel') {
      const q = m.pts[m.pts.length - 1];
      out.push({ x: q.x, y: q.y, kind: 'travel', layer: m.layer, lift: m.lift });
    } else {
      for (let k = 1; k < m.pts.length; k++) out.push({ x: m.pts[k].x, y: m.pts[k].y, kind: 'print', layer: m.layer, lift: m.lift });
    }
  }
  return out;
}

/** Re-read exported machine motion from the job's G-code exactly as a controller would. */
export function jobMotion(job: MudJob): MotionPoint[] {
  const out: MotionPoint[] = [];
  for (const lift of job.lifts) {
    const travel = new Set(lift.travel_lines);
    const marks = [...lift.layer_marks].sort((a, b) => a.line - b.line);
    let mi = -1;
    let x = NaN;
    let y = NaN;
    lift.gcode.forEach((raw, i) => {
      while (mi + 1 < marks.length && marks[mi + 1].line <= i) mi++;
      const line = raw.replace(/\(.*?\)/g, '').replace(/;.*$/, '').trim().toUpperCase();
      if (!line) return;
      const words = [...line.matchAll(/([A-Z])([-+]?\d*\.?\d+)/g)].map((m) => [m[1], Number(m[2])] as [string, number]);
      const X = words.find((w) => w[0] === 'X');
      const Y = words.find((w) => w[0] === 'Y');
      if (!X && !Y) return;
      x = X ? X[1] : x;
      y = Y ? Y[1] : y;
      out.push({ x, y, kind: travel.has(i) ? 'travel' : 'print', layer: mi >= 0 ? marks[mi].layer : -1, lift: lift.index });
    });
  }
  return out;
}

export interface FidelityReport {
  ok: boolean;
  planPoints: number;
  jobPoints: number;
  maxDeviation: number;
  kindMismatches: number;
  layerMismatches: number;
  liftMismatches: number;
  firstProblem: string | null;
}

export function compareMotion(a: MotionPoint[], b: MotionPoint[], tol = 0.5 * 10 ** -DECIMALS + 1e-9): FidelityReport {
  let maxDev = 0;
  let kind = 0;
  let layer = 0;
  let lift = 0;
  let first: string | null = null;
  const n = Math.min(a.length, b.length);
  for (let i = 0; i < n; i++) {
    const d = Math.max(Math.abs(a[i].x - b[i].x), Math.abs(a[i].y - b[i].y));
    if (d > maxDev) maxDev = d;
    if (d > tol && !first) first = `point ${i}: (${a[i].x}, ${a[i].y}) vs (${b[i].x}, ${b[i].y})`;
    if (a[i].kind !== b[i].kind) {
      kind++;
      if (!first) first = `point ${i}: ${a[i].kind} vs ${b[i].kind}`;
    }
    if (a[i].layer !== b[i].layer) {
      layer++;
      if (!first) first = `point ${i}: layer ${a[i].layer} vs ${b[i].layer}`;
    }
    if (a[i].lift !== b[i].lift) {
      lift++;
      if (!first) first = `point ${i}: lift ${a[i].lift} vs ${b[i].lift}`;
    }
  }
  if (a.length !== b.length && !first) first = `point count ${a.length} vs ${b.length}`;
  return {
    ok: a.length === b.length && maxDev <= tol && kind === 0 && layer === 0 && lift === 0,
    planPoints: a.length,
    jobPoints: b.length,
    maxDeviation: maxDev,
    kindMismatches: kind,
    layerMismatches: layer,
    liftMismatches: lift,
    firstProblem: first,
  };
}

/**
 * Stationary Simulation: the playback position evaluated at the time each plan
 * vertex is reached (this exercises the Simulation's own timing/interpolation).
 */
export function simulationMotion(plan: PrintPlan, timing: Timing): MotionPoint[] {
  const out: MotionPoint[] = [];
  for (const v of vertexTimes(plan, timing)) {
    const mv = plan.moves[v.move];
    // evaluate within the move (avoid the boundary belonging to the next move)
    const T0 = timing.t[v.move];
    const T1 = timing.t[v.move + 1];
    const f = T1 > T0 ? (v.t - T0) / (T1 - T0) : 1;
    const p = along(mv.pts, f * mv.length);
    const st = positionAt(plan, timing, Math.min(v.t, T1 - (T1 - T0) * 1e-12));
    // only a zero-duration move cannot be observed by playback
    const q = T1 > T0 ? st.p : p;
    if (mv.kind === 'travel' && v.k < mv.pts.length - 1) continue;
    out.push({ x: q.x, y: q.y, kind: mv.kind, layer: mv.layer, lift: mv.lift });
  }
  return out;
}
