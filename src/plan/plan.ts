import type { Project } from '../model/types';
import type { GenerationResult } from '../engine/pipeline';
import type { Vec } from '../geom/vec';
import { planHash } from '../engine/hash';

export interface PlanMove {
  kind: 'print' | 'travel';
  pts: Vec[];
  layer: number;
  lift: number;
  wallIds: string[];
  systemIds: string[];
  length: number;
}

export interface PlanLift {
  index: number;
  firstLayer: number;
  lastLayer: number;
  zBottom: number;
  zTop: number;
  firstMove: number;
  lastMove: number; // exclusive
}

export interface PlanLayer {
  index: number;
  z: number;
  zTop: number;
  lift: number;
  firstMove: number;
  lastMove: number; // exclusive
}

/** The one authoritative ordered representation of the intended print. */
export interface PrintPlan {
  hash: string;
  constructionHash: string;
  layerHeight: number;
  lifts: PlanLift[];
  layers: PlanLayer[];
  moves: PlanMove[];
  totals: { print: number; travel: number; moves: number };
}

export interface Timing {
  hash: string;
  printSpeed: number;
  travelSpeed: number;
  /** cumulative seconds at the start of each move; length moves+1 */
  t: Float64Array;
  total: number;
  perLift: number[];
}

function plen(pts: Vec[]): number {
  let L = 0;
  for (let i = 1; i < pts.length; i++) L += Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y);
  return L;
}

/** Whole layers grouped into lifts no taller than the machine's Z travel. */
export function liftRanges(layerCount: number, layerHeight: number, liftZ: number): [number, number][] {
  const per = Math.max(1, Math.floor(liftZ / layerHeight + 1e-9));
  const out: [number, number][] = [];
  for (let a = 0; a < layerCount; a += per) out.push([a, Math.min(layerCount - 1, a + per - 1)]);
  return out;
}

export function buildPlan(p: Project, gen: GenerationResult): PrintPlan {
  const lh = p.assembly.layerHeight;
  const ranges = liftRanges(gen.layers.length, lh, p.machine.liftZ);
  const moves: PlanMove[] = [];
  const lifts: PlanLift[] = [];
  const layers: PlanLayer[] = [];
  let pos: Vec = { x: 0, y: 0 };
  let printL = 0;
  let travelL = 0;
  ranges.forEach(([a, b], li) => {
    const firstMove = moves.length;
    for (let i = a; i <= b; i++) {
      const L = gen.layers[i];
      const lf = moves.length;
      const firstPrint = L.runs.find((r) => r.kind === 'print');
      if (firstPrint) {
        // every layer begins with a travel to its first print point (controller re-entry point)
        const tp = [pos, firstPrint.pts[0]];
        const len = plen(tp);
        moves.push({ kind: 'travel', pts: tp, layer: i, lift: li, wallIds: [], systemIds: [], length: len });
        travelL += len;
      }
      for (const r of L.runs) {
        const len = plen(r.pts);
        if (r.kind === 'travel' && len < 1e-9) continue;
        moves.push({ kind: r.kind, pts: r.pts, layer: i, lift: li, wallIds: r.wallIds, systemIds: r.systemIds, length: len });
        if (r.kind === 'print') printL += len;
        else travelL += len;
        pos = r.pts[r.pts.length - 1];
      }
      layers.push({ index: i, z: L.zBottom, zTop: L.zBottom + lh, lift: li, firstMove: lf, lastMove: moves.length });
    }
    lifts.push({ index: li, firstLayer: a, lastLayer: b, zBottom: a * lh, zTop: (b + 1) * lh, firstMove, lastMove: moves.length });
  });
  return {
    hash: planHash(p),
    constructionHash: gen.hash,
    layerHeight: lh,
    lifts,
    layers,
    moves,
    totals: { print: printL, travel: travelL, moves: moves.length },
  };
}

/** Speed-only re-timing: never changes geometry or order. */
export function timePlan(plan: PrintPlan, printSpeed: number, travelSpeed: number, hash: string): Timing {
  const t = new Float64Array(plan.moves.length + 1);
  for (let i = 0; i < plan.moves.length; i++) {
    const m = plan.moves[i];
    const v = (m.kind === 'print' ? printSpeed : travelSpeed) / 60;
    t[i + 1] = t[i] + (v > 0 ? m.length / v : 0);
  }
  const perLift = plan.lifts.map((l) => t[l.lastMove] - t[l.firstMove]);
  return { hash, printSpeed, travelSpeed, t, total: t[plan.moves.length], perLift };
}
