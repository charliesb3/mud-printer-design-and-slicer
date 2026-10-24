import type { Project, WallSystem, EndStyle } from '../model/types';
import type { LayerArch, Chain, Interval, Bound } from '../arch/layer';
import { chainToWall, wallToChain } from '../arch/layer';
import { frameAt, project as projectCurve, pointAt, cornersBetween } from '../geom/curve';
import { offsetPath, offsetLoop, MINOR_CORNER } from '../geom/offset';
import { Vec, add, sub, mul, dot, norm, cross, lineIntersect, lerp, dist } from '../geom/vec';
import type { Bead, Terminal, Cell, BeadRole } from './types';
import { systemSpec, SystemSpec } from './systems';
import { mapST, tangentAt, cubic } from './mapping';
import { updateLattice, Anchor, Run, naturalLoop, naturalSpans } from './lattice';
import { capPairUV, earUV, connector, Term } from './motifs';
import { defaultSystem } from '../model/defaults';

export interface MotifState {
  sRef: number;
  age: number;
  rho: number;
  /** progressive-closure stub length (Infinity once closed / on the ground) */
  stub: number;
  /** square-jamb bar coverage (lateral t intervals) */
  cov?: [number, number][];
  /** free end with decorative cap (exists since the ground); otherwise square */
  deco?: boolean;
}

export interface GenCtx {
  p: Project;
  arch: LayerArch;
  ids: { bead: number; cell: number };
  prevCells: Cell[];
  prevK: number;
  notes: string[];
  prevMotifs: Map<string, MotifState>;
  motifs: Map<string, MotifState>;
  /** free ends move relative to the construction through Z (Preserve Physical with changing scale) */
  movingEnds: boolean;
  /** wall ends (`wallId|a` / `wallId|b`) that are cut, trimmed, opened into or absent at some layer */
  dynamicEnds: Set<string>;
}

export interface ChainOutput {
  beads: Bead[];
  terminals: Terminal[];
  cells: Cell[];
  anchors: { s: number; j: number; id: number; born: boolean }[];
}

export function systemFor(p: Project, ch: Chain): WallSystem {
  const sys = p.systems.find((s) => s.id === ch.systemId) ?? defaultSystem('hollow');
  if (ch.kind === 'thin' && sys.type !== 'thin') return { ...sys, type: 'thin' };
  return sys;
}

interface BoundGeom {
  b: Bound;
  s: number;
  /** innermost s of the end edge (territory side) */
  inner: number;
  out: Vec; // outward chain direction
  start: boolean;
}

export function generateChain(ctx: GenCtx, ch: Chain): ChainOutput {
  const { p } = ctx;
  const mat = p.material;
  const b = mat.beadWidth;
  const sys = systemFor(p, ch);
  const spec = systemSpec(sys, ch.width, !ch.closed || ch.intervals.some((iv) => !iv.loop), mat, ch.k, p.assembly.scaleMode);
  for (const n of spec.notes) if (!ctx.notes.includes(n)) ctx.notes.push(n);
  const C = ch.curve;
  const out: ChainOutput = { beads: [], terminals: [], cells: [], anchors: [] };
  const squareCache = new Map<string, boolean>();
  let natCache: { loop: boolean; list: { s: number; j: number }[] } | null = null;
  const wallIds = ch.parts.map((q) => q.wallId);

  const addBead = (pts: Vec[], role: BeadRole, closed = false, attach?: Bead['attach']): Bead | null => {
    const clean: Vec[] = [];
    for (const q of pts) {
      if (!Number.isFinite(q.x) || !Number.isFinite(q.y)) continue;
      const l = clean[clean.length - 1];
      if (!l || dist(l, q) > 1e-7) clean.push(q);
    }
    if (clean.length < 2) return null;
    // defensive: construction never leaves the neighbourhood of its own chain
    if (clean.some((q) => Math.abs(q.x) > 1e5 || Math.abs(q.y) > 1e5)) {
      if (!ctx.notes.includes('Discarded a degenerate motif bead (internal guard).')) ctx.notes.push('Discarded a degenerate motif bead (internal guard).');
      return null;
    }
    const bead: Bead = { id: ctx.ids.bead++, pts: clean, closed, wallIds, systemId: sys.id, chainId: ch.id, role, attach };
    out.beads.push(bead);
    return bead;
  };

  const boundGeom = (iv: Interval, which: 0 | 1): BoundGeom => {
    const bd = (which === 0 ? iv.b0 : iv.b1)!;
    const s = which === 0 ? iv.s0 : iv.s1;
    const P = mapST(C, s, 0);
    const T = tangentAt(C, s);
    const sOf = (q: Vec) => s + dot(sub(q, P), T);
    const sR = sOf(bd.pR);
    const sL = sOf(bd.pL);
    return {
      b: bd,
      s,
      inner: which === 0 ? Math.max(sR, sL) : Math.min(sR, sL),
      out: which === 0 ? mul(T, -1) : T,
      start: which === 0,
    };
  };

  const edgePoint = (g: BoundGeom, t: number): Vec => {
    // point on the end edge at lateral coordinate t (edge spans pR..pL = territory faces)
    const tR = ch.center - ch.width / 2;
    const f = (t - tR) / Math.max(1e-9, ch.width);
    return lerp(g.b.pR, g.b.pL, f);
  };

  const registerTerminal = (g: BoundGeom, side: 'L' | 'R', point: Vec, beadId: number, beadEnd: 0 | 1) => {
    const j = g.b.junction!;
    const sChain = g.s;
    const w = chainToWall(ch, g.start ? sChain + 1e-6 : sChain - 1e-6);
    const part = ch.parts.find((q) => q.wallId === w.wallId)!;
    // the wall end at this junction (wall orientation)
    const atChainStart = g.start;
    const wallRole: 'start' | 'end' = atChainStart !== part.reversed ? 'start' : 'end';
    out.terminals.push({ chainId: ch.id, wallId: w.wallId, role: wallRole, junctionKey: j.key, side, beadId, beadEnd, point, dir: g.out });
  };

  for (const iv of ch.intervals) {
    if (spec.lanes.length > 0) lanePart(iv);
    if (spec.cells) cellPart(iv);
  }
  return out;

  // -------------------------------------------------------------------------
  // Lane systems (Hollow, Parallel, THIN, Skin+Web skins)

  /**
   * Cap motif state of a bound, persisted through Z per wall end:
   * - a cap that newly appears above existing construction closes
   *   progressively (two stubs growing ≤ Maximum Overhang per layer);
   * - the fillet (0 = flat, 1 = semicircle) moves toward its target at a
   *   support-safe rate and is limited by the gap to a facing jamb, so caps
   *   flatten before territories merge.
   */
  function capMotif(iv: Interval, g: BoundGeom, rOuter: number, roundTarget: boolean): { stub: number; rho: number } {
    const ovh = mat.maxOverhang;
    const w = chainToWall(ch, g.start ? g.s + 1e-6 : g.s - 1e-6);
    const part = ch.parts.find((q) => q.wallId === w.wallId)!;
    const wallEnd = g.start !== part.reversed ? 'a' : 'b';
    const key = `${w.wallId}|${wallEnd}|${g.b.kind}|${g.b.id ?? ''}`;
    const prev = ctx.prevMotifs.get(key);
    const ground = ctx.arch.index === 0;
    const sw = w.s;
    let age: number;
    const moved = prev ? Math.abs(prev.sRef * ch.k - sw) : Infinity;
    if (ground) age = Infinity;
    else if (prev && moved <= 2 * ovh + 1e-6) age = prev.age + 1;
    else age = 0;
    // stubs grow toward each other; a moving bound shares the per-layer overhang budget (diagonal growth)
    const budget = ovh * 0.95;
    let stub: number;
    if (age === Infinity) stub = Infinity;
    else if (age === 0 || !prev) stub = budget;
    else stub = prev.stub + Math.sqrt(Math.max(0, budget * budget - moved * moved));
    // gap to the facing territory piece along the host
    let gap = Infinity;
    const ivs = ch.intervals;
    const k = ivs.indexOf(iv);
    if (g.start && (k > 0 || ch.closed) && ivs.length > 1) {
      const pv = ivs[(k - 1 + ivs.length) % ivs.length];
      gap = iv.s0 - pv.s1;
      if (gap < 0) gap += C.length;
    }
    if (!g.start && (k < ivs.length - 1 || ch.closed) && ivs.length > 1) {
      const nx = ivs[(k + 1) % ivs.length];
      gap = nx.s0 - iv.s1;
      if (gap < 0) gap += C.length;
    }
    const flatFrac = Math.min(1, (b * 0.6) / Math.max(1e-6, rOuter));
    // jambs are square (their cross bar supports the merge when an opening closes)
    const target = isSquare(g) ? 0 : roundTarget ? 1 : flatFrac;
    const rate = (3 * ovh) / Math.max(1e-6, rOuter);
    const closed = 2 * stub >= 2 * rOuter - 1e-9;
    let rho: number;
    if (!closed) rho = 0;
    else if (ground || !prev) rho = ground ? target : Math.min(target, rate);
    else rho = prev.rho + Math.max(-rate, Math.min(rate, target - prev.rho));
    rho = Math.max(0, Math.min(rho, (0.5 * gap) / Math.max(1e-6, rOuter), 1));
    ctx.motifs.set(key, { ...ctx.motifs.get(key), sRef: sw / ch.k, age: Math.min(age, 1e6), rho, stub: closed ? Infinity : stub });
    if (!closed && !ctx.notes.includes(`progressive:${w.wallId}`)) ctx.notes.push(`progressive:${w.wallId}`);
    return { stub, rho };
  }

  function lanePart(iv: Interval, lanesOverride?: number[]) {
    const tl = (lanesOverride ?? spec.lanes).map((t) => ch.center + t).sort((x, y) => x - y);
    const N = tl.length;
    if (iv.loop) {
      for (const t of tl) addBead(offsetLoop(C, t, ch.joinAt), 'lane', true);
      return;
    }
    const g0 = boundGeom(iv, 0);
    const g1 = boundGeom(iv, 1);
    const sp = N > 1 ? (tl[N - 1] - tl[0]) / (N - 1) : b;
    const rOuter = N > 1 ? (tl[N - 1] - tl[0]) / 2 : b / 2;
    const plan0 = capPlan(N, g0.b.kind === 'junction', 'B');
    const plan1 = capPlan(N, g1.b.kind === 'junction', 'A');
    const sStart: number[] = tl.map(() => g0.inner + b / 2);
    const sEnd: number[] = tl.map(() => g1.inner - b / 2);
    const capsToDraw: { g: BoundGeom; a: number; c: number; tip: number; rho: number; stub: number }[] = [];
    const applyPlan = (plan: CapPlan, g: BoundGeom, arr: number[]) => {
      const dir = g.start ? 1 : -1;
      const baseTip = g.start ? g.inner + b / 2 : g.inner - b / 2;
      for (const i of plan.open) arr[i] = g.s; // to the wall end; fitted to the edge after
      // a rounded architectural end: each lane stops where it meets the end's arc
      const rEnv = ch.width / 2 - b / 2;
      const roundPull = (t: number) => (roundEnd(g) ? rEnv - Math.sqrt(Math.max(0, rEnv * rEnv - (t - ch.center) ** 2)) : 0);
      if (plan.pairs.length) {
        const m = capMotif(iv, g, rOuter, sys.endStyle !== 'flat' || roundEnd(g));
        for (const pr of plan.pairs) {
          const tip = baseTip + dir * (pr.level * sp + (N > 2 ? Math.max(roundPull(tl[pr.a]), roundPull(tl[pr.c])) : 0));
          const r = Math.abs(tl[pr.a] - tl[pr.c]) / 2;
          const rho = pr.flat ? Math.min(m.rho * rOuter, b * 0.6, r) : m.rho * r;
          const open = 2 * m.stub < 2 * r - 1e-9;
          const pull = open ? 0 : rho;
          arr[pr.a] = tip + dir * pull;
          arr[pr.c] = tip + dir * pull;
          capsToDraw.push({ g, a: pr.a, c: pr.c, tip, rho: open ? 0 : rho, stub: open ? m.stub : Infinity });
        }
      }
      for (const i of plan.dangling) arr[i] = baseTip + dir * roundPull(tl[i]);
    };
    applyPlan(plan0, g0, sStart);
    applyPlan(plan1, g1, sEnd);
    // a piece too short for its caps cannot host this construction: print its outline instead
    const effStart = (i: number) => (plan0.open.includes(i) ? g0.inner : sStart[i]);
    const effEnd = (i: number) => (plan1.open.includes(i) ? g1.inner : sEnd[i]);
    if (N > 1 && tl.some((_, i) => effEnd(i) - effStart(i) < b * 0.5)) {
      outlinePart(iv, g0, g1);
      return;
    }
    const laneBeads: (Bead | null)[] = tl.map((t, i) => {
      const a = sStart[i];
      const e = sEnd[i];
      if (e - a < 1e-3) return null;
      let pts = lanePoints(a, e, t);
      if (plan0.open.includes(i)) pts = fitEnd(pts, true, g0.b.pR, g0.b.pL, g0.out, ch.width);
      if (plan1.open.includes(i)) pts = fitEnd(pts, false, g1.b.pR, g1.b.pL, g1.out, ch.width);
      return addBead(pts, 'lane');
    });
    // caps from the actual lane ends
    for (const cp of capsToDraw) {
      const la = laneBeads[cp.a];
      const lc = laneBeads[cp.c];
      if (!la || !lc) continue;
      const pa = cp.g.start ? la.pts[0] : la.pts[la.pts.length - 1];
      const pc = cp.g.start ? lc.pts[0] : lc.pts[lc.pts.length - 1];
      const sA = cp.g.start ? sStart[cp.a] : sEnd[cp.a];
      if (Number.isFinite(cp.stub)) {
        // progressive closure: stubs grow toward each other from both lanes
        const sg = Math.sign(tl[cp.c] - tl[cp.a]);
        const sa = [pa, mapST(C, sA, tl[cp.a] + sg * cp.stub)];
        const sc = [pc, mapST(C, sA, tl[cp.c] - sg * cp.stub)];
        addBead(sa, 'cap');
        addBead(sc, 'cap');
        continue;
      }
      const pts = laneCap(cp.g, sA, tl[cp.a], tl[cp.c], cp.rho);
      pts[0] = pa;
      pts[pts.length - 1] = pc;
      addBead(pts, 'cap');
    }
    // junction terminals (outer lanes)
    for (const [g, plan] of [
      [g0, plan0],
      [g1, plan1],
    ] as const) {
      if (g.b.kind !== 'junction') continue;
      for (const i of plan.open) {
        const bead = laneBeads[i];
        if (!bead) continue;
        const end: 0 | 1 = g.start ? 0 : 1;
        const pt = end === 0 ? bead.pts[0] : bead.pts[bead.pts.length - 1];
        registerTerminal(g, i === 0 ? 'R' : 'L', pt, bead.id, end);
      }
    }
  }

  /** Minimal closed bead loop around a territory piece (inset by half a bead). */
  function outlinePart(iv: Interval, g0: BoundGeom, g1: BoundGeom) {
    const tR = ch.center - spec.h;
    const tL = ch.center + spec.h;
    const a = g0.b.kind === 'junction' ? g0.s : g0.inner + b / 2;
    const e = g1.b.kind === 'junction' ? g1.s : g1.inner - b / 2;
    if (e - a < b * 0.5) {
      if (!ctx.notes.includes('Some territory pieces are too small to print and were left empty.')) ctx.notes.push('Some territory pieces are too small to print and were left empty.');
      return;
    }
    let right = lanePoints(a, e, tR);
    let left = lanePoints(a, e, tL);
    if (g0.b.kind === 'junction') {
      right = fitEnd(right, true, g0.b.pR, g0.b.pL, g0.out, ch.width);
      left = fitEnd(left, true, g0.b.pR, g0.b.pL, g0.out, ch.width);
    }
    if (g1.b.kind === 'junction') {
      right = fitEnd(right, false, g1.b.pR, g1.b.pL, g1.out, ch.width);
      left = fitEnd(left, false, g1.b.pR, g1.b.pL, g1.out, ch.width);
    }
    const ring = [...right, ...left.slice().reverse()];
    ring.push({ ...ring[0] });
    addBead(ring, 'lane', true);
    if (!ctx.notes.includes('short-piece')) ctx.notes.push('short-piece');
  }

  function lanePoints(a: number, e: number, t: number): Vec[] {
    const L = C.length;
    if (C.closed) return offsetPath(C, a, e, t, ch.joinAt);
    const ca = Math.max(0, Math.min(L, a));
    const ce = Math.max(0, Math.min(L, e));
    let pts = ce > ca ? offsetPath(C, ca, ce, t, ch.joinAt) : [];
    if (a < 0) pts = [mapST(C, a, t), ...(pts.length ? pts : [mapST(C, 0, t)])];
    if (e > L) pts = [...(pts.length ? pts : [mapST(C, L, t)]), mapST(C, e, t)];
    if (pts.length === 0) pts = [mapST(C, a, t), mapST(C, e, t)];
    return pts;
  }

  /** Cap between two lanes ending at sLane: a rounded rectangle whose fillet is rho (0 = flat, r = semicircle). */
  function laneCap(g: BoundGeom, sLane: number, ta: number, tc: number, rho: number): Vec[] {
    const dir = g.start ? -1 : 1; // toward the edge
    const lo = Math.min(ta, tc);
    const hi = Math.max(ta, tc);
    const r = Math.max(0, Math.min(rho, (hi - lo) / 2));
    const pts: { s: number; t: number }[] = [];
    const n = Math.max(4, Math.ceil(r * 8));
    if (r < 1e-6) {
      pts.push({ s: sLane, t: lo }, { s: sLane, t: hi });
    } else {
      for (let i = 0; i <= n; i++) {
        const th = (Math.PI / 2) * (i / n);
        pts.push({ s: sLane + dir * r * Math.sin(th), t: lo + r - r * Math.cos(th) });
      }
      for (let i = 0; i <= n; i++) {
        const th = (Math.PI / 2) * (i / n);
        const q = { s: sLane + dir * r * Math.cos(th), t: hi - r + r * Math.sin(th) };
        if (i === 0 && Math.abs(q.t - pts[pts.length - 1].t) < 1e-9) continue;
        pts.push(q);
      }
    }
    const world = pts.map((q) => mapST(C, q.s, q.t));
    return ta <= tc ? world : world.reverse();
  }

  // -------------------------------------------------------------------------
  // Cell systems (Skin+Web web, Interleaved, Linked, Chained)

  function cellPart(iv: Interval) {
    const k = ch.k;
    const L = C.length;
    const mode = p.assembly.scaleMode;
    const corners = (iv.loop ? C.corners.map((c) => ({ s: c.s, angle: c.angle })) : cornersBetween(C, iv.s0, iv.s1)).filter(
      (c) => Math.abs(c.angle) > MINOR_CORNER,
    );
    const zc = (ang: number) => (ch.width / 2) * Math.tan(Math.min(Math.abs(ang), 2.6) / 2) + b;

    // carried ancestry → chain s
    const prev: Anchor[] = [];
    const ratio = ctx.prevK / k;
    for (const cell of ctx.prevCells) {
      const wl = ctx.arch.walls.get(cell.wallId);
      if (!wl) continue;
      let u = cell.u;
      if (mode === 'preserve-physical' && Math.abs(ratio - 1) > 1e-12) {
        const c = p.assembly.center;
        const q0 = pointAt(wl.ref, u);
        const q = add(c, mul(sub(q0, c), ratio));
        u = projectCurve(wl.ref, q, u, spec.pitch * 2 + 2).s;
      }
      const s = wallToChain(ch, cell.wallId, u * k);
      if (s === null) continue;
      prev.push({ id: cell.id, s, j: cell.j });
    }

    const lat = {
      pitch: spec.pitch,
      relax: mode === 'preserve-physical',
      slip: mat.maxOverhang * 0.5,
      variation: sys.variation,
      newId: () => ctx.ids.cell++,
    };
    const nat = naturalLattice();
    // natural anchors expressed in a given coordinate window (closed chains wrap)
    const natIn = (lo: number, hi: number) => {
      const res: { s: number; j: number }[] = [];
      // a natural loop's phase wraps at its seam: shifted copies continue the phase index
      const n = nat.list.length;
      for (const a of nat.list)
        for (const sh of C.closed ? [-L, 0, L] : [0]) {
          const x = a.s + sh;
          const j = nat.loop ? a.j + Math.round(sh / L) * n : a.j;
          if (x >= lo - 1e-9 && x <= hi + 1e-9) res.push({ s: x, j });
        }
      return res.sort((x, y) => x.s - y.s);
    };

    let anchors: Anchor[];
    let cyclic = false;
    let base = 0; // chain s origin for loops with corners
    if (iv.loop && corners.length === 0) {
      const mine = prev.map((a) => ({ ...a, s: ((a.s % L) + L) % L }));
      const parity = spec.type === 'interleaved' && spec.count % 2 === 0 ? 'odd' : spec.type === 'chained' ? 'any' : 'even';
      anchors = updateLattice(mine, [], { ...lat, loopLength: L, loopParity: parity, natural: nat.loop ? nat.list : undefined }).anchors;
      cyclic = true;
    } else if (iv.loop) {
      // closed chain with corners: runs between corners, unwrapped from the first corner
      base = corners[0].s;
      const cs = corners.map((c) => ({ s: c.s < base ? c.s + L : c.s, angle: c.angle })).sort((x, y) => x.s - y.s);
      const runs: Run[] = [];
      for (let i = 0; i < cs.length; i++) {
        const a = cs[i].s + zc(cs[i].angle);
        const e = (i + 1 < cs.length ? cs[i + 1].s : base + L) - zc(i + 1 < cs.length ? cs[i + 1].angle : cs[0].angle);
        if (e >= a) runs.push({ a, b: e });
      }
      const mine = prev.map((a) => {
        let s = ((a.s % L) + L) % L;
        if (s < base) s += L;
        return { ...a, s };
      });
      anchors = updateLattice(mine, runs, { ...lat, natural: natIn(base, base + L) }).anchors;
    } else {
      const g0 = boundGeom(iv, 0);
      const g1 = boundGeom(iv, 1);
      const zoneOf = (g: BoundGeom) =>
        g.b.kind === 'junction' ? b * 1.5 : isSquare(g) ? (spec.type === 'chained' ? spec.amp + b * 0.75 : b * 0.75) : capDepth(sys.endStyle) + b / 2;
      const z0 = zoneOf(g0);
      const z1 = zoneOf(g1);
      const a0 = g0.inner + z0;
      const a1 = g1.inner - z1;
      let runs: Run[] = a1 >= a0 ? [{ a: a0, b: a1 }] : [];
      for (const c of corners) {
        const h = zc(c.angle);
        const next: Run[] = [];
        for (const r of runs) {
          if (c.s + h <= r.a || c.s - h >= r.b) next.push(r);
          else {
            if (c.s - h > r.a) next.push({ a: r.a, b: c.s - h });
            if (c.s + h < r.b) next.push({ a: c.s + h, b: r.b });
          }
        }
        runs = next;
      }
      const span = (s: number) => {
        if (!C.closed) return s;
        let x = s;
        while (x < iv.s0 - 1e-6) x += L;
        while (x > iv.s1 + 1e-6 && x - L >= iv.s0 - 1e-6) x -= L;
        return x;
      };
      const mine = prev.map((a) => ({ ...a, s: span(a.s) })).filter((a) => a.s >= iv.s0 - 1e-6 && a.s <= iv.s1 + 1e-6);
      if (C.closed && naturalLattice().loop) {
        // ancestry from a closed ring wraps its phase index at the loop seam; adjacent repeats
        // across that seam are renumbered by the loop period (a symmetry of the strand set)
        mine.sort((x, y) => x.s - y.s);
        let off = 0;
        for (let i = 1; i < mine.length; i++) {
          const a = mine[i - 1];
          const c = mine[i];
          const j = c.j + off;
          if (j < a.j && c.s - a.s < spec.pitch * 1.5) off += a.j + 1 - j;
          c.j += off;
        }
      }
      if (runs.length === 0) {
        // too short for a repeat: a clean bounded piece (two lanes with caps)
        if (!ctx.notes.includes('short-piece')) ctx.notes.push('short-piece');
        if (spec.type !== 'skin-web') lanePart(iv, spec.h > 1e-6 ? [-spec.h, spec.h] : [0]);
        return;
      }
      anchors = updateLattice(mine, runs, { ...lat, natural: natIn(iv.s0, iv.s1) }).anchors;
    }

    // persist cells (wall, reference u, phase)
    for (const a of anchors) {
      const w = chainToWall(ch, a.s);
      out.cells.push({ id: a.id, wallId: w.wallId, u: w.s / k, j: a.j });
      out.anchors.push({ s: a.s, j: a.j, id: a.id, born: !!a.born });
    }
    if (anchors.length === 0) return;

    if (cyclic) {
      buildLoop(anchors);
      return;
    }
    // split into sequences (runs / phase breaks)
    const seqs: Anchor[][] = [];
    let cur: Anchor[] = [];
    const cornerList = (iv.loop ? corners.map((c) => ({ s: c.s < base ? c.s + L : c.s, angle: c.angle })) : corners.map((c) => ({ s: c.s, angle: c.angle }))).sort(
      (x, y) => x.s - y.s,
    );
    const cornerBetween = (x: number, y: number): { s: number; angle: number } | undefined => {
      const c = cornerList.find((q) => q.s > x && q.s < y);
      if (c) return c;
      if (!iv.loop) return undefined;
      const w = cornerList.find((q) => q.s + L > x && q.s + L < y);
      return w ? { s: w.s + L, angle: w.angle } : undefined;
    };
    const seamN = chainedSeamPeriod();
    const atSeam = (x: Anchor, y: Anchor) => seamN > 0 && Math.floor(x.j / seamN) !== Math.floor(y.j / seamN);
    const breakBetween = (x: Anchor, y: Anchor) => {
      if (y.j - x.j < 1) return true;
      if (atSeam(x, y)) return true;
      const step = (y.s - x.s) / (y.j - x.j);
      if (step < spec.pitch * 0.45 || step > spec.pitch * 2.2) return true;
      return !!cornerBetween(x.s, y.s);
    };
    for (const a of anchors) {
      if (cur.length && breakBetween(cur[cur.length - 1], a)) {
        seqs.push(cur);
        cur = [];
      }
      cur.push(a);
    }
    if (cur.length) seqs.push(cur);

    // extension limits for each sequence (strands grow into zones up to a clean phase)
    const zgeo = (ang: number) => (ch.width / 2) * Math.tan(Math.min(Math.abs(ang), 2.6) / 2) + b * 0.5;
    const lim: { lo: number; hi: number; exactLo?: boolean; exactHi?: boolean; cornerAfter?: { s: number; angle: number } }[] = seqs.map((sq) => ({ lo: sq[0].s, hi: sq[sq.length - 1].s }));
    const between = (i: number, nextFirst: number, wrapShift: number) => {
      const last = seqs[i][seqs[i].length - 1].s;
      const c = cornerBetween(last, nextFirst + wrapShift);
      if (c) {
        const cs = c.s;
        lim[i].hi = cs - zgeo(c.angle);
        lim[i].cornerAfter = c;
        return cs + zgeo(c.angle) - wrapShift;
      }
      const mid = (last + nextFirst + wrapShift) / 2;
      lim[i].hi = mid - b * 0.75;
      return mid + b * 0.75 - wrapShift;
    };
    for (let i = 0; i + 1 < seqs.length; i++) lim[i + 1].lo = between(i, seqs[i + 1][0].s, 0);
    if (iv.loop) {
      lim[0].lo = between(seqs.length - 1, seqs[0][0].s, L);
    } else {
      const g0 = boundGeom(iv, 0);
      const g1 = boundGeom(iv, 1);
      // square bounds (jambs, cuts, trims): strands follow the lattice right up to the jamb line
      lim[0].lo = g0.inner + b / 2 + (isSquare(g0) ? 0 : g0.b.kind === 'junction' ? b : capDepth(sys.endStyle));
      lim[0].exactLo = isSquare(g0);
      lim[seqs.length - 1].hi = g1.inner - b / 2 - (isSquare(g1) ? 0 : g1.b.kind === 'junction' ? b : capDepth(sys.endStyle));
      lim[seqs.length - 1].exactHi = isSquare(g1);
    }

    const cornerBefore = (i: number) => (i > 0 ? !!lim[i - 1].cornerAfter : iv.loop ? !!lim[seqs.length - 1].cornerAfter : false);
    const built = seqs.map((sq, i) => buildSequence(sq, lim[i].lo, lim[i].hi, !!lim[i].exactLo, !!lim[i].exactHi, cornerBefore(i), !!lim[i].cornerAfter));
    // motifs
    const n = built.length;
    const crossAfter = (i: number) => {
      const a = seqs[i][seqs[i].length - 1];
      const c = seqs[(i + 1) % seqs.length][0];
      return atSeam(a, { ...c, j: c.j < a.j ? c.j + seamN * Math.ceil((a.j - c.j + 1) / Math.max(1, seamN)) : c.j });
    };
    if (iv.loop) {
      for (let i = 0; i < n; i++) (crossAfter(i) ? crossover(built[i], built[(i + 1) % n]) : linkSeq(built[i], built[(i + 1) % n], lim[i].cornerAfter));
    } else {
      const g0 = boundGeom(iv, 0);
      const g1 = boundGeom(iv, 1);
      if (isSquare(g0)) barMotif(built[0].startTerms, g0, iv);
      else boundMotif(built[0].startTerms, g0);
      for (let i = 0; i + 1 < n; i++) (crossAfter(i) ? crossover(built[i], built[i + 1]) : linkSeq(built[i], built[i + 1], lim[i].cornerAfter));
      if (isSquare(g1)) barMotif(built[n - 1].endTerms, g1, iv);
      else boundMotif(built[n - 1].endTerms, g1);
    }
  }

  /**
   * The chain's natural lattice for this layer: the layout it would have with no
   * openings, cuts or trims (symmetric per span between corners and chain ends;
   * an even/odd-count loop for a smooth closed chain).
   */
  function naturalLattice(): { loop: boolean; list: { s: number; j: number }[] } {
    if (natCache) return natCache;
    const L = C.length;
    const corners = C.corners.filter((c) => Math.abs(c.angle) > MINOR_CORNER);
    const zc = (ang: number) => (ch.width / 2) * Math.tan(Math.min(Math.abs(ang), 2.6) / 2) + b;
    if (C.closed && corners.length === 0) {
      const parity = spec.type === 'interleaved' && spec.count % 2 === 0 ? 'odd' : spec.type === 'chained' ? 'any' : 'even';
      natCache = { loop: true, list: naturalLoop(L, spec.pitch, sys.variation, parity) };
      return natCache;
    }
    const spans: (Run & { odd?: boolean })[] = [];
    if (C.closed) {
      const base = corners[0].s;
      for (let i = 0; i < corners.length; i++) {
        const c0 = corners[i];
        const c1 = corners[(i + 1) % corners.length];
        const e = (i + 1 < corners.length ? c1.s : base + L) - zc(c1.angle);
        spans.push({ a: c0.s + zc(c0.angle), b: e });
      }
    } else {
      const ez = capDepth(sys.endStyle) + b / 2;
      // spans ending at a chain end get an odd count (Linked: both decorative ends alike)
      const odd = spec.type === 'linked';
      let a = ez;
      corners.forEach((c, i) => {
        spans.push({ a, b: c.s - zc(c.angle), odd: odd && i === 0 });
        a = c.s + zc(c.angle);
      });
      spans.push({ a, b: L - ez, odd });
    }
    natCache = { loop: false, list: naturalSpans(spans, spec.pitch, sys.variation, spec.type === 'linked') };
    return natCache;
  }

  function capDepth(style: EndStyle): number {
    const nest = Math.max(0, Math.floor((spec.count || 2) / 2) - 1) * b;
    if (style === 'flat') return b * 1.2 + nest;
    if (style === 'looped') return Math.max(spec.h * 1.0, 1.5 * b) + nest;
    return Math.max(spec.h * 0.6, b) + nest;
  }

  /** Phases where a strand set is cleanly separated (terminals for caps/connectors). */
  function goodPhase(): { base: number; period: number } {
    if (spec.type === 'interleaved') {
      const K = spec.count;
      return { base: spec.phi0, period: K % 2 === 0 ? (2 * Math.PI) / K : Math.PI / K };
    }
    // linked rows are flat both where they are farthest apart (φ ≡ π) and where they kiss (φ ≡ 0)
    if (spec.type === 'linked') return { base: 0, period: Math.PI };
    if (spec.type === 'chained') return { base: Math.PI, period: 2 * Math.PI };
    return { base: 0, period: Math.PI };
  }

  // phase of a sequence at s: piecewise linear through anchors, extrapolated at the end rates
  function phaseFn(sq: Anchor[]): (s: number) => number {
    const ph = sq.map((a) => spec.phi0 + spec.dphi * a.j);
    const rate0 = sq.length > 1 ? (ph[1] - ph[0]) / (sq[1].s - sq[0].s) : spec.dphi / spec.pitch;
    const m = sq.length - 1;
    const rate1 = sq.length > 1 ? (ph[m] - ph[m - 1]) / (sq[m].s - sq[m - 1].s) : spec.dphi / spec.pitch;
    return (s: number) => {
      if (s <= sq[0].s) return ph[0] + (s - sq[0].s) * rate0;
      if (s >= sq[m].s) return ph[m] + (s - sq[m].s) * rate1;
      let i = 0;
      while (i < m - 1 && s > sq[i + 1].s) i++;
      const f = (s - sq[i].s) / (sq[i + 1].s - sq[i].s);
      return ph[i] + (ph[i + 1] - ph[i]) * f;
    };
  }

  /** Terminal positions: the clean phase nearest the limits, never beyond them. */
  function terminalRange(sq: Anchor[], lo: number, hi: number, exactLo = false, exactHi = false): [number, number] {
    if (exactLo || exactHi) {
      const [a0, e0] = exactLo && exactHi ? [lo, hi] : terminalRange(sq, lo, hi);
      return [exactLo ? lo : a0, exactHi ? Math.max(exactLo ? lo : a0, hi) : e0];
    }
    const phi = phaseFn(sq);
    const gp = goodPhase();
    const sA = sq[0].s;
    const sB = sq[sq.length - 1].s;
    const rate = (s: number) => Math.max(1e-6, (phi(s + 0.01) - phi(s - 0.01)) / 0.02);
    const mod = (x: number, m: number) => ((x % m) + m) % m;
    // end side: first good phase at or after sB, pulled back while beyond hi
    let e = sB + mod(gp.base - phi(sB), gp.period) / rate(sB);
    while (e > hi + 1e-9 && e - gp.period / rate(e) >= sA - 1e-9) e -= gp.period / rate(e);
    if (e > hi + 1e-9) e = Math.max(sA, Math.min(sB, hi));
    let a = sA - mod(phi(sA) - gp.base, gp.period) / rate(sA);
    while (a < lo - 1e-9 && a + gp.period / rate(a) <= e + 1e-9) a += gp.period / rate(a);
    if (a < lo - 1e-9) a = Math.min(e, Math.max(sA, lo));
    if (e < a) e = a;
    return [a, e];
  }

  function strandT(i: number, phi: number): number {
    switch (spec.type) {
      case 'interleaved':
        return ch.center + spec.amp * Math.cos(phi + (2 * Math.PI * i) / spec.count);
      case 'linked':
        return ch.center + spec.rows[i] + spec.amp * Math.cos(phi + Math.PI * i);
      default:
        return ch.center;
    }
  }

  interface BuiltSeq {
    startTerms: Term[];
    endTerms: Term[];
    sStart: number;
    sEnd: number;
  }

  /** Exact terminal of a parametric strand st(x) at x, stepping outward by dx. */
  function makeTerm(stAt: (x: number) => { s: number; t: number }, x: number, dx: number, beadId: number, end: 0 | 1): Term {
    const a = stAt(x);
    const c = stAt(x + dx);
    const p = mapST(C, a.s, a.t);
    const q = mapST(C, c.s, c.t);
    const L = Math.hypot(c.s - a.s, c.t - a.t) || 1;
    return { p, d: norm(sub(q, p)), s: a.s, t: a.t, ds: (c.s - a.s) / L, dt: (c.t - a.t) / L, beadId, end };
  }

  function buildSequence(sq: Anchor[], lo: number, hi: number, exactLo = false, exactHi = false, flatLo = false, flatHi = false): BuiltSeq {
    const startTerms: Term[] = [];
    const endTerms: Term[] = [];
    if (spec.type === 'skin-web') {
      const tAt = (a: Anchor) => ch.center + (a.j % 2 === 0 ? -spec.h : spec.h);
      const budget = mat.maxOverhang * 0.95;
      const ground = ctx.arch.index === 0;
      for (let i = 0; i + 1 < sq.length; i++) {
        const x = sq[i];
        const y = sq[i + 1];
        if (y.j - x.j !== 1) continue;
        const P = mapST(C, x.s, tAt(x));
        const Q = mapST(C, y.s, tAt(y));
        const L = dist(P, Q);
        // a web diagonal that newly appears over open cavity grows from both skin nodes
        const key = `web:${x.id}:${y.id}`;
        const prev = ctx.prevMotifs.get(key);
        let full = ground || (prev !== undefined && prev.stub === Infinity);
        let grown = prev && prev.stub !== Infinity ? prev.stub + budget : budget;
        if (!full && 2 * grown >= L) full = true;
        ctx.motifs.set(key, { sRef: 0, age: (prev?.age ?? -1) + 1, rho: 0, stub: full ? Infinity : grown });
        const att = (end: 0 | 1) => [{ end, chainId: ch.id, role: 'lane' as const }];
        if (full) {
          addBead([P, Q], 'web', false, [
            { end: 0, chainId: ch.id, role: 'lane' },
            { end: 1, chainId: ch.id, role: 'lane' },
          ]);
        } else {
          if (!ctx.notes.includes(`progressive:${ch.parts[0].wallId}`)) ctx.notes.push(`progressive:${ch.parts[0].wallId}`);
          const d = norm(sub(Q, P));
          addBead([P, add(P, mul(d, grown))], 'web', false, att(0));
          addBead([Q, sub(Q, mul(d, grown))], 'web', false, att(0));
        }
      }
      return { startTerms, endTerms, sStart: sq[0].s, sEnd: sq[sq.length - 1].s };
    }
    const [sA, sB] = terminalRange(sq, lo, hi, exactLo, exactHi);
    const phi = phaseFn(sq);
    if (spec.type === 'chained') {
      for (let r = 0; r < 2; r++) {
        const st = coilST(sq, r);
        // a coil loops back and forth in s: at a square bound every loop part beyond the
        // jamb line is cut away and the remaining pieces end on the line (attached to the bar)
        // loops reach ±ρ around their advance point: scan far enough to catch every inside part
        const reach = 2 * Math.PI * (spec.amp / spec.pitch + 1);
        const fS = exactLo ? phi(lo) - reach : phi(sA);
        const fE = exactHi ? phi(hi) + reach : phi(sB);
        const inside = (x: { s: number }) => (!exactLo || x.s >= lo - 1e-9) && (!exactHi || x.s <= hi + 1e-9);
        const N = Math.max(4, Math.ceil(Math.abs(fE - fS) / 0.05));
        const pieces: { f: number; x: { s: number; t: number } }[][] = [];
        let cur: { f: number; x: { s: number; t: number } }[] = [];
        const edge = (fa: number, fb: number) => {
          // bisection to the jamb line between an inside sample fa and an outside sample fb
          let a = fa;
          let c = fb;
          for (let it = 0; it < 40; it++) {
            const m = (a + c) / 2;
            if (inside(st(m))) a = m;
            else c = m;
          }
          const x = st(a);
          const lim = exactHi && x.s > (lo + hi) / 2 ? hi : lo;
          return { f: a, x: { s: lim, t: x.t } };
        };
        let prevF = fS;
        let prevIn = inside(st(fS));
        if (prevIn) cur.push({ f: fS, x: st(fS) });
        for (let q = 1; q <= N; q++) {
          const f = fS + ((fE - fS) * q) / N;
          const x = st(f);
          const isIn = inside(x);
          if (isIn && !prevIn) cur = [edge(f, prevF)];
          if (isIn) cur.push({ f, x });
          if (!isIn && prevIn) {
            cur.push(edge(prevF, f));
            pieces.push(cur);
            cur = [];
          }
          prevF = f;
          prevIn = isIn;
        }
        if (cur.length) pieces.push(cur);
        for (const pc of pieces) {
          if (pc.length < 2) continue;
          const pts = pc.map((q) => mapST(C, q.x.s, q.x.t));
          const bead = addBead(pts, 'coil');
          const id = bead ? bead.id : -1;
          const a = pc[0];
          const e = pc[pc.length - 1];
          const termAt = (q: typeof a, p: Vec, out: number, endIdx: 0 | 1): Term => ({ p, d: mul(tangentAt(C, q.x.s), out), s: q.x.s, t: q.x.t, ds: out, dt: 0, beadId: id, end: endIdx });
          if (exactLo && Math.abs(a.x.s - lo) < 1e-6) startTerms.push(termAt(a, pts[0], -1, 0));
          else if (exactHi && Math.abs(a.x.s - hi) < 1e-6) endTerms.push(termAt(a, pts[0], 1, 0));
          else if (a.f <= fS + 1e-9) startTerms.push(makeTerm(st, a.f, -1e-3, id, 0));
          if (exactHi && Math.abs(e.x.s - hi) < 1e-6) endTerms.push(termAt(e, pts[pts.length - 1], 1, 1));
          else if (exactLo && Math.abs(e.x.s - lo) < 1e-6) startTerms.push(termAt(e, pts[pts.length - 1], -1, 1));
          else if (e.f >= fE - 1e-9) endTerms.push(makeTerm(st, e.f, 1e-3, id, 1));
        }
      }
      return { startTerms, endTerms, sStart: sA, sEnd: sB };
    }
    const K = spec.count;
    const m = Math.max(1, Math.ceil((sB - sA) / 0.25));
    // before a corner every strand eases to a host-aligned tangent (K ≥ 3 has no phase where all are flat)
    const F = Math.min(spec.pitch / 2, (sB - sA) / 2);
    const wave = (i: number, x: number) => strandT(i, phi(x));
    const slope = (i: number, x: number) => (wave(i, x + 1e-4) - wave(i, x - 1e-4)) / 2e-4;
    const ease = (i: number, x: number): number => {
      const herm = (x0: number, x1: number, t0: number, m0: number, t1: number, m1: number) => {
        const L = x1 - x0;
        const u = (x - x0) / L;
        const u2 = u * u;
        const u3 = u2 * u;
        return (2 * u3 - 3 * u2 + 1) * t0 + (u3 - 2 * u2 + u) * L * m0 + (-2 * u3 + 3 * u2) * t1 + (u3 - u2) * L * m1;
      };
      if (flatHi && F > 1e-6 && x > sB - F) return herm(sB - F, sB, wave(i, sB - F), slope(i, sB - F), wave(i, sB), 0);
      if (flatLo && F > 1e-6 && x < sA + F) return herm(sA, sA + F, wave(i, sA), 0, wave(i, sA + F), slope(i, sA + F));
      return wave(i, x);
    };
    for (let i = 0; i < K; i++) {
      const st = (x: number) => ({ s: x, t: ease(i, x) });
      let id = -1;
      if (sB - sA >= 1e-6) {
        const pts: Vec[] = [];
        for (let q = 0; q <= m; q++) {
          const x = st(sA + ((sB - sA) * q) / m);
          pts.push(mapST(C, x.s, x.t));
        }
        id = addBead(pts, 'strand')?.id ?? -1;
      }
      startTerms.push(makeTerm(st, sA, -1e-3, id, 0));
      endTerms.push(makeTerm(st, sB, 1e-3, id, 1));
    }
    return { startTerms, endTerms, sStart: sA, sEnd: sB };
  }

  /** Coil row r as a function of phase: (s, t) of a prolate trochoid whose advance follows the anchors. */
  function coilST(sq: Anchor[], r: number): (f: number) => { s: number; t: number } {
    const ph = sq.map((a) => spec.phi0 + spec.dphi * a.j);
    const last = sq.length - 1;
    const S = (f: number) => {
      if (sq.length === 1) return sq[0].s + ((f - ph[0]) / spec.dphi) * spec.pitch;
      if (f <= ph[0]) return sq[0].s + ((f - ph[0]) / (ph[1] - ph[0])) * (sq[1].s - sq[0].s);
      if (f >= ph[last]) return sq[last].s + ((f - ph[last]) / (ph[last] - ph[last - 1])) * (sq[last].s - sq[last - 1].s);
      let i = 0;
      while (i < last - 1 && f > ph[i + 1]) i++;
      return sq[i].s + ((f - ph[i]) / (ph[i + 1] - ph[i])) * (sq[i + 1].s - sq[i].s);
    };
    const rho = spec.amp;
    return (f: number) => {
      const ang = f + Math.PI * r;
      return { s: S(f) - rho * Math.sin(ang) * (r === 0 ? 1 : -1), t: ch.center + spec.rows[r] + rho * Math.cos(ang) };
    };
  }

  function buildLoop(anchors: Anchor[]) {
    const L = C.length;
    // unwrap in phase order
    const sq = anchors.map((a) => ({ ...a }));
    for (let i = 1; i < sq.length; i++) {
      while (sq[i].s < sq[i - 1].s) sq[i].s += L;
    }
    const n = sq.length;
    const closure = { id: -1, s: sq[0].s + L, j: sq[n - 1].j + 1 };
    const gap = closure.s - sq[n - 1].s;
    const lo = sq[0].s - (gap / 2 - b * 0.75);
    const hi = sq[n - 1].s + (gap / 2 - b * 0.75);
    if (spec.type === 'skin-web') {
      buildSequence(n % 2 === 0 ? [...sq, closure] : sq, lo, hi);
      return;
    }
    if (spec.type === 'chained') {
      // one continuous chain: the two coil rows cross over at the stable natural seam
      // (between repeats j ≡ N−1 and j ≡ 0 mod N), which survives openings and closures
      const N = chainedSeamPeriod();
      let k = 0;
      if (N > 0) for (let i = 1; i < n; i++) if (Math.floor(sq[i - 1].j / N) !== Math.floor(sq[i].j / N)) k = i;
      const rot = [...sq.slice(k), ...sq.slice(0, k).map((a) => ({ ...a, s: a.s + L, j: a.j + n }))];
      const g2 = rot[0].s + L - rot[n - 1].s;
      const lo2 = rot[0].s - (g2 / 2 - b * 0.75);
      const hi2 = rot[n - 1].s + (g2 / 2 - b * 0.75);
      const seq = buildSequence(rot, lo2, hi2);
      crossover(seq, seq);
      return;
    }
    const K = spec.count;
    const shift = (n * spec.dphi) / (2 * Math.PI);
    const shiftInt = Math.abs(shift - Math.round(shift)) < 1e-9;
    // strand mapping after one round
    let sigma: number[] | null = null;
    if (spec.type === 'interleaved') {
      if (shiftInt) sigma = Array.from({ length: K }, (_, i) => i);
      else if (K % 2 === 0) sigma = Array.from({ length: K }, (_, i) => (i + K / 2) % K);
    } else if (spec.type === 'linked' && shiftInt) sigma = Array.from({ length: K }, (_, i) => i);
    if (!sigma) {
      // seam with mismatched phase: connect by lateral rank across the seam gap
      const seq = buildSequence(sq, lo, hi);
      linkSeq(seq, seq);
      return;
    }
    const full = [...sq, closure];
    const phi = phaseFn(full);
    const sA = full[0].s;
    const sB = full[full.length - 1].s;
    const m = Math.max(8, Math.ceil((sB - sA) / 0.25));
    const strands: Vec[][] = [];
    for (let i = 0; i < K; i++) {
      const pts: Vec[] = [];
      for (let q = 0; q <= m; q++) {
        const s = sA + ((sB - sA) * q) / m;
        pts.push(mapST(C, s, strandT(i, phi(s))));
      }
      strands.push(pts);
    }
    const seen = new Set<number>();
    for (let i = 0; i < K; i++) {
      if (seen.has(i)) continue;
      const ring: Vec[] = [];
      let x = i;
      while (!seen.has(x)) {
        seen.add(x);
        const pts = strands[x];
        ring.push(...(ring.length ? pts.slice(1) : pts));
        x = sigma[x];
      }
      ring[ring.length - 1] = { ...ring[0] };
      addBead(ring, 'strand', true);
    }
  }

  /** Chained rings: the period of the natural seam (0 when not a smooth closed chain). */
  function chainedSeamPeriod(): number {
    if (spec.type !== 'chained' || !C.closed) return 0;
    const nat = naturalLattice();
    return nat.loop ? nat.list.length : 0;
  }

  /** Figure-eight crossover: row r's end continues into the other row's start. */
  function crossover(A: BuiltSeq, B: BuiltSeq) {
    const ea = [...A.endTerms].sort((x, y) => x.t - y.t);
    const sb = [...B.startTerms].sort((x, y) => x.t - y.t);
    const m = Math.min(ea.length, sb.length);
    for (let r = 0; r < m; r++) {
      const x = ea[r];
      const y = sb[m - 1 - r];
      addBead(connector(x.p, x.d, y.p, mul(y.d, -1), 28), 'connector');
    }
  }

  /** Connect sequence A's end terminals to B's start terminals by lateral rank, around a corner if any. */
  function linkSeq(A: BuiltSeq, B: BuiltSeq, corner?: { s: number; angle: number }) {
    if (A.endTerms.length === 0 || B.startTerms.length === 0) return;
    const ea = [...A.endTerms].sort((x, y) => x.t - y.t);
    const sb = [...B.startTerms].sort((x, y) => x.t - y.t);
    const n = Math.min(ea.length, sb.length);
    for (let r = 0; r < n; r++) {
      const x = ea[r];
      const y = sb[r];
      if (dist(x.p, y.p) < 1e-6) continue;
      if (corner) addBead(cornerConnector(x, y, corner.s), 'connector');
      else addBead(connector(x.p, x.d, y.p, mul(y.d, -1), 24), 'connector');
    }
  }

  /**
   * Connector around an authored corner: straight toward the tangent
   * intersection X, a fillet there, straight away. The inner side of the turn
   * keeps a small fillet (it must not cut the concave face); the outer side
   * follows the architectural corner treatment (tight for miter, wide for round).
   */
  function cornerConnector(x: Term, y: Term, sc: number): Vec[] {
    const dA = x.d;
    const dB = mul(y.d, -1);
    const X = lineIntersect(x.p, dA, y.p, dB);
    const span = dist(x.p, y.p);
    // only a genuine corner between the two tangents (nearly parallel tangents meet far away)
    if (!(X && X.t > 1e-6 && X.u < -1e-6 && X.t < 2 * span + 1 && -X.u < 2 * span + 1)) return connector(x.p, x.d, y.p, dB, 24);
    const L = C.length;
    const sw = C.closed ? ((sc % L) + L) % L : sc;
    const k = C.corners.reduce((best, c) => (Math.abs(c.s - sw) < Math.abs(best.s - sw) ? c : best), C.corners[0]);
    const tm = (x.t + y.t) / 2 - ch.center;
    const inner = Math.sign(k?.angle ?? 1) * tm > 0;
    const la = dist(x.p, X.p);
    const lb = dist(y.p, X.p);
    const m = Math.min(la, lb);
    const f = inner ? Math.min(0.6 * b, 0.45 * m) : ch.joinAt(sc) === 'round' ? 0.8 * m : Math.min(1.5 * b, 0.45 * m);
    const A2 = lerp(X.p, x.p, f / la);
    const B2 = lerp(X.p, y.p, f / lb);
    const fil = cubic(A2, lerp(A2, X.p, 0.55), lerp(B2, X.p, 0.55), B2, 16);
    return [x.p, ...fil, y.p];
  }

  /**
   * Square ends: jambs, cuts, trims, and free ends that move through Z. Strands
   * run along the lattice right up to them, so a moving end never forces a
   * motif to jump; decorative caps are kept for static free ends.
   */
  function isSquare(g: BoundGeom): boolean {
    if (g.b.kind === 'jamb' || g.b.kind === 'cut' || g.b.kind === 'trim') return true;
    if (g.b.kind !== 'free') return false;
    if (ctx.movingEnds) return true;
    // a free end keeps the decorative vocabulary only if it has existed since the ground;
    // an end that appears above existing construction (e.g. a junction lost) is square
    const w = chainToWall(ch, g.start ? g.s + 1e-6 : g.s - 1e-6);
    const part = ch.parts.find((q) => q.wallId === w.wallId)!;
    const endKey = `${w.wallId}|${g.start !== part.reversed ? 'a' : 'b'}`;
    if (ctx.dynamicEnds.has(endKey)) return true;
    const key = `${endKey}|${g.b.kind}|${g.b.id ?? ''}`;
    const hit = squareCache.get(key);
    if (hit !== undefined) return hit;
    const prev = ctx.prevMotifs.get(key);
    const deco = ctx.arch.index === 0 ? true : !!prev?.deco;
    squareCache.set(key, !deco);
    if (deco) ctx.motifs.set(key, { ...(ctx.motifs.get(key) ?? { sRef: w.s / ch.k, age: 0, rho: 0, stub: Infinity }), deco: true });
    return !deco;
  }

  /**
   * Square jamb: a bar along the jamb cross-section from face to face that the
   * strand ends attach to. Where it newly appears over existing construction it
   * grows from the strand ends by at most the per-layer overhang budget.
   */
  function barMotif(terms: Term[], g: BoundGeom, iv: Interval) {
    if (terms.length === 0) return;
    void iv;
    const sorted = [...terms].sort((x, y) => x.t - y.t);
    const tlo = ch.center - spec.h;
    const thi = ch.center + spec.h;
    const ts = sorted.map((x) => Math.max(tlo, Math.min(thi, x.t)));
    // persisted coverage of the bar
    const ovh = mat.maxOverhang;
    const budget = ovh * 0.95;
    const w = chainToWall(ch, g.start ? g.s + 1e-6 : g.s - 1e-6);
    const part = ch.parts.find((q) => q.wallId === w.wallId)!;
    const key = `${w.wallId}|${g.start !== part.reversed ? 'a' : 'b'}|${g.b.kind}|${g.b.id ?? ''}`;
    const prev = ctx.prevMotifs.get(key);
    const moved = prev ? Math.abs(prev.sRef * ch.k - w.s) : Infinity;
    let raw: [number, number][];
    if (ctx.arch.index === 0) raw = [[tlo, thi]];
    else {
      raw = ts.map((t) => [t - budget, t + budget] as [number, number]);
      if (prev?.cov && moved <= budget) {
        const grow = Math.sqrt(Math.max(0, budget * budget - moved * moved));
        for (const [a, e] of prev.cov) raw.push([a - grow, e + grow]);
      }
    }
    raw = raw.map(([a, e]) => [Math.max(tlo, a), Math.min(thi, e)] as [number, number]).filter(([a, e]) => e > a).sort((x, y) => x[0] - y[0]);
    const covered: [number, number][] = [];
    for (const [a, e] of raw) {
      const last = covered[covered.length - 1];
      if (last && a <= last[1] + 1e-9) last[1] = Math.max(last[1], e);
      else covered.push([a, e]);
    }
    const closed = covered.length === 1 && covered[0][0] <= tlo + 1e-9 && covered[0][1] >= thi - 1e-9;
    ctx.motifs.set(key, { sRef: w.s / ch.k, age: (prev?.age ?? -1) + 1, rho: 0, stub: closed ? Infinity : 0, cov: covered });
    if (!closed && !ctx.notes.includes(`progressive:${w.wallId}`)) ctx.notes.push(`progressive:${w.wallId}`);
    const sTip = sorted[0].s;
    for (const [a, e] of covered) {
      const cuts = [a, ...ts.filter((t) => t > a + 1e-9 && t < e - 1e-9), e];
      for (let i = 0; i + 1 < cuts.length; i++) {
        if (cuts[i + 1] - cuts[i] < 1e-6) continue;
        const pts = [mapST(C, sTip, cuts[i]), mapST(C, sTip, cuts[i + 1])];
        sorted.forEach((x) => {
          if (Math.abs(x.t - cuts[i]) < 1e-9) pts[0] = x.p;
          if (Math.abs(x.t - cuts[i + 1]) < 1e-9) pts[1] = x.p;
        });
        addBead(pts, 'cap');
      }
    }
  }

  function boundMotif(terms: Term[], g: BoundGeom) {
    if (terms.length === 0) return;
    const sorted = [...terms].sort((x, y) => x.t - y.t);
    const n = sorted.length;
    const bd = g.b;
    if (bd.kind === 'junction') {
      // outer terminals connect to the edge (spliced / connected across walls); inner capped
      const outer: [Term, 'R' | 'L', number][] = [
        [sorted[0], 'R', ch.center - spec.h],
        [sorted[n - 1], 'L', ch.center + spec.h],
      ];
      if (n === 1) outer.pop();
      for (const [tm, side, tLat] of outer) {
        const E = edgePoint(g, tLat);
        const pts = connector(tm.p, tm.d, E, g.out, 16);
        const bead = addBead(pts, 'connector');
        if (bead) registerTerminal(g, side, E, bead.id, 1);
      }
      capNested(sorted.slice(1, n - 1), g, 1, 'rounded');
      return;
    }
    capNested(sorted, g, 0, roundEnd(g) ? 'rounded' : sys.endStyle);
  }

  /** Free end whose wall has a rounded architectural end shape. */
  function roundEnd(g: BoundGeom): boolean {
    if (g.b.kind !== 'free') return false;
    const w = ctx.arch.walls.get(chainToWall(ch, g.start ? g.s + 1e-6 : g.s - 1e-6).wallId)?.wall;
    return w?.endShape === 'round';
  }

  /** Nested caps at a bound, built in host (u, v) so they follow the host's curvature. */
  function capNested(sorted: Term[], g: BoundGeom, level0: number, outerStyle: EndStyle) {
    const n = sorted.length;
    const dir = g.start ? -1 : 1;
    const draw = (inset: number, fn: (uv: (x: Term) => { u: number; v: number; du: number; dv: number }) => { u: number; v: number }[], ends: Term[]) => {
      const sTip = g.start ? g.inner + inset : g.inner - inset;
      const uv = (x: Term) => ({ u: (x.s - sTip) * dir, v: x.t, du: x.ds * dir, dv: x.dt });
      const pts = fn(uv).map((q) => mapST(C, sTip + q.u * dir, q.v));
      pts[0] = ends[0].p;
      if (ends.length > 1) pts[pts.length - 1] = ends[1].p;
      addBead(pts, 'cap');
    };
    for (let i = 0; i < Math.floor(n / 2); i++) {
      const A = sorted[i];
      const B = sorted[n - 1 - i];
      draw(b / 2 + (level0 + i) * b, (uv) => capPairUV(uv(A), uv(B), i === 0 ? outerStyle : 'rounded', b), [A, B]);
    }
    if (n % 2 === 1) {
      const M = sorted[Math.floor(n / 2)];
      draw(b / 2 + (level0 + Math.floor(n / 2)) * b, (uv) => earUV(uv(M), b, ch.center), [M]);
    }
  }
}

interface CapPlan {
  pairs: { a: number; c: number; level: number; flat?: boolean }[];
  open: number[];
  dangling: number[];
}

/**
 * Lane end plan. Junction ends keep the two outer lanes open (spliced into the
 * neighbour) and cap inner lanes concentrically. Free ends: serpentine pairs,
 * with an outer frame at the start end for an even lane count, so Parallel
 * Walls print as one continuous loop (or one open serpentine for odd counts).
 */
function capPlan(N: number, junction: boolean, endKind: 'A' | 'B'): CapPlan {
  if (N <= 1) return { pairs: [], open: junction && N === 1 ? [0] : [], dangling: junction ? [] : [0] };
  if (junction) {
    // inner lanes capped concentrically inside the open outer pair
    const pairs: CapPlan['pairs'] = [];
    for (let i = 1; i < N - 1 - i; i++) pairs.push({ a: i, c: N - 1 - i, level: i });
    const dangling = N % 2 === 1 && N >= 3 ? [(N - 1) / 2] : [];
    return { pairs, open: [0, N - 1], dangling };
  }
  if (N === 2) return { pairs: [{ a: 0, c: 1, level: 0 }], open: [], dangling: [] };
  const pairs: CapPlan['pairs'] = [];
  const dangling: number[] = [];
  if (endKind === 'A') {
    for (let i = 0; i + 1 < N; i += 2) pairs.push({ a: i, c: i + 1, level: 0 });
    if (N % 2 === 1) dangling.push(N - 1);
  } else {
    if (N % 2 === 0) {
      pairs.push({ a: 0, c: N - 1, level: 0, flat: true });
      for (let i = 1; i + 1 < N - 1; i += 2) pairs.push({ a: i, c: i + 1, level: 1 });
    } else {
      for (let i = 1; i + 1 < N; i += 2) pairs.push({ a: i, c: i + 1, level: 0 });
      dangling.push(0);
    }
  }
  return { pairs, open: [], dangling };
}

/**
 * Extend or trim a polyline end so it terminates on the edge line through
 * e1,e2. `outward` points out of the territory at that end.
 */
export function fitEnd(pts: Vec[], atStart: boolean, e1: Vec, e2: Vec, outward: Vec, maxExtend = 50): Vec[] {
  if (pts.length < 2) return pts;
  const ed = sub(e2, e1);
  if (Math.hypot(ed.x, ed.y) < 1e-9) return pts;
  const arr = atStart ? [...pts] : [...pts].reverse();
  // signed distance: positive inside (opposite to `outward`)
  let nIn = norm({ x: -ed.y, y: ed.x });
  if (dot(nIn, outward) > 0) nIn = mul(nIn, -1);
  const side = (q: Vec) => dot(sub(q, e1), nIn);
  let k = 0;
  while (k < arr.length - 1 && side(arr[k]) < -1e-9) k++;
  if (k > 0) {
    const X = lineIntersect(arr[k - 1], sub(arr[k], arr[k - 1]), e1, ed);
    const rest = arr.slice(k);
    const res = X ? [X.p, ...rest] : rest;
    return atStart ? res : res.reverse();
  }
  const d = sub(arr[0], arr[1]);
  const X = lineIntersect(arr[0], d, e1, ed);
  if (X && X.t > 1e-9 && X.t * Math.hypot(d.x, d.y) < maxExtend) {
    const res = [X.p, ...arr];
    return atStart ? res : res.reverse();
  }
  return pts;
}
