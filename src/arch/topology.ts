import type { Wall } from '../model/types';
import type { HostCurve } from '../geom/curve';
import { project, frameAt } from '../geom/curve';
import { Vec, dist, segIntersect } from '../geom/vec';

export const JOIN_TOL = 0.05;

export type Role = 'start' | 'end' | 'through';

export interface JunctionMember {
  wallId: string;
  role: Role;
  /** arc length on the member's own curve */
  s: number;
}

export interface Junction {
  key: string;
  point: Vec;
  members: JunctionMember[];
}

export interface Crossing {
  key: string; // wallA|wallB (sorted)
  a: string;
  b: string;
  point: Vec;
  sa: number;
  sb: number;
}

export function junctionKey(members: { wallId: string; role: Role }[]): string {
  return members
    .map((m) => `${m.wallId}:${m.role}`)
    .sort()
    .join('|');
}

export function crossingKey(a: string, b: string): string {
  return a < b ? `${a}|${b}` : `${b}|${a}`;
}

interface EndRef {
  wallId: string;
  role: 'start' | 'end';
  s: number;
  p: Vec;
}

/**
 * Junctions are relationships derived from architecture: a wall END touching
 * another wall (its path or its end). Interior/interior crossings are not
 * junctions.
 */
export function findJunctions(walls: Wall[], curves: Map<string, HostCurve>, tol = JOIN_TOL): Junction[] {
  const ends: EndRef[] = [];
  for (const w of walls) {
    const c = curves.get(w.id)!;
    if (c.closed || c.length < 1e-6) continue;
    ends.push({ wallId: w.id, role: 'start', s: 0, p: c.pts[0] });
    ends.push({ wallId: w.id, role: 'end', s: c.length, p: c.pts[c.pts.length - 1] });
  }
  // cluster ends by proximity
  const clusters: EndRef[][] = [];
  const used = new Array(ends.length).fill(false);
  for (let i = 0; i < ends.length; i++) {
    if (used[i]) continue;
    const cl = [ends[i]];
    used[i] = true;
    for (let j = i + 1; j < ends.length; j++) {
      if (!used[j] && cl.some((e) => dist(e.p, ends[j].p) <= tol)) {
        cl.push(ends[j]);
        used[j] = true;
      }
    }
    clusters.push(cl);
  }
  const out: Junction[] = [];
  for (const cl of clusters) {
    const point = cl[0].p;
    const members: JunctionMember[] = cl.map((e) => ({ wallId: e.wallId, role: e.role, s: e.s }));
    const inCluster = new Set(cl.map((e) => e.wallId));
    for (const w of walls) {
      const c = curves.get(w.id)!;
      if (inCluster.has(w.id) && !c.closed) {
        // a wall may also pass through its own end cluster only if it is a different part — ignore
        continue;
      }
      const pr = project(c, point);
      if (pr.d > tol) continue;
      const atEnd = !c.closed && (pr.s < tol || pr.s > c.length - tol);
      if (atEnd) continue; // would have been clustered as an end
      members.push({ wallId: w.id, role: 'through', s: pr.s });
    }
    if (members.length >= 2) {
      out.push({ key: junctionKey(members), point, members });
    }
  }
  return out;
}

/** Interior crossings between different walls (not junctions). */
export function findCrossings(walls: Wall[], curves: Map<string, HostCurve>, junctions: Junction[], tol = JOIN_TOL): Crossing[] {
  const res: Crossing[] = [];
  const boxes = walls.map((w) => {
    const c = curves.get(w.id)!;
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const p of c.pts) {
      if (p.x < minX) minX = p.x;
      if (p.y < minY) minY = p.y;
      if (p.x > maxX) maxX = p.x;
      if (p.y > maxY) maxY = p.y;
    }
    return { minX, minY, maxX, maxY };
  });
  const nearJunction = (p: Vec) => junctions.some((j) => dist(j.point, p) < tol * 4);
  for (let i = 0; i < walls.length; i++) {
    for (let j = i + 1; j < walls.length; j++) {
      const A = boxes[i];
      const B = boxes[j];
      if (A.maxX < B.minX || B.maxX < A.minX || A.maxY < B.minY || B.maxY < A.minY) continue;
      const ca = curves.get(walls[i].id)!;
      const cb = curves.get(walls[j].id)!;
      for (let a = 0; a + 1 < ca.pts.length; a++) {
        const a0 = ca.pts[a];
        const a1 = ca.pts[a + 1];
        const ax0 = Math.min(a0.x, a1.x), ax1 = Math.max(a0.x, a1.x), ay0 = Math.min(a0.y, a1.y), ay1 = Math.max(a0.y, a1.y);
        if (ax1 < B.minX || ax0 > B.maxX || ay1 < B.minY || ay0 > B.maxY) continue;
        for (let b = 0; b + 1 < cb.pts.length; b++) {
          const b0 = cb.pts[b];
          const b1 = cb.pts[b + 1];
          if (Math.max(b0.x, b1.x) < ax0 || Math.min(b0.x, b1.x) > ax1 || Math.max(b0.y, b1.y) < ay0 || Math.min(b0.y, b1.y) > ay1) continue;
          const hit = segIntersect(a0, a1, b0, b1);
          if (!hit) continue;
          if (nearJunction(hit.p)) continue;
          if (res.some((r) => r.a === walls[i].id && r.b === walls[j].id && dist(r.point, hit.p) < 0.5)) continue;
          const sa = ca.s[a] + (ca.s[a + 1] - ca.s[a]) * hit.t;
          const sb = cb.s[b] + (cb.s[b + 1] - cb.s[b]) * hit.u;
          res.push({ key: crossingKey(walls[i].id, walls[j].id), a: walls[i].id, b: walls[j].id, point: hit.p, sa, sb });
        }
      }
    }
  }
  return res;
}

/** Outward unit direction of a junction member's arm (away from the junction). */
export function armDirection(c: HostCurve, m: JunctionMember): Vec {
  const f = frameAt(c, m.s);
  if (m.role === 'start') return f.t;
  if (m.role === 'end') return { x: -f.t.x, y: -f.t.y };
  return f.t; // through: caller handles both directions
}
