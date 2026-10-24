import type { Bead, SupportFinding } from './types';
import type { Material } from '../model/types';
import { Vec, closestOnSegment, sub, norm, dist } from '../geom/vec';
import { pointInRings } from '../arch/envelope';

const CELL = 2;

class SegIndex {
  private grid = new Map<string, [Vec, Vec][]>();
  constructor(beads: Bead[]) {
    for (const b of beads)
      for (let i = 0; i + 1 < b.pts.length; i++) {
        const a = b.pts[i];
        const c = b.pts[i + 1];
        if (!(Math.abs(a.x) < 1e6 && Math.abs(a.y) < 1e6 && Math.abs(c.x) < 1e6 && Math.abs(c.y) < 1e6)) continue;
        const x0 = Math.floor(Math.min(a.x, c.x) / CELL);
        const x1 = Math.floor(Math.max(a.x, c.x) / CELL);
        const y0 = Math.floor(Math.min(a.y, c.y) / CELL);
        const y1 = Math.floor(Math.max(a.y, c.y) / CELL);
        for (let x = x0; x <= x1; x++)
          for (let y = y0; y <= y1; y++) {
            const k = `${x},${y}`;
            if (!this.grid.has(k)) this.grid.set(k, []);
            this.grid.get(k)!.push([a, c]);
          }
      }
  }
  nearest(p: Vec, radius: number): number {
    let best = radius * radius;
    const gx = Math.floor(p.x / CELL);
    const gy = Math.floor(p.y / CELL);
    const r = Math.ceil(radius / CELL);
    for (let dx = -r; dx <= r; dx++)
      for (let dy = -r; dy <= r; dy++) {
        const segs = this.grid.get(`${gx + dx},${gy + dy}`);
        if (!segs) continue;
        for (const [a, c] of segs) {
          const d = closestOnSegment(p, a, c).d2;
          if (d < best) best = d;
        }
      }
    return Math.sqrt(best);
  }
}

/**
 * Authoritative bead-level support: each bead edge (centre ± b/2 across the
 * bead) must lie within Maximum Overhang of the material deposited below.
 */
export function finalSupport(
  below: Bead[] | null,
  cur: Bead[],
  layer: number,
  z: number,
  mat: Material,
  headerZones: Vec[][][],
): SupportFinding[] {
  if (!below) return [];
  const idx = new SegIndex(below);
  const half = mat.beadWidth / 2;
  const radius = half * 2 + mat.maxOverhang + 2;
  const out: SupportFinding[] = [];
  for (const b of cur) {
    let run: { worst: number; at: Vec } | null = null;
    const flush = () => {
      if (run) {
        out.push({
          layer,
          z,
          x: run.at.x,
          y: run.at.y,
          overhang: run.worst,
          wallIds: b.wallIds,
          kind: 'final',
          message: run.worst >= radius - 1e-6 ? 'Bead has no material below it.' : `Bead overhangs ${run.worst.toFixed(2)} in (limit ${mat.maxOverhang} in).`,
        });
      }
      run = null;
    };
    const step = 0.5;
    for (let i = 0; i + 1 < b.pts.length; i++) {
      const a = b.pts[i];
      const c = b.pts[i + 1];
      const L = dist(a, c);
      if (L < 1e-9) continue;
      const t = norm(sub(c, a));
      const n = { x: -t.y, y: t.x };
      const m = Math.max(1, Math.ceil(L / step));
      for (let k = 0; k < m; k++) {
        const f = k / m;
        const p = { x: a.x + (c.x - a.x) * f, y: a.y + (c.y - a.y) * f };
        if (headerZones.some((rings) => pointInRings(p, rings))) continue;
        let ov = 0;
        for (const sgn of [1, -1]) {
          const e = { x: p.x + n.x * half * sgn, y: p.y + n.y * half * sgn };
          const d = idx.nearest(e, radius);
          ov = Math.max(ov, d - half);
        }
        if (ov > mat.maxOverhang + 1e-4) {
          if (!run || ov > run.worst) run = { worst: ov, at: p };
        } else flush();
      }
    }
    flush();
  }
  return out;
}
