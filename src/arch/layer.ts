import type { Project, Wall, Transform2, Opening } from '../model/types';
import { BASE } from '../model/types';
import type { HostCurve } from '../geom/curve';
import { shapeToCurve, transformCurve, project, frameAt, pointAt } from '../geom/curve';
import { Vec, add, sub, mul, rot, perp, lineIntersect, dist, norm, angleOf, angleBetween } from '../geom/vec';
import { wallsInState, openingsInState, trimsInState } from './states';
import { findJunctions, findCrossings, Junction, Crossing, JOIN_TOL, crossingKey } from './topology';
import { openingHalfWidth, cutTop } from './profiles';
import type { JoinStyle } from '../geom/offset';


// ---------------------------------------------------------------------------
// Layers, sections and transforms

export function totalHeight(p: Project): number {
  return p.assembly.sections.reduce((a, s) => a + Math.max(0, s.height), 0);
}

export function layerCount(p: Project): number {
  const lh = p.assembly.layerHeight;
  if (!(lh > 0)) return 0;
  return Math.max(0, Math.floor(totalHeight(p) / lh + 1e-9));
}

export function layerMid(p: Project, i: number): number {
  return (i + 0.5) * p.assembly.layerHeight;
}

export interface SectionAt {
  index: number;
  stateId: string;
  xf: Transform2;
}

const ID: Transform2 = { dx: 0, dy: 0, rot: 0, scale: 1 };

function lerpXf(a: Transform2, b: Transform2, f: number): Transform2 {
  return {
    dx: a.dx + (b.dx - a.dx) * f,
    dy: a.dy + (b.dy - a.dy) * f,
    rot: a.rot + (b.rot - a.rot) * f,
    scale: a.scale + (b.scale - a.scale) * f,
  };
}

export function sectionAt(p: Project, z: number): SectionAt {
  const secs = p.assembly.sections;
  let z0 = 0;
  let prev = ID;
  for (let i = 0; i < secs.length; i++) {
    const h = Math.max(1e-9, secs[i].height);
    if (z < z0 + h || i === secs.length - 1) {
      const f = Math.max(0, Math.min(1, (z - z0) / h));
      return { index: i, stateId: secs[i].stateId, xf: lerpXf(prev, secs[i].end, f) };
    }
    z0 += h;
    prev = secs[i].end;
  }
  return { index: -1, stateId: BASE, xf: ID };
}

export function applyXf(p: Project, xf: Transform2): (q: Vec) => Vec {
  const c = p.assembly.center;
  const a = (xf.rot * Math.PI) / 180;
  return (q: Vec) => add(add(c, { x: xf.dx, y: xf.dy }), rot(mul(sub(q, c), xf.scale), a));
}

// ---------------------------------------------------------------------------
// Reference curve cache

export class CurveCache {
  private map = new Map<string, { key: string; curve: HostCurve }>();
  get(w: Wall): HostCurve {
    const key = JSON.stringify(w.shape);
    const hit = this.map.get(w.id);
    if (hit && hit.key === key) return hit.curve;
    const curve = shapeToCurve(w.shape);
    this.map.set(w.id, { key, curve });
    return curve;
  }
}

export const globalCurves = new CurveCache();

/** Reference curves for a set of walls. */
export function refCurves(walls: Wall[], cache = globalCurves): Map<string, HostCurve> {
  const m = new Map<string, HostCurve>();
  for (const w of walls) m.set(w.id, cache.get(w));
  return m;
}

// ---------------------------------------------------------------------------
// Per-layer architecture

export type BoundKind = 'free' | 'jamb' | 'cut' | 'trim' | 'junction';

export interface JunctionEndInfo {
  key: string;
  /** T: the wall this end butts into */
  host?: { wallId: string; s: number; side: 1 | -1 };
  /** neighbouring ending arms (chain orientation): connect terminals across */
  leftNeighbor?: { wallId: string; role: 'start' | 'end' };
  rightNeighbor?: { wallId: string; role: 'start' | 'end' };
  treatment: JoinStyle;
}

export interface Bound {
  kind: BoundKind;
  id?: string;
  /** end edge in world: points on the right (t<0) and left (t>0) faces (chain orientation) */
  pR: Vec;
  pL: Vec;
  junction?: JunctionEndInfo;
}

export interface Interval {
  s0: number;
  s1: number;
  /** full closed loop, no bounds */
  loop: boolean;
  b0: Bound | null;
  b1: Bound | null;
}

export interface WallLayer {
  wall: Wall;
  ref: HostCurve;
  world: HostCurve;
  k: number;
  width: number;
  /** offset of territory centre from host (left positive), world */
  center: number;
  removals: { s0: number; s1: number; kind: 'jamb' | 'cut' | 'trim'; id: string }[];
  /** territory intervals along the wall's own world curve */
  intervals: Interval[];
}

export interface ChainPart {
  wallId: string;
  reversed: boolean;
  /** chain arc length where this part begins */
  off: number;
  len: number;
}

export interface Chain {
  id: string;
  parts: ChainPart[];
  curve: HostCurve;
  closed: boolean;
  systemId: string;
  kind: Wall['kind'];
  width: number;
  center: number;
  k: number;
  intervals: Interval[];
  joinAt: (s: number) => JoinStyle;
}

export interface RealizedJunction {
  key: string;
  point: Vec;
  members: { wallId: string; role: 'start' | 'end' | 'through'; s: number }[];
}

export interface LayerArch {
  index: number;
  z: number;
  zBottom: number;
  zTop: number;
  section: SectionAt;
  walls: Map<string, WallLayer>;
  junctions: RealizedJunction[];
  crossings: Crossing[];
  chains: Chain[];
}

export interface TopologyCache {
  byState: Map<string, { key: string; junctions: Junction[]; crossings: Crossing[] }>;
}

export function newTopologyCache(): TopologyCache {
  return { byState: new Map() };
}

/** Junctions/crossings of a state (design coordinates; invariant under the global transform). */
export function stateTopology(p: Project, stateId: string, cache?: TopologyCache, curves = globalCurves) {
  const walls = wallsInState(p, stateId);
  const key = JSON.stringify(walls.map((w) => [w.id, w.shape]));
  const hit = cache?.byState.get(stateId);
  if (hit && hit.key === key) return hit;
  const rc = refCurves(walls, curves);
  const junctions = findJunctions(walls, rc);
  const crossings = findCrossings(walls, rc, junctions);
  const res = { key, junctions, crossings };
  cache?.byState.set(stateId, res);
  return res;
}

export function wallWidth(p: Project, w: Wall, k: number): number {
  const b = p.material.beadWidth;
  if (w.kind === 'thin') {
    const closed = w.shape.type !== 'path' || w.shape.closed;
    return closed ? b : 2 * b - p.material.parallelOverlap;
  }
  return p.assembly.scaleMode === 'scale-construction' ? w.thickness * k : w.thickness;
}

export function wallCenterOffset(w: Wall, width: number): number {
  if (w.kind === 'thin') return 0;
  if (w.alignment === 'left') return width / 2;
  if (w.alignment === 'right') return -width / 2;
  return 0;
}

interface Removal {
  s0: number;
  s1: number;
  kind: 'jamb' | 'cut' | 'trim';
  id: string;
}

function openingRemoval(p: Project, o: Opening, wl: { ref: HostCurve; world: HostCurve; k: number }, z: number): Removal | null {
  const hw = openingHalfWidth(o, z - o.sill);
  if (hw === null || hw <= 1e-6) return null;
  let sc: number;
  let half: number;
  if (o.transform === 'follow') {
    sc = o.s * wl.k;
    half = hw * wl.k;
  } else {
    const at = sectionAt(p, o.sill);
    const f = applyXf(p, at.xf);
    const anchor = f(pointAt(wl.ref, o.s));
    const guess = o.s * wl.k;
    sc = project(wl.world, anchor, guess, o.width * 2 * Math.max(1, wl.k) + 24).s;
    half = hw * at.xf.scale;
  }
  return { s0: sc - half, s1: sc + half, kind: 'jamb', id: o.id };
}

function cutRemovals(p: Project, w: Wall, ref: HostCurve, k: number, z: number): Removal[] {
  const cuts = p.topCuts.filter((c) => c.wallIds.includes(w.id));
  if (cuts.length === 0) return [];
  const step = 0.25;
  const L = ref.length;
  const n = Math.max(2, Math.ceil(L / step));
  const top = (u: number) => {
    const q = pointAt(ref, u);
    let best = Infinity;
    let id = '';
    for (const c of cuts) {
      const zt = cutTop(c, q);
      if (zt < best) {
        best = zt;
        id = c.id;
      }
    }
    return { zt: best, id };
  };
  const out: Removal[] = [];
  let prevU = 0;
  let prev = top(0);
  let startU: number | null = prev.zt < z ? 0 : null;
  let startId = prev.id;
  for (let i = 1; i <= n; i++) {
    const u = (L * i) / n;
    const cur = top(u);
    const wasOut = prev.zt < z;
    const isOut = cur.zt < z;
    if (wasOut !== isOut) {
      // refine crossing by bisection
      let a = prevU;
      let b = u;
      for (let it = 0; it < 30; it++) {
        const m = (a + b) / 2;
        if (top(m).zt < z === wasOut) a = m;
        else b = m;
      }
      const x = (a + b) / 2;
      if (isOut) {
        startU = x;
        startId = cur.id;
      } else if (startU !== null) {
        out.push({ s0: startU * k, s1: x * k, kind: 'cut', id: startId });
        startU = null;
      }
    }
    prev = cur;
    prevU = u;
  }
  if (startU !== null) out.push({ s0: startU * k, s1: L * k + (ref.closed ? 0 : 1e-6), kind: 'cut', id: startId });
  return out;
}

/** Merge removals (sorted, overlapping merged; closed curves normalized to start in [0,L)). */
function mergeRemovals(rs: Removal[], L: number, closed: boolean): Removal[] {
  let list = rs.map((r) => ({ ...r }));
  if (closed) {
    list = list.map((r) => {
      const span = Math.min(L, r.s1 - r.s0);
      const s0 = ((r.s0 % L) + L) % L;
      return { ...r, s0, s1: s0 + span };
    });
  } else {
    list = list.map((r) => ({ ...r, s0: Math.max(0, r.s0), s1: Math.min(L, r.s1) })).filter((r) => r.s1 > r.s0);
  }
  list.sort((a, b) => a.s0 - b.s0);
  const out: Removal[] = [];
  for (const r of list) {
    const last = out[out.length - 1];
    if (last && r.s0 <= last.s1 + 1e-9) {
      if (r.s1 > last.s1) last.s1 = r.s1;
    } else out.push({ ...r });
  }
  if (closed && out.length > 1) {
    const last = out[out.length - 1];
    const first = out[0];
    if (last.s1 >= first.s0 + L - 1e-9) {
      first.s0 = last.s0 - L;
      first.s1 = Math.max(first.s1, last.s1 - L);
      out.pop();
    }
  }
  return out;
}

function crossSection(c: HostCurve, s: number, center: number, width: number): { pR: Vec; pL: Vec } {
  const f = frameAt(c, s);
  return {
    pR: add(f.p, mul(f.n, center - width / 2)),
    pL: add(f.p, mul(f.n, center + width / 2)),
  };
}

function wallIntervals(c: HostCurve, removals: Removal[], center: number, width: number, minLen: number): Interval[] {
  const L = c.length;
  const bound = (kind: BoundKind, s: number, id?: string): Bound => ({ kind, id, ...crossSection(c, s, center, width) });
  if (removals.length === 0) {
    if (c.closed) return [{ s0: 0, s1: L, loop: true, b0: null, b1: null }];
    return [{ s0: 0, s1: L, loop: false, b0: bound('free', 0), b1: bound('free', L) }];
  }
  const out: Interval[] = [];
  if (c.closed) {
    for (let i = 0; i < removals.length; i++) {
      const a = removals[i];
      const b = removals[(i + 1) % removals.length];
      const s0 = a.s1;
      let s1 = b.s0 + (i + 1 === removals.length ? L : 0);
      if (s1 - s0 >= minLen) out.push({ s0, s1, loop: false, b0: bound(a.kind, s0, a.id), b1: bound(b.kind, s1, b.id) });
    }
    return out;
  }
  let cur = 0;
  let curB: Bound = bound('free', 0);
  for (const r of removals) {
    if (r.s0 - cur >= minLen) out.push({ s0: cur, s1: r.s0, loop: false, b0: curB, b1: bound(r.kind, r.s0, r.id) });
    cur = r.s1;
    curB = bound(r.kind, r.s1, r.id);
  }
  if (L - cur >= minLen) out.push({ s0: cur, s1: L, loop: false, b0: curB, b1: bound('free', L) });
  return out;
}

function inRemoval(rs: Removal[], s: number, L: number, closed: boolean): boolean {
  for (const r of rs) {
    if (s >= r.s0 - 1e-6 && s <= r.s1 + 1e-6) return true;
    if (closed && s + L >= r.s0 && s + L <= r.s1) return true;
    if (closed && s - L >= r.s0 && s - L <= r.s1) return true;
  }
  return false;
}

interface Arm {
  wallId: string;
  role: 'start' | 'end' | 'through+' | 'through-';
  d: Vec;
  al: number; // distance to arm-left face
  ar: number; // distance to arm-right face
  ang: number;
}

export interface LayerOverride {
  /** evaluate this layout state (Designer view) */
  stateId: string;
  /** ignore Assembly transforms */
  identity: boolean;
}

export function evaluateLayer(p: Project, index: number, topo?: TopologyCache, curves = globalCurves, override?: LayerOverride): LayerArch {
  const lh = p.assembly.layerHeight;
  const z = layerMid(p, index);
  const sec0 = sectionAt(p, z);
  const section = override ? { index: sec0.index, stateId: override.stateId, xf: override.identity ? ID : sec0.xf } : sec0;
  const xf = section.xf;
  const k = xf.scale;
  const f = applyXf(p, xf);
  const rotRad = (xf.rot * Math.PI) / 180;
  const stateWalls = wallsInState(p, section.stateId);
  const openings = openingsInState(p, section.stateId);
  const trims = trimsInState(p, section.stateId);
  const minLen = p.material.beadWidth * 0.5;

  const walls = new Map<string, WallLayer>();
  const rawRemovals = new Map<string, Removal[]>();
  for (const w of stateWalls) {
    const ref = curves.get(w);
    if (ref.length < 1e-6) continue;
    const world = transformCurve(ref, f, rotRad, k);
    const width = wallWidth(p, w, k);
    const center = wallCenterOffset(w, width);
    const wl0 = { ref, world, k };
    const rs: Removal[] = [];
    for (const o of openings) {
      if (o.hostId !== w.id) continue;
      const r = openingRemoval(p, o, wl0, z);
      if (r) rs.push(r);
    }
    for (const t of trims) {
      if (t.wallId !== w.id) continue;
      rs.push({ s0: Math.min(t.s0, t.s1) * k, s1: Math.max(t.s0, t.s1) * k, kind: 'trim', id: t.id });
    }
    rs.push(...cutRemovals(p, w, ref, k, z));
    const merged = mergeRemovals(rs, world.length, world.closed);
    rawRemovals.set(w.id, merged);
    walls.set(w.id, {
      wall: w,
      ref,
      world,
      k,
      width,
      center,
      removals: merged,
      intervals: wallIntervals(world, merged, center, width, minLen),
    });
  }

  // ---- junction realization
  const topoState = stateTopology(p, section.stateId, topo, curves);
  const junctions: RealizedJunction[] = [];
  for (const j of topoState.junctions) {
    const present = j.members.filter((m) => {
      const wl = walls.get(m.wallId);
      if (!wl) return false;
      const s = m.s * k;
      const rs = rawRemovals.get(m.wallId)!;
      if (m.role === 'through') return !inRemoval(rs, s, wl.world.length, wl.world.closed);
      // an end participates only while territory reaches the end
      return wl.intervals.some((iv) => (m.role === 'start' ? iv.s0 <= 1e-6 : iv.s1 >= wl.world.length - 1e-6));
    });
    const ends = present.filter((m) => m.role !== 'through');
    if (present.length >= 2 && ends.length >= 1) {
      junctions.push({ key: j.key, point: f(j.point), members: present.map((m) => ({ ...m, s: m.s * k })) });
    }
  }

  // ---- arms and end edges at realized junctions
  for (const j of junctions) {
    const arms: Arm[] = [];
    for (const m of j.members) {
      const wl = walls.get(m.wallId)!;
      const fr = frameAt(wl.world, m.s);
      const tL = wl.center + wl.width / 2;
      const tR = wl.center - wl.width / 2;
      const fwd = { al: tL, ar: -tR };
      const back = { al: -tR, ar: tL };
      if (m.role === 'start' || m.role === 'through') arms.push({ wallId: m.wallId, role: m.role === 'start' ? 'start' : 'through+', d: fr.t, ...fwd, ang: angleOf(fr.t) });
      if (m.role === 'end' || m.role === 'through') {
        const d = { x: -fr.t.x, y: -fr.t.y };
        arms.push({ wallId: m.wallId, role: m.role === 'end' ? 'end' : 'through-', d, ...back, ang: angleOf(d) });
      }
    }
    arms.sort((a, b) => a.ang - b.ang);
    const J = j.point;
    const faceL = (a: Arm) => ({ p: add(J, mul(perp(a.d), a.al)), d: a.d });
    const faceR = (a: Arm) => ({ p: add(J, mul(perp(a.d), -a.ar)), d: a.d });
    const hostMember = j.members.find((m) => m.role === 'through');
    const treatment: JoinStyle = (p.junctions[j.key]?.treatment as JoinStyle) ?? 'miter';
    arms.forEach((a, i) => {
      if (a.role === 'through+' || a.role === 'through-') return;
      const next = arms[(i + 1) % arms.length];
      const prev = arms[(i - 1 + arms.length) % arms.length];
      const hit = (A: { p: Vec; d: Vec }, B: { p: Vec; d: Vec }, other: Arm, fallback: Vec) => {
        const X = lineIntersect(A.p, A.d, B.p, B.d);
        // very shallow meetings (< 25°, reported as an architectural issue) put the face
        // intersection far away: keep the end local instead
        if (!X || Math.abs(X.t) > 2.5 * Math.max(a.al + a.ar, other.al + other.ar, 1)) return fallback;
        return X.p;
      };
      const armL = hit(faceL(a), faceR(next), next, faceL(a).p);
      const armR = hit(faceR(a), faceL(prev), prev, faceR(a).p);
      const wl = walls.get(a.wallId)!;
      const info: JunctionEndInfo = { key: j.key, treatment };
      if (hostMember && hostMember.wallId !== a.wallId) {
        const hw = walls.get(hostMember.wallId)!;
        const hf = frameAt(hw.world, hostMember.s);
        const side = (a.d.x * hf.n.x + a.d.y * hf.n.y) >= 0 ? 1 : -1;
        info.host = { wallId: hostMember.wallId, s: hostMember.s, side };
      } else {
        const toRef = (x: Arm) => (x.role === 'start' || x.role === 'end' ? { wallId: x.wallId, role: x.role } : undefined);
        info.leftNeighbor = toRef(next);
        info.rightNeighbor = toRef(prev);
      }
      // assign to the wall interval touching this end (wall orientation)
      for (const iv of wl.intervals) {
        if (a.role === 'start' && iv.s0 <= 1e-6) {
          // arm direction = +wall tangent: arm-left = wall-left
          iv.b0 = { kind: 'junction', id: j.key, pL: armL, pR: armR, junction: info };
        }
        if (a.role === 'end' && iv.s1 >= wl.world.length - 1e-6) {
          // arm direction = -wall tangent: arm-left = wall-right
          iv.b1 = {
            kind: 'junction',
            id: j.key,
            pL: armR,
            pR: armL,
            junction: { ...info, leftNeighbor: info.rightNeighbor, rightNeighbor: info.leftNeighbor },
          };
        }
      }
    });
  }

  const crossings = topoState.crossings
    .filter((c) => walls.has(c.a) && walls.has(c.b))
    .map((c) => ({ ...c, point: f(c.point), sa: c.sa * k, sb: c.sb * k }))
    .filter((c) => {
      const ra = rawRemovals.get(c.a)!;
      const rb = rawRemovals.get(c.b)!;
      return !inRemoval(ra, c.sa, walls.get(c.a)!.world.length, true) && !inRemoval(rb, c.sb, walls.get(c.b)!.world.length, true);
    });

  const chains = buildChains(p, walls, junctions);
  return { index, z, zBottom: index * lh, zTop: (index + 1) * lh, section, walls, junctions, crossings, chains };
}

// ---------------------------------------------------------------------------
// Chains: same-construction walls joined end-to-end act as one domain

function reverseCurve(c: HostCurve): HostCurve {
  const n = c.pts.length;
  const L = c.length;
  const pts = c.pts.slice().reverse();
  const tan: Vec[] = [];
  const tanIn: (Vec | null)[] = [];
  for (let i = 0; i < n; i++) {
    const src = n - 1 - i;
    // reversed outgoing tangent = -(incoming tangent of source)
    const tin = c.tanIn[src] ?? c.tan[src];
    tan.push({ x: -tin.x, y: -tin.y });
    tanIn.push(c.tanIn[src] ? { x: -c.tan[src].x, y: -c.tan[src].y } : null);
  }
  const s = c.s.map((x) => L - x).reverse();
  const corners = c.corners.map((k) => ({ s: L - k.s, i: n - 1 - k.i, angle: -k.angle })).sort((a, b) => a.s - b.s);
  return { pts, s, tan, tanIn, closed: c.closed, length: L, corners };
}

function concatCurves(parts: HostCurve[], closed: boolean): HostCurve {
  const pts: Vec[] = [];
  const tan: Vec[] = [];
  const tanIn: (Vec | null)[] = [];
  const s: number[] = [];
  const corners: { s: number; i: number; angle: number }[] = [];
  let off = 0;
  parts.forEach((c, k) => {
    for (let i = 0; i < c.pts.length; i++) {
      if (k > 0 && i === 0) {
        // joint: merge with previous last sample
        const j = pts.length - 1;
        const tinPrev = tanIn[j] ?? tan[j];
        const tout = c.tan[0];
        const ang = angleBetween(tinPrev, tout);
        tan[j] = tout;
        if (Math.abs(ang) > 1e-3) {
          tanIn[j] = tinPrev;
          corners.push({ s: s[j], i: j, angle: ang });
        }
        continue;
      }
      pts.push(c.pts[i]);
      tan.push(c.tan[i]);
      tanIn.push(c.tanIn[i]);
      s.push(c.s[i] + off);
    }
    for (const kk of c.corners) {
      if (kk.i === 0 && k > 0) continue;
      corners.push({ s: kk.s + off, i: kk.i + (pts.length - c.pts.length), angle: kk.angle });
    }
    off += c.length;
  });
  // recompute corner indices robustly by s
  const fixed = corners
    .map((kk) => {
      let best = 0;
      let bd = Infinity;
      for (let i = 0; i < s.length; i++) {
        const d = Math.abs(s[i] - kk.s);
        if (d < bd) {
          bd = d;
          best = i;
        }
      }
      return { s: s[best], i: best, angle: kk.angle };
    })
    .filter((kk, i, arr) => arr.findIndex((o) => Math.abs(o.s - kk.s) < 1e-9) === i);
  if (closed) {
    const last = pts.length - 1;
    const tinLast = tanIn[last] ?? tan[last];
    const ang = angleBetween(tinLast, tan[0]);
    if (Math.abs(ang) > 1e-3 && !fixed.some((kk) => kk.i === 0)) {
      tanIn[0] = tinLast;
      fixed.push({ s: 0, i: 0, angle: ang });
    }
    pts[last] = { ...pts[0] };
  }
  fixed.sort((a, b) => a.s - b.s);
  return { pts, s, tan, tanIn, closed, length: s[s.length - 1], corners: fixed };
}

function buildChains(p: Project, walls: Map<string, WallLayer>, junctions: RealizedJunction[]): Chain[] {
  type EndKey = string; // wallId:role
  const link = new Map<EndKey, { wallId: string; role: 'start' | 'end'; key: string }>();
  for (const j of junctions) {
    if (j.members.length !== 2 || j.members.some((m) => m.role === 'through')) continue;
    const [a, b] = j.members as { wallId: string; role: 'start' | 'end'; s: number }[];
    const A = walls.get(a.wallId)!;
    const B = walls.get(b.wallId)!;
    if (A.wall.systemId !== B.wall.systemId || A.wall.kind !== B.wall.kind) continue;
    if (Math.abs(A.width - B.width) > 1e-6) continue;
    // centre offsets must agree in a consistent chain orientation
    const sameDir = a.role !== b.role; // end→start keeps orientation
    const cB = sameDir ? B.center : -B.center;
    if (Math.abs(A.center - cB) > 1e-6) continue;
    if (a.wallId === b.wallId && a.role === b.role) continue;
    link.set(`${a.wallId}:${a.role}`, { wallId: b.wallId, role: b.role, key: j.key });
    link.set(`${b.wallId}:${b.role}`, { wallId: a.wallId, role: a.role, key: j.key });
  }
  const visited = new Set<string>();
  const chains: Chain[] = [];
  const ordered = [...walls.values()];
  for (const wl of ordered) {
    if (visited.has(wl.wall.id)) continue;
    if (wl.world.closed) {
      visited.add(wl.wall.id);
      chains.push(makeChain(p, walls, [{ wallId: wl.wall.id, reversed: false }], true, []));
      continue;
    }
    // walk backwards to the chain start
    let cur = { wallId: wl.wall.id, reversed: false };
    const seen = new Set<string>([cur.wallId]);
    let closed = false;
    for (;;) {
      const entryRole = cur.reversed ? 'end' : 'start';
      const l = link.get(`${cur.wallId}:${entryRole}`);
      if (!l) break;
      if (seen.has(l.wallId)) {
        closed = true;
        break;
      }
      // previous wall exits via l.role: if it exits via its end, it is forward
      cur = { wallId: l.wallId, reversed: l.role === 'start' };
      seen.add(cur.wallId);
    }
    const parts: { wallId: string; reversed: boolean }[] = [cur];
    const jointKeys: string[] = [];
    const inChain = new Set([cur.wallId]);
    for (;;) {
      const last = parts[parts.length - 1];
      const exitRole = last.reversed ? 'start' : 'end';
      const l = link.get(`${last.wallId}:${exitRole}`);
      if (!l) break;
      if (inChain.has(l.wallId)) {
        if (l.wallId === parts[0].wallId) {
          closed = true;
          jointKeys.push(l.key);
        }
        break;
      }
      jointKeys.push(l.key);
      parts.push({ wallId: l.wallId, reversed: l.role === 'end' });
      inChain.add(l.wallId);
    }
    if (!closed) closed = false;
    parts.forEach((q) => visited.add(q.wallId));
    chains.push(makeChain(p, walls, parts, closed, jointKeys));
  }
  return chains;
}

function makeChain(
  p: Project,
  walls: Map<string, WallLayer>,
  parts: { wallId: string; reversed: boolean }[],
  closed: boolean,
  jointKeys: string[],
): Chain {
  const curves = parts.map((q) => {
    const c = walls.get(q.wallId)!.world;
    return q.reversed ? reverseCurve(c) : c;
  });
  const single = parts.length === 1;
  const curve = single ? curves[0] : concatCurves(curves, closed);
  const first = walls.get(parts[0].wallId)!;
  const center = parts[0].reversed ? -first.center : first.center;
  let off = 0;
  const cps: ChainPart[] = parts.map((q, i) => {
    const len = curves[i].length;
    const cp = { wallId: q.wallId, reversed: q.reversed, off, len };
    off += len;
    return cp;
  });
  // map wall intervals to chain coordinates
  type Iv = Interval & { joint0?: boolean; joint1?: boolean };
  const ivs: Iv[] = [];
  const flip = (b: Bound | null): Bound | null =>
    b ? { ...b, pL: b.pR, pR: b.pL, junction: b.junction ? { ...b.junction, leftNeighbor: b.junction.rightNeighbor, rightNeighbor: b.junction.leftNeighbor } : undefined } : null;
  cps.forEach((cp, i) => {
    const wl = walls.get(cp.wallId)!;
    const L = wl.world.length;
    for (const iv of wl.intervals) {
      let s0 = iv.s0;
      let s1 = iv.s1;
      let b0 = iv.b0;
      let b1 = iv.b1;
      if (cp.reversed) {
        [s0, s1] = [L - iv.s1, L - iv.s0];
        [b0, b1] = [flip(iv.b1), flip(iv.b0)];
      }
      const startsAtJoint = !single && s0 <= 1e-6 && (i > 0 || closed);
      const endsAtJoint = !single && s1 >= L - 1e-6 && (i < cps.length - 1 || closed);
      ivs.push({ s0: s0 + cp.off, s1: s1 + cp.off, loop: iv.loop, b0, b1, joint0: startsAtJoint, joint1: endsAtJoint });
    }
  });
  // merge across joints
  const merged: Iv[] = [];
  for (const iv of ivs) {
    const last = merged[merged.length - 1];
    if (last && last.joint1 && iv.joint0 && Math.abs(last.s1 - iv.s0) < 1e-6) {
      last.s1 = iv.s1;
      last.b1 = iv.b1;
      last.joint1 = iv.joint1;
    } else merged.push({ ...iv });
  }
  const total = off;
  if (closed && merged.length > 1) {
    const last = merged[merged.length - 1];
    const firstIv = merged[0];
    if (last.joint1 && firstIv.joint0 && Math.abs(last.s1 - total) < 1e-6 && firstIv.s0 < 1e-6) {
      firstIv.s0 = last.s0 - total;
      firstIv.b0 = last.b0;
      merged.pop();
      // keep s0 in [0, L)
      firstIv.s0 += total;
      firstIv.s1 += total;
    }
  }
  if (closed && !single && merged.length === 1 && merged[0].joint0 && merged[0].joint1 && merged[0].s1 - merged[0].s0 >= total - 1e-6) {
    merged[0] = { s0: 0, s1: total, loop: true, b0: null, b1: null };
  }
  const intervals: Interval[] = merged.map(({ s0, s1, loop, b0, b1 }) => ({ s0, s1, loop, b0, b1 }));
  // join style per corner
  const jointS = cps.slice(1).map((cp) => cp.off);
  if (closed && !single) jointS.push(0);
  const joinAt = (s: number): JoinStyle => {
    const sw = ((s % total) + total) % total;
    for (let i = 0; i < jointS.length; i++) {
      if (Math.abs(jointS[i] - sw) < 1e-6 || Math.abs(jointS[i] - sw - total) < 1e-6) {
        const key = jointKeys[i];
        const t = key ? p.junctions[key]?.treatment : undefined;
        if (t) return t;
        const cp = cps[i + 1] ?? cps[0];
        return walls.get(cp.wallId)!.wall.cornerStyle;
      }
    }
    const cp = cps.find((c) => sw >= c.off - 1e-9 && sw <= c.off + c.len + 1e-9) ?? cps[0];
    return walls.get(cp.wallId)!.wall.cornerStyle;
  };
  return {
    id: parts.map((q) => q.wallId).join('+'),
    parts: cps,
    curve,
    closed,
    systemId: first.wall.systemId,
    kind: first.wall.kind,
    width: first.width,
    center,
    k: first.k,
    intervals,
    joinAt,
  };
}

/** Chain s → (wall, wall-local world s). */
export function chainToWall(ch: Chain, s: number): { wallId: string; s: number } {
  const L = ch.curve.length;
  const sw = ch.closed ? ((s % L) + L) % L : Math.max(0, Math.min(L, s));
  for (const cp of ch.parts) {
    if (sw <= cp.off + cp.len + 1e-9) {
      const local = sw - cp.off;
      return { wallId: cp.wallId, s: cp.reversed ? cp.len - local : local };
    }
  }
  const cp = ch.parts[ch.parts.length - 1];
  return { wallId: cp.wallId, s: cp.reversed ? 0 : cp.len };
}

/** (wall, wall-local s) → chain s, or null when the wall is not in the chain. */
export function wallToChain(ch: Chain, wallId: string, s: number): number | null {
  const cp = ch.parts.find((c) => c.wallId === wallId);
  if (!cp) return null;
  return cp.off + (cp.reversed ? cp.len - s : s);
}

export { crossingKey, JOIN_TOL, dist, norm };
