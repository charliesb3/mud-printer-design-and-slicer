import type { Shape, PathNode, Project, Wall } from '../model/types';
import { Vec, add, sub, rotAbout, dist, len, mul, norm, rot } from '../geom/vec';
import { rectCorners } from '../geom/curve';
import { globalCurves } from '../arch/layer';
import { wallsInState, trimsInState } from '../arch/states';
import { stateTopology } from '../arch/layer';

export function moveShape(s: Shape, dx: number, dy: number): Shape {
  switch (s.type) {
    case 'path':
      return { ...s, nodes: s.nodes.map((n) => ({ ...n, x: n.x + dx, y: n.y + dy })) };
    default:
      return { ...s, cx: s.cx + dx, cy: s.cy + dy } as Shape;
  }
}

export function rotateShape(s: Shape, c: Vec, deg: number): Shape {
  const a = (deg * Math.PI) / 180;
  switch (s.type) {
    case 'path':
      return {
        ...s,
        nodes: s.nodes.map((n) => {
          const p = rotAbout({ x: n.x, y: n.y }, c, a);
          return { ...n, x: p.x, y: p.y, hin: n.hin ? rot(n.hin, a) : n.hin, hout: n.hout ? rot(n.hout, a) : n.hout };
        }),
      };
    case 'circle': {
      const p = rotAbout({ x: s.cx, y: s.cy }, c, a);
      return { ...s, cx: p.x, cy: p.y };
    }
    case 'rect':
    case 'ellipse': {
      const p = rotAbout({ x: s.cx, y: s.cy }, c, a);
      return { ...s, cx: p.x, cy: p.y, rot: s.rot + deg };
    }
  }
}

export function shapeCenter(s: Shape): Vec {
  if (s.type === 'path') {
    const xs = s.nodes.map((n) => n.x);
    const ys = s.nodes.map((n) => n.y);
    return { x: (Math.min(...xs) + Math.max(...xs)) / 2, y: (Math.min(...ys) + Math.max(...ys)) / 2 };
  }
  return { x: s.cx, y: s.cy };
}

export interface Handle {
  id: string;
  p: Vec;
  kind: 'node' | 'hin' | 'hout' | 'center' | 'size' | 'radius' | 'rx' | 'ry';
  anchor?: Vec;
}

export function shapeHandles(s: Shape): Handle[] {
  switch (s.type) {
    case 'path': {
      const hs: Handle[] = [];
      s.nodes.forEach((n, i) => {
        const p = { x: n.x, y: n.y };
        hs.push({ id: `n${i}`, p, kind: 'node' });
        if (n.hin && (n.hin.x || n.hin.y)) hs.push({ id: `i${i}`, p: add(p, n.hin), kind: 'hin', anchor: p });
        if (n.hout && (n.hout.x || n.hout.y)) hs.push({ id: `o${i}`, p: add(p, n.hout), kind: 'hout', anchor: p });
      });
      return hs;
    }
    case 'rect': {
      const c = rectCorners(s);
      return [{ id: 'c', p: { x: s.cx, y: s.cy }, kind: 'center' }, ...c.map((p, i) => ({ id: `k${i}`, p, kind: 'size' as const }))];
    }
    case 'circle':
      return [
        { id: 'c', p: { x: s.cx, y: s.cy }, kind: 'center' },
        { id: 'r', p: { x: s.cx + s.r, y: s.cy }, kind: 'radius' },
      ];
    case 'ellipse': {
      const a = (s.rot * Math.PI) / 180;
      return [
        { id: 'c', p: { x: s.cx, y: s.cy }, kind: 'center' },
        { id: 'rx', p: add({ x: s.cx, y: s.cy }, rot({ x: s.rx, y: 0 }, a)), kind: 'rx' },
        { id: 'ry', p: add({ x: s.cx, y: s.cy }, rot({ x: 0, y: s.ry }, a)), kind: 'ry' },
      ];
    }
  }
}

export function setHandle(s: Shape, id: string, p: Vec): Shape {
  switch (s.type) {
    case 'path': {
      const i = Number(id.slice(1));
      const nodes = s.nodes.map((n) => ({ ...n }));
      const n = nodes[i];
      if (id[0] === 'n') {
        n.x = p.x;
        n.y = p.y;
      } else {
        const h = sub(p, { x: n.x, y: n.y });
        if (id[0] === 'i') {
          n.hin = h;
          if (n.smooth && n.hout) n.hout = mul(norm(h), -len(n.hout));
        } else {
          n.hout = h;
          if (n.smooth && n.hin) n.hin = mul(norm(h), -len(n.hin));
        }
      }
      return { ...s, nodes };
    }
    case 'rect': {
      if (id === 'c') return { ...s, cx: p.x, cy: p.y };
      // size handle: keep the opposite corner fixed (in the rect frame)
      const k = Number(id.slice(1));
      const corners = rectCorners(s);
      const opp = corners[(k + 2) % 4];
      const a = (s.rot * Math.PI) / 180;
      const d = rot(sub(p, opp), -a);
      const c = add(opp, rot(mul(d, 0.5), a));
      return { ...s, cx: c.x, cy: c.y, w: Math.max(0.5, Math.abs(d.x)), h: Math.max(0.5, Math.abs(d.y)) };
    }
    case 'circle':
      if (id === 'c') return { ...s, cx: p.x, cy: p.y };
      return { ...s, r: Math.max(0.5, dist(p, { x: s.cx, y: s.cy })) };
    case 'ellipse':
      if (id === 'c') return { ...s, cx: p.x, cy: p.y };
      if (id === 'rx') {
        const d = sub(p, { x: s.cx, y: s.cy });
        return { ...s, rx: Math.max(0.5, len(d)), rot: (Math.atan2(d.y, d.x) * 180) / Math.PI };
      }
      return { ...s, ry: Math.max(0.5, dist(p, { x: s.cx, y: s.cy })) };
  }
}

/** Walls connected to the seeds through junctions in the given state. */
export function connectedNetwork(p: Project, stateId: string, seeds: string[]): string[] {
  const topo = stateTopology(p, stateId);
  const adj = new Map<string, Set<string>>();
  for (const j of topo.junctions) {
    for (const a of j.members)
      for (const b of j.members) {
        if (a.wallId === b.wallId) continue;
        if (!adj.has(a.wallId)) adj.set(a.wallId, new Set());
        adj.get(a.wallId)!.add(b.wallId);
      }
  }
  for (const key of p.connectedCrossings) {
    const [a, b] = key.split('|');
    if (!adj.has(a)) adj.set(a, new Set());
    if (!adj.has(b)) adj.set(b, new Set());
    adj.get(a)!.add(b);
    adj.get(b)!.add(a);
  }
  const seen = new Set(seeds);
  const q = [...seeds];
  while (q.length) {
    const w = q.pop()!;
    for (const n of adj.get(w) ?? []) if (!seen.has(n)) {
      seen.add(n);
      q.push(n);
    }
  }
  return [...seen];
}

// ---------------------------------------------------------------------------
// Snapping: only geometry that is present (and not trimmed) in the active state

export interface SnapResult {
  p: Vec;
  kind: 'none' | 'grid' | 'endpoint' | 'path' | 'junction' | 'ortho';
  wallId?: string;
}

export interface SnapOptions {
  grid: boolean;
  endpoints: boolean;
  paths: boolean;
  junctions: boolean;
  ortho: boolean;
  gridStep: number;
  /** world units per pixel */
  scale: number;
  anchor?: Vec | null;
  exclude?: string[];
}

export function snapPoint(p: Project, stateId: string, q: Vec, o: SnapOptions): SnapResult {
  const R = 10 * o.scale;
  const walls = wallsInState(p, stateId).filter((w) => !o.exclude?.includes(w.id));
  const trims = trimsInState(p, stateId);
  let best: SnapResult | null = null;
  let bd = R;
  if (o.junctions) {
    for (const j of stateTopology(p, stateId).junctions) {
      if (j.members.some((m) => o.exclude?.includes(m.wallId))) continue;
      const d = dist(j.point, q);
      if (d < bd) {
        bd = d;
        best = { p: j.point, kind: 'junction' };
      }
    }
  }
  if (o.endpoints) {
    for (const w of walls) {
      for (const e of endpointsOf(w)) {
        if (isTrimmed(w, trims, e.s)) continue;
        const d = dist(e.p, q);
        if (d < bd) {
          bd = d;
          best = { p: e.p, kind: 'endpoint', wallId: w.id };
        }
      }
    }
  }
  let anchorDir: SnapResult | null = null;
  if (o.ortho && o.anchor) {
    const d = sub(q, o.anchor);
    const L = len(d);
    if (L > 1e-6) {
      const ang = Math.atan2(d.y, d.x);
      const step = Math.PI / 4;
      const snapped = Math.round(ang / step) * step;
      if (Math.abs(snapped - ang) < (7 * Math.PI) / 180) {
        let l2 = L;
        if (o.grid) l2 = Math.max(o.gridStep, Math.round(L / o.gridStep) * o.gridStep);
        anchorDir = { p: add(o.anchor, { x: Math.cos(snapped) * l2, y: Math.sin(snapped) * l2 }), kind: 'ortho' };
      }
    }
  }
  if (!best && o.paths) {
    const Rp = 8 * o.scale;
    let bp = Rp;
    for (const w of walls) {
      const c = globalCurves.get(w);
      for (let i = 0; i + 1 < c.pts.length; i++) {
        const a = c.pts[i];
        const b = c.pts[i + 1];
        const dx = b.x - a.x;
        const dy = b.y - a.y;
        const l2 = dx * dx + dy * dy;
        let t = l2 > 0 ? ((q.x - a.x) * dx + (q.y - a.y) * dy) / l2 : 0;
        t = Math.max(0, Math.min(1, t));
        const pt = { x: a.x + dx * t, y: a.y + dy * t };
        const d = dist(pt, q);
        if (d < bp) {
          const s = c.s[i] + (c.s[i + 1] - c.s[i]) * t;
          if (isTrimmed(w, trims, s)) continue;
          bp = d;
          best = { p: pt, kind: 'path', wallId: w.id };
        }
      }
    }
  }
  if (best) return best;
  if (anchorDir) return anchorDir;
  if (o.grid) {
    const g = o.gridStep;
    return { p: { x: Math.round(q.x / g) * g, y: Math.round(q.y / g) * g }, kind: 'grid' };
  }
  return { p: q, kind: 'none' };
}

function isTrimmed(w: Wall, trims: { wallId: string; s0: number; s1: number }[], s: number): boolean {
  return trims.some((t) => t.wallId === w.id && s >= Math.min(t.s0, t.s1) - 1e-6 && s <= Math.max(t.s0, t.s1) + 1e-6);
}

function endpointsOf(w: Wall): { p: Vec; s: number }[] {
  const c = globalCurves.get(w);
  if (w.shape.type === 'path') {
    if (w.shape.closed) return w.shape.nodes.map((n) => ({ p: { x: n.x, y: n.y }, s: nearestS(c, { x: n.x, y: n.y }) }));
    return [
      { p: c.pts[0], s: 0 },
      { p: c.pts[c.pts.length - 1], s: c.length },
      ...w.shape.nodes.slice(1, -1).map((n) => ({ p: { x: n.x, y: n.y }, s: nearestS(c, { x: n.x, y: n.y }) })),
    ];
  }
  if (w.shape.type === 'rect') return rectCorners(w.shape).map((p) => ({ p, s: nearestS(c, p) }));
  return [];
}

function nearestS(c: { pts: Vec[]; s: number[] }, p: Vec): number {
  let best = Infinity;
  let bs = 0;
  c.pts.forEach((q, i) => {
    const d = dist(q, p);
    if (d < best) {
      best = d;
      bs = c.s[i];
    }
  });
  return bs;
}

export function pathNodes(pts: Vec[]): PathNode[] {
  return pts.map((p) => ({ x: p.x, y: p.y }));
}
