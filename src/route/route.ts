import type { Bead } from '../construct/types';
import { Vec, dist, sub, norm, dot } from '../geom/vec';

/**
 * Routing traverses the generated construction as it is. Graph nodes exist only
 * at explicit connections (shared bead endpoints); geometric crossings are not
 * nodes, so crossing never switches the route. Each component is covered by
 * the minimum number of trails (max(1, odd/2)) without retracing; trails are
 * joined by travel moves.
 */

export interface Trail {
  pts: Vec[];
  closed: boolean;
  wallIds: string[];
  systemIds: string[];
  beadIds: number[];
}

export interface Run {
  kind: 'print' | 'travel';
  pts: Vec[];
  wallIds: string[];
  systemIds: string[];
}

interface EdgeEnd {
  edge: number;
  end: 0 | 1;
  dir: Vec; // leaving the node along the edge
}

const SNAP = 1e-3;

function endDir(pts: Vec[], end: 0 | 1): Vec {
  const n = pts.length;
  const p0 = end === 0 ? pts[0] : pts[n - 1];
  for (let k = 1; k < n; k++) {
    const q = end === 0 ? pts[k] : pts[n - 1 - k];
    if (dist(p0, q) > 0.05 || k === n - 1) return norm(sub(q, p0));
  }
  return { x: 1, y: 0 };
}

/** Turn cost of continuing from an edge arriving at a node (it leaves along `a`) into one leaving along `b`. */
const turnCost = (a: Vec, b: Vec) => 1 + dot(a, b); // 0 = straight through, 2 = reversal

export function buildTrails(beads: Bead[]): Trail[] {
  const trails: Trail[] = [];
  const open = beads.filter((b) => !b.closed && b.pts.length >= 2);
  for (const b of beads) {
    if (b.closed && b.pts.length >= 3) trails.push({ pts: b.pts, closed: true, wallIds: b.wallIds, systemIds: [b.systemId], beadIds: [b.id] });
  }
  if (open.length === 0) return trails;

  // ---- nodes (snap endpoints)
  const grid = new Map<string, number[]>();
  const nodePos: Vec[] = [];
  const keyOf = (x: number, y: number) => `${Math.floor(x / 0.01)},${Math.floor(y / 0.01)}`;
  const nodeAt = (p: Vec): number => {
    const gx = Math.floor(p.x / 0.01);
    const gy = Math.floor(p.y / 0.01);
    for (let dx = -1; dx <= 1; dx++)
      for (let dy = -1; dy <= 1; dy++) {
        const ids = grid.get(`${gx + dx},${gy + dy}`);
        if (!ids) continue;
        for (const id of ids) if (dist(nodePos[id], p) <= SNAP) return id;
      }
    const id = nodePos.length;
    nodePos.push(p);
    const k = keyOf(p.x, p.y);
    if (!grid.has(k)) grid.set(k, []);
    grid.get(k)!.push(id);
    return id;
  };
  const edges = open.map((b) => ({ b, a: nodeAt(b.pts[0]), z: nodeAt(b.pts[b.pts.length - 1]) }));
  const incident: EdgeEnd[][] = nodePos.map(() => []);
  edges.forEach((e, i) => {
    incident[e.a].push({ edge: i, end: 0, dir: endDir(e.b.pts, 0) });
    incident[e.z].push({ edge: i, end: 1, dir: endDir(e.b.pts, 1) });
  });

  // ---- pairing at each node: straightest continuation first
  // pair[edge*2+end] = partner (edge*2+end) or -1 (trail endpoint)
  const pair = new Int32Array(edges.length * 2).fill(-1);
  const code = (x: EdgeEnd) => x.edge * 2 + x.end;
  const nodeOfEnd = (c: number) => (c % 2 === 0 ? edges[c >> 1].a : edges[c >> 1].z);
  incident.forEach((ends) => {
    const avail = [...ends];
    const cands: { i: number; j: number; c: number }[] = [];
    for (let i = 0; i < avail.length; i++)
      for (let j = i + 1; j < avail.length; j++) cands.push({ i, j, c: turnCost(avail[i].dir, avail[j].dir) });
    cands.sort((x, y) => x.c - y.c);
    const used = new Set<number>();
    for (const c of cands) {
      if (used.has(c.i) || used.has(c.j)) continue;
      // keep one end unpaired at odd nodes: stop when only one remains
      used.add(c.i);
      used.add(c.j);
      pair[code(avail[c.i])] = code(avail[c.j]);
      pair[code(avail[c.j])] = code(avail[c.i]);
    }
  });
  const dirOf = (c: number) => endDir(edges[c >> 1].b.pts, (c % 2) as 0 | 1);

  // ---- walk trails; merge cycles into others at shared nodes
  const walk = () => {
    const seen = new Uint8Array(edges.length);
    const res: { codes: number[]; closed: boolean }[] = [];
    const follow = (startCode: number, closedHint: boolean) => {
      // startCode: the end we enter the edge from
      const codes: number[] = [];
      let c = startCode;
      for (;;) {
        const e = c >> 1;
        if (seen[e]) break;
        seen[e] = 1;
        codes.push(c);
        const exit = c ^ 1; // the other end of the edge
        const nxt = pair[exit];
        if (nxt < 0) break;
        c = nxt;
      }
      res.push({ codes, closed: closedHint });
    };
    // open trails start at unpaired ends
    for (let c = 0; c < pair.length; c++) {
      if (pair[c] < 0 && !seen[c >> 1]) follow(c, false);
    }
    for (let e = 0; e < edges.length; e++) if (!seen[e]) follow(e * 2, true);
    return res;
  };

  for (let iter = 0; iter < edges.length + 5; iter++) {
    const ts = walk();
    const trailOf = new Int32Array(edges.length).fill(-1);
    ts.forEach((t, i) => t.codes.forEach((c) => (trailOf[c >> 1] = i)));
    // candidate merges: at a node, two paired transitions belonging to different trails where one is a cycle
    let best: { a: number; b: number; c: number; d: number; cost: number } | null = null;
    for (let node = 0; node < incident.length; node++) {
      const ends = incident[node];
      if (ends.length < 4 && !(ends.length >= 3)) continue;
      const trans: [number, number][] = [];
      const seenCode = new Set<number>();
      for (const x of ends) {
        const cx = code(x);
        if (seenCode.has(cx)) continue;
        const px = pair[cx];
        if (px >= 0 && nodeOfEnd(px) === node) {
          trans.push([cx, px]);
          seenCode.add(cx);
          seenCode.add(px);
        }
      }
      const unpaired = ends.map(code).filter((c) => pair[c] < 0);
      for (let i = 0; i < trans.length; i++) {
        const [a, b] = trans[i];
        const ta = trailOf[a >> 1];
        // cycle ↔ cycle / cycle ↔ open (through a transition)
        for (let j = i + 1; j < trans.length; j++) {
          const [c, d] = trans[j];
          const tc = trailOf[c >> 1];
          if (ta === tc) continue;
          if (!ts[ta].closed && !ts[tc].closed) continue;
          const old = turnCost(dirOf(a), dirOf(b)) + turnCost(dirOf(c), dirOf(d));
          for (const [x, y, z, w] of [
            [a, d, c, b],
            [a, c, b, d],
          ]) {
            const cost = turnCost(dirOf(x), dirOf(y)) + turnCost(dirOf(z), dirOf(w)) - old;
            if (!best || cost < best.cost) best = { a: x, b: y, c: z, d: w, cost };
          }
        }
        // open trail ending here (unpaired end) + a cycle passing through
        for (const u of unpaired) {
          const tu = trailOf[u >> 1];
          if (tu === ta || !ts[ta].closed) continue;
          const old = turnCost(dirOf(a), dirOf(b));
          const cost = turnCost(dirOf(u), dirOf(a)) - old;
          if (!best || cost < best.cost) best = { a: u, b: a, c: b, d: -1, cost };
        }
      }
    }
    if (!best) break;
    // apply re-pairing
    const { a, b, c, d } = best;
    if (d === -1) {
      // u=a pairs with b; c becomes unpaired
      pair[a] = b;
      pair[b] = a;
      pair[c] = -1;
    } else {
      pair[a] = b;
      pair[b] = a;
      pair[c] = d;
      pair[d] = c;
    }
  }

  for (const t of walk()) {
    const pts: Vec[] = [];
    const wallIds = new Set<string>();
    const systemIds = new Set<string>();
    const beadIds: number[] = [];
    for (const c of t.codes) {
      const e = edges[c >> 1];
      const seg = c % 2 === 0 ? e.b.pts : [...e.b.pts].reverse();
      if (pts.length && dist(pts[pts.length - 1], seg[0]) <= SNAP * 2) pts.push(...seg.slice(1));
      else pts.push(...seg);
      e.b.wallIds.forEach((w) => wallIds.add(w));
      systemIds.add(e.b.systemId);
      beadIds.push(e.b.id);
    }
    const closed = t.closed && pts.length > 2 && dist(pts[0], pts[pts.length - 1]) <= SNAP * 2;
    if (closed) pts[pts.length - 1] = { ...pts[0] };
    trails.push({ pts, closed, wallIds: [...wallIds], systemIds: [...systemIds], beadIds });
  }
  return trails;
}

function signedArea(pts: Vec[]): number {
  let a = 0;
  for (let i = 0; i + 1 < pts.length; i++) a += pts[i].x * pts[i + 1].y - pts[i + 1].x * pts[i].y;
  return a / 2;
}

/** Rotate a closed ring to start at vertex k (first == last kept). */
function rotateRing(pts: Vec[], k: number): Vec[] {
  const ring = pts.slice(0, -1);
  const r = [...ring.slice(k), ...ring.slice(0, k)];
  r.push({ ...r[0] });
  return r;
}

export interface OrderOptions {
  start: Vec;
  direction: 'auto' | 'ccw' | 'cw';
}

/** Order trails nearest-neighbour from `start`, inserting travel moves. Returns runs and the end point. */
export function orderTrails(trails: Trail[], opt: OrderOptions): { runs: Run[]; end: Vec; firstPrint: Vec | null } {
  const runs: Run[] = [];
  let pos = opt.start;
  const left = trails.map((t) => t);
  let firstPrint: Vec | null = null;
  while (left.length) {
    let bi = 0;
    let best = Infinity;
    let bestK = 0;
    let rev = false;
    left.forEach((t, i) => {
      if (t.closed) {
        for (let k = 0; k < t.pts.length - 1; k++) {
          const d = dist(pos, t.pts[k]);
          if (d < best) {
            best = d;
            bi = i;
            bestK = k;
          }
        }
      } else {
        const d0 = dist(pos, t.pts[0]);
        const d1 = dist(pos, t.pts[t.pts.length - 1]);
        if (d0 < best) {
          best = d0;
          bi = i;
          rev = false;
        }
        if (d1 < best) {
          best = d1;
          bi = i;
          rev = true;
        }
      }
    });
    const t = left.splice(bi, 1)[0];
    let pts: Vec[];
    if (t.closed) {
      pts = rotateRing(t.pts, bestK);
      if (opt.direction !== 'auto') {
        const ccw = signedArea(pts) > 0;
        if ((opt.direction === 'ccw') !== ccw) pts = pts.slice().reverse();
      }
    } else pts = rev ? t.pts.slice().reverse() : t.pts;
    if (dist(pos, pts[0]) > 1e-6 || runs.length === 0) {
      runs.push({ kind: 'travel', pts: [pos, pts[0]], wallIds: [], systemIds: [] });
    }
    if (!firstPrint) firstPrint = pts[0];
    runs.push({ kind: 'print', pts, wallIds: t.wallIds, systemIds: t.systemIds });
    pos = pts[pts.length - 1];
  }
  return { runs, end: pos, firstPrint };
}

/** Ramer–Douglas–Peucker keeping endpoints; tolerance in inches. */
export function simplify(pts: Vec[], eps: number): Vec[] {
  if (pts.length <= 2) return pts;
  const keep = new Uint8Array(pts.length);
  keep[0] = keep[pts.length - 1] = 1;
  const stack: [number, number][] = [[0, pts.length - 1]];
  while (stack.length) {
    const [i, j] = stack.pop()!;
    if (j <= i + 1) continue;
    const a = pts[i];
    const b = pts[j];
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const l2 = dx * dx + dy * dy;
    let bd = -1;
    let bk = -1;
    for (let k = i + 1; k < j; k++) {
      const px = pts[k].x - a.x;
      const py = pts[k].y - a.y;
      let d: number;
      if (l2 === 0) d = px * px + py * py;
      else {
        let t = (px * dx + py * dy) / l2;
        t = t < 0 ? 0 : t > 1 ? 1 : t;
        d = (px - t * dx) ** 2 + (py - t * dy) ** 2;
      }
      if (d > bd) {
        bd = d;
        bk = k;
      }
    }
    if (bd > eps * eps) {
      keep[bk] = 1;
      stack.push([i, bk], [bk, j]);
    }
  }
  return pts.filter((_, i) => keep[i]);
}
