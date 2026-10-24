import type { Project, Wall } from '../model/types';
import { globalCurves, wallWidth, stateTopology } from './layer';
import { frameAt } from '../geom/curve';
import { angleBetween, type Vec } from '../geom/vec';
import { minRadius } from '../geom/curve';

export interface WallIssue {
  wallId: string;
  message: string;
}

/** Tightest curvature the wall can follow: its inner bead line must not fold. */
export function curvatureIssue(p: Project, w: Wall): WallIssue | null {
  const c = globalCurves.get(w);
  const R = minRadius(c);
  if (!Number.isFinite(R)) return null;
  const width = wallWidth(p, w, 1);
  const off = w.alignment === 'center' || w.kind === 'thin' ? width / 2 : width;
  const need = off + p.material.beadWidth / 2;
  if (R >= need) return null;
  return {
    wallId: w.id,
    message: `${w.name} curves with a radius of ${R.toFixed(1)} in, tighter than its ${off.toFixed(1)} in half-width allows (needs ≥ ${need.toFixed(1)} in): its inner face would fold. Increase the radius or reduce the thickness.`,
  };
}

const SHALLOW = (25 * Math.PI) / 180;

/** Junctions whose walls meet at a very shallow angle cannot be resolved cleanly. */
export function junctionIssues(p: Project): WallIssue[] {
  const out: WallIssue[] = [];
  const states = ['base', ...p.variants.map((v) => v.id)];
  const seen = new Set<string>();
  for (const st of states) {
    for (const j of stateTopology(p, st).junctions) {
      if (seen.has(j.key)) continue;
      seen.add(j.key);
      const dirs: { wallId: string; d: Vec }[] = [];
      for (const m of j.members) {
        const w = p.walls.find((x) => x.id === m.wallId);
        if (!w) continue;
        const f = frameAt(globalCurves.get(w), m.s);
        if (m.role === 'start' || m.role === 'through') dirs.push({ wallId: w.id, d: f.t });
        if (m.role === 'end' || m.role === 'through') dirs.push({ wallId: w.id, d: { x: -f.t.x, y: -f.t.y } });
      }
      for (let i = 0; i < dirs.length; i++)
        for (let k = i + 1; k < dirs.length; k++) {
          if (dirs[i].wallId === dirs[k].wallId) continue;
          const ang = Math.abs(angleBetween(dirs[i].d, dirs[k].d));
          if (ang < SHALLOW) {
            const a = p.walls.find((x) => x.id === dirs[i].wallId)!.name;
            const b = p.walls.find((x) => x.id === dirs[k].wallId)!.name;
            out.push({ wallId: dirs[i].wallId, message: `${a} meets ${b} at ${((ang * 180) / Math.PI).toFixed(0)}° — too shallow to resolve the junction cleanly (needs ≥ 25°).` });
          }
        }
    }
  }
  return out;
}

/** Architectural validity problems that make construction meaningless (reported, never drawn around). */
export function wallIssues(p: Project): WallIssue[] {
  const out: WallIssue[] = [...junctionIssues(p)];
  for (const w of p.walls) {
    const c = globalCurves.get(w);
    if (c.length < p.material.beadWidth * 2) out.push({ wallId: w.id, message: `${w.name} is shorter than two bead widths.` });
    const k = curvatureIssue(p, w);
    if (k) out.push(k);
  }
  return out;
}
