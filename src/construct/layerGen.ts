import type { Project } from '../model/types';
import type { LayerArch, Chain } from '../arch/layer';
import { Vec, dist, closestOnSegment, segIntersect, sub, norm, add, mul, lerp, lineIntersect } from '../geom/vec';
import { cubic } from './mapping';
import type { Bead, Cell, Terminal, LayerConstruction } from './types';
import { generateChain, GenCtx, MotifState } from './chainGen';
import { connector } from './motifs';
import { crossingKey } from '../arch/topology';

export interface LayerGenState {
  cells: Cell[];
  k: number;
  ids: { bead: number; cell: number };
  motifs: Map<string, MotifState>;
}

export interface LayerGenResult extends LayerConstruction {
  /** walls whose end caps are still closing progressively at this layer */
  progressive: string[];
  anchors: Map<string, { s: number; j: number; id: number; born: boolean }[]>;
  state: LayerGenState;
}

export function generateLayer(p: Project, arch: LayerArch, prev: LayerGenState | null, dynamicEnds: Set<string> = new Set()): LayerGenResult {
  const ids = prev ? prev.ids : { bead: 1, cell: 1 };
  const ctx: GenCtx = {
    p,
    arch,
    ids,
    prevCells: prev ? prev.cells : [],
    prevK: prev ? prev.k : arch.section.xf.scale,
    notes: [],
    prevMotifs: prev ? prev.motifs : new Map(),
    motifs: new Map(),
    movingEnds: p.assembly.scaleMode === 'preserve-physical' && p.assembly.sections.some((x) => Math.abs(x.end.scale - 1) > 1e-9),
    dynamicEnds,
  };
  let beads: Bead[] = [];
  const terminals: Terminal[] = [];
  const cells: Cell[] = [];
  const anchors = new Map<string, { s: number; j: number; id: number; born: boolean }[]>();
  for (const ch of arch.chains) {
    const o = generateChain(ctx, ch);
    beads.push(...o.beads);
    terminals.push(...o.terminals);
    cells.push(...o.cells);
    anchors.set(ch.id, o.anchors);
  }
  const unsolved: LayerConstruction['unsolved'] = [];
  const chainOfWall = new Map<string, Chain>();
  for (const ch of arch.chains) for (const q of ch.parts) chainOfWall.set(q.wallId, ch);

  const newBead = (src: Bead, pts: Vec[], extra: Partial<Bead> = {}): Bead => ({ ...src, attach: undefined, id: ids.bead++, pts, closed: false, ...extra });

  // ---- T splices: the branch's outer terminals take over the host face between them
  const byJunctionEnd = new Map<string, Terminal[]>();
  for (const t of terminals) {
    const key = `${t.junctionKey}#${t.wallId}:${t.role}`;
    if (!byJunctionEnd.has(key)) byJunctionEnd.set(key, []);
    byJunctionEnd.get(key)!.push(t);
  }
  const handled = new Set<Terminal>();
  for (const [, ts] of byJunctionEnd) {
    const wl = arch.walls.get(ts[0].wallId);
    if (!wl) continue;
    const iv = wl.intervals.find((x) => (ts[0].role === 'start' ? x.b0?.junction : x.b1?.junction));
    const bound = ts[0].role === 'start' ? iv?.b0 : iv?.b1;
    const host = bound?.junction?.host;
    if (!host) continue;
    const hostChain = chainOfWall.get(host.wallId);
    const tL = ts.find((t) => t.side === 'L');
    const tR = ts.find((t) => t.side === 'R');
    if (!hostChain || !tL || !tR) continue;
    ts.forEach((t) => handled.add(t));
    const res = spliceInto(beads, hostChain.id, tL.point, tR.point, Math.max(hostChain.width, 2) * 0.75 + 1, newBead);
    if (!res) {
      // no host face to splice into at this layer: close the branch end locally and report
      const src = beads.find((x) => x.id === tL.beadId) ?? beads[0];
      beads.push(newBead(src, [tL.point, tR.point], { role: 'cap' }));
      unsolved.push({ wallIds: [tL.wallId, host.wallId], message: 'Junction could not be spliced into the host construction; branch closed locally.', at: tL.point });
      continue;
    }
    beads = res.beads;
    const srcL = beads.find((x) => x.id === tL.beadId) ?? res.beads[0];
    beads.push(newBead(srcL, [tL.point, res.qL], { role: 'connector', wallIds: [tL.wallId, host.wallId] }));
    beads.push(newBead(srcL, [tR.point, res.qR], { role: 'connector', wallIds: [tR.wallId, host.wallId] }));
  }

  // ---- multi-end junctions (L/Y between different constructions): connect adjacent faces
  const armSide = (t: Terminal): 'L' | 'R' => {
    const ch = arch.chains.find((c) => c.id === t.chainId)!;
    const part = ch.parts.find((q) => q.wallId === t.wallId)!;
    const chainStart = (t.role === 'start') !== part.reversed;
    return chainStart ? t.side : t.side === 'L' ? 'R' : 'L';
  };
  const done = new Set<string>();
  for (const t of terminals) {
    if (handled.has(t)) continue;
    const wl = arch.walls.get(t.wallId)!;
    const iv = wl.intervals.find((x) => (t.role === 'start' ? x.s0 <= 1e-6 : x.s1 >= wl.world.length - 1e-6));
    const bound = t.role === 'start' ? iv?.b0 : iv?.b1;
    const j = bound?.junction;
    if (!j) continue;
    // wall-orientation neighbours: b0 stores arm-left as wall-left; b1 swapped them
    const side = armSide(t);
    const nb = t.role === 'start' ? (side === 'L' ? j.leftNeighbor : j.rightNeighbor) : side === 'L' ? j.rightNeighbor : j.leftNeighbor;
    // b1 neighbours are stored swapped (chain-left = arm-right); undo for arm terms
    if (!nb) continue;
    const want: 'L' | 'R' = side === 'L' ? 'R' : 'L';
    const other = terminals.find((o) => o.wallId === nb.wallId && o.role === nb.role && o.junctionKey === t.junctionKey && armSide(o) === want);
    if (!other) continue;
    const key = [t.beadId, other.beadId, t.side, other.side].join('/');
    const key2 = [other.beadId, t.beadId, other.side, t.side].join('/');
    if (done.has(key) || done.has(key2)) continue;
    done.add(key);
    const src = beads.find((x) => x.id === t.beadId) ?? beads[0];
    const bt = beads.find((x) => x.id === t.beadId);
    const bo = beads.find((x) => x.id === other.beadId);
    if (bt && bo && bt.role === 'connector' && bo.role === 'connector') {
      // both sides are strand connectors: one smooth sweep from strand end to strand end
      const A = bt.pts[0];
      const B = bo.pts[0];
      const dA = norm(sub(bt.pts[1], bt.pts[0]));
      const dB = norm(sub(bo.pts[1], bo.pts[0]));
      const X = lineIntersect(A, dA, B, dB);
      const span = dist(A, B);
      if (X && X.t > 1e-6 && X.u > 1e-6 && X.t < 2 * span + 1 && X.u < 2 * span + 1) {
        const f = Math.min(X.t, X.u) * 0.45;
        const A2 = add(X.p, mul(norm(sub(A, X.p)), f));
        const B2 = add(X.p, mul(norm(sub(B, X.p)), f));
        const fil = cubic(A2, lerp(A2, X.p, 0.55), lerp(B2, X.p, 0.55), B2, 16);
        beads = beads.filter((x) => x !== bt && x !== bo);
        beads.push(newBead(src, [A, ...fil, B], { role: 'connector', wallIds: [t.wallId, other.wallId] }));
        continue;
      }
    }
    if (dist(t.point, other.point) > 1e-6) {
      beads.push(newBead(src, connector(t.point, t.dir, other.point, norm(sub({ x: 0, y: 0 }, other.dir)), 12), { role: 'connector', wallIds: [t.wallId, other.wallId] }));
    }
  }

  // ---- attachments (web onto skins)
  beads = applyAttachments(beads, newBead);

  // ---- explicitly connected crossings: shared nodes at bead intersections
  const connectedPairs: [string, string][] = [];
  for (const cr of arch.crossings) {
    if (!p.connectedCrossings.includes(crossingKey(cr.a, cr.b))) continue;
    const ca = chainOfWall.get(cr.a);
    const cb = chainOfWall.get(cr.b);
    if (!ca || !cb || ca === cb) continue;
    connectedPairs.push([ca.id, cb.id]);
    beads = connectCrossing(beads, ca.id, cb.id, cr.point, (ca.width + cb.width) * 0.75 + 2, newBead);
  }

  return {
    index: arch.index,
    z: arch.z,
    beads,
    connectedPairs,
    cells,
    notes: ctx.notes.filter((n) => n !== 'short-piece' && !n.startsWith('progressive:')),
    progressive: ctx.notes.filter((n) => n.startsWith('progressive:')).map((n) => n.slice(12)),
    unsolved,
    anchors,
    state: { cells, k: arch.section.xf.scale, ids, motifs: ctx.motifs },
  };
}

// ---------------------------------------------------------------------------
// bead surgery

interface Loc {
  seg: number;
  t: number;
  q: Vec;
  d: number;
}

function locate(b: Bead, p: Vec): Loc {
  let best: Loc = { seg: 0, t: 0, q: b.pts[0], d: Infinity };
  for (let i = 0; i + 1 < b.pts.length; i++) {
    const r = closestOnSegment(p, b.pts[i], b.pts[i + 1]);
    const d = Math.sqrt(r.d2);
    if (d < best.d) best = { seg: i, t: r.t, q: r.q, d };
  }
  return best;
}

const posOf = (l: Loc) => l.seg + l.t;

/** Split a bead at the given locations; returns pieces in order (closed beads rotate to the first cut). */
function splitAt(b: Bead, locs: Loc[], mk: (src: Bead, pts: Vec[]) => Bead): Bead[] {
  const sorted = [...locs].sort((x, y) => posOf(x) - posOf(y));
  const cutPts: { pos: number; q: Vec }[] = [];
  for (const l of sorted) {
    if (cutPts.length && Math.abs(cutPts[cutPts.length - 1].pos - posOf(l)) < 1e-9) continue;
    cutPts.push({ pos: posOf(l), q: l.q });
  }
  if (cutPts.length === 0) return [b];
  // original vertices strictly between positions a < c (vertex i sits at position i)
  const ptsBetween = (a: number, c: number): Vec[] => {
    const res: Vec[] = [];
    for (let i = Math.floor(a) + 1; i < c - 1e-12 && i < b.pts.length; i++) if (i > a + 1e-12) res.push(b.pts[i]);
    return res;
  };
  const pieces: Vec[][] = [];
  if (b.closed) {
    const n = b.pts.length - 1; // last == first
    for (let k = 0; k < cutPts.length; k++) {
      const a = cutPts[k];
      const c = cutPts[(k + 1) % cutPts.length];
      const mid = k + 1 < cutPts.length ? ptsBetween(a.pos, c.pos) : [...ptsBetween(a.pos, n), b.pts[0], ...ptsBetween(0, c.pos)];
      pieces.push([a.q, ...mid, c.q]);
    }
  } else {
    let prevPos = 0;
    let prevQ = b.pts[0];
    for (const c of cutPts) {
      pieces.push([prevQ, ...ptsBetween(prevPos, c.pos), c.q]);
      prevPos = c.pos;
      prevQ = c.q;
    }
    pieces.push([prevQ, ...ptsBetween(prevPos, b.pts.length - 1), b.pts[b.pts.length - 1]]);
  }
  return pieces.filter((pts) => pts.length >= 2 && !(pts.length === 2 && dist(pts[0], pts[1]) < 1e-9)).map((pts) => mk(b, pts));
}

function pathLen(pts: Vec[]): number {
  let L = 0;
  for (let i = 1; i < pts.length; i++) L += dist(pts[i - 1], pts[i]);
  return L;
}

function spliceInto(
  beads: Bead[],
  hostChainId: string,
  EL: Vec,
  ER: Vec,
  radius: number,
  mk: (src: Bead, pts: Vec[], extra?: Partial<Bead>) => Bead,
): { beads: Bead[]; qL: Vec; qR: Vec } | null {
  const mid = { x: (EL.x + ER.x) / 2, y: (EL.y + ER.y) / 2 };
  let best: { b: Bead; lL: Loc; lR: Loc; score: number } | null = null;
  for (const b of beads) {
    if (b.chainId !== hostChainId || b.role === 'web') continue;
    const lL = locate(b, EL);
    const lR = locate(b, ER);
    if (lL.d > radius || lR.d > radius) continue;
    const span = dist(lL.q, lR.q);
    if (span < 1e-3) continue;
    // prefer the face nearest the junction (both ends close)
    const lm = locate(b, mid);
    const score = lL.d + lR.d + lm.d;
    if (!best || score < best.score) best = { b, lL, lR, score };
  }
  if (!best) return null;
  const { b, lL, lR } = best;
  const pieces = splitAt(b, [lL, lR], (src, pts) => mk(src, pts));
  // remove the piece connecting qL..qR that runs along the junction (the shorter one)
  const isBetween = (pts: Vec[]) =>
    (dist(pts[0], lL.q) < 1e-6 && dist(pts[pts.length - 1], lR.q) < 1e-6) || (dist(pts[0], lR.q) < 1e-6 && dist(pts[pts.length - 1], lL.q) < 1e-6);
  const cands = pieces.filter((x) => isBetween(x.pts));
  if (cands.length === 0) return null;
  const victim = cands.reduce((a, c) => (pathLen(c.pts) < pathLen(a.pts) ? c : a));
  if (pathLen(victim.pts) > dist(lL.q, lR.q) * 3 + 4) return null;
  const rest = beads.filter((x) => x !== b);
  rest.push(...pieces.filter((x) => x !== victim));
  return { beads: rest, qL: lL.q, qR: lR.q };
}

function applyAttachments(beads: Bead[], mk: (src: Bead, pts: Vec[]) => Bead): Bead[] {
  const req = new Map<Bead, Loc[]>();
  for (const b of beads) {
    if (!b.attach) continue;
    for (const a of b.attach) {
      const p = a.end === 0 ? b.pts[0] : b.pts[b.pts.length - 1];
      let best: { t: Bead; l: Loc } | null = null;
      for (const t of beads) {
        if (t === b || t.chainId !== a.chainId || (a.role && t.role !== a.role)) continue;
        const l = locate(t, p);
        if (!best || l.d < best.l.d) best = { t, l };
      }
      if (best && best.l.d < 0.25) {
        // snap the attaching end exactly onto the target
        if (a.end === 0) b.pts[0] = best.l.q;
        else b.pts[b.pts.length - 1] = best.l.q;
        if (!req.has(best.t)) req.set(best.t, []);
        req.get(best.t)!.push(best.l);
      }
    }
  }
  if (req.size === 0) return beads;
  const out: Bead[] = [];
  for (const b of beads) {
    const ls = req.get(b);
    if (!ls) out.push(b);
    else out.push(...splitAt(b, ls, mk));
  }
  return out;
}

function connectCrossing(beads: Bead[], ca: string, cb: string, at: Vec, radius: number, mk: (src: Bead, pts: Vec[]) => Bead): Bead[] {
  const A = beads.filter((b) => b.chainId === ca);
  const B = beads.filter((b) => b.chainId === cb);
  const req = new Map<Bead, Loc[]>();
  const add = (b: Bead, l: Loc) => {
    if (!req.has(b)) req.set(b, []);
    req.get(b)!.push(l);
  };
  for (const a of A) {
    for (let i = 0; i + 1 < a.pts.length; i++) {
      if (dist(a.pts[i], at) > radius && dist(a.pts[i + 1], at) > radius) continue;
      for (const b of B) {
        for (let j = 0; j + 1 < b.pts.length; j++) {
          if (dist(b.pts[j], at) > radius && dist(b.pts[j + 1], at) > radius) continue;
          const hit = segIntersect(a.pts[i], a.pts[i + 1], b.pts[j], b.pts[j + 1]);
          if (!hit) continue;
          add(a, { seg: i, t: hit.t, q: hit.p, d: 0 });
          add(b, { seg: j, t: hit.u, q: hit.p, d: 0 });
        }
      }
    }
  }
  if (req.size === 0) return beads;
  const out: Bead[] = [];
  for (const b of beads) {
    const ls = req.get(b);
    if (!ls) out.push(b);
    else out.push(...splitAt(b, ls, mk));
  }
  return out;
}
