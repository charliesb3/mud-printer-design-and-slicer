import type { Project } from '../model/types';
import { evaluateLayer, layerCount, newTopologyCache, CurveCache, LayerArch } from '../arch/layer';
import { generateLayer, LayerGenState } from '../construct/layerGen';
import { finalSupport } from '../construct/support';
import type { Bead, SupportFinding } from '../construct/types';
import { buildTrails, orderTrails, simplify, Run } from '../route/route';
import { envelopePieces, prelimSupport, PrelimFinding, EnvPiece, pointInRings } from '../arch/envelope';
import { validateOpening } from '../arch/openingCheck';
import { openingHalfWidth } from '../arch/profiles';
import { wallIssues } from '../arch/validity';
import { constructionHash } from './hash';
import type { Vec } from '../geom/vec';
import { mapST } from '../construct/mapping';
import { frameAt } from '../geom/curve';

export interface LayerResult {
  index: number;
  z: number;
  zBottom: number;
  stateId: string;
  beads: Bead[];
  /** routed order within the layer (print runs and intra-layer travel) */
  runs: Run[];
  anchors: { chainId: string; s: number; j: number; id: number; born: boolean; p: Vec }[];
  notes: string[];
  unsolved: { wallIds: string[]; message: string; at: Vec }[];
  trails: number;
}

export interface GenerationResult {
  hash: string;
  layers: LayerResult[];
  findings: SupportFinding[];
  notes: string[];
  /** architectural validity problems (e.g. a wall curved tighter than its half-width) */
  issues: { wallId: string; message: string }[];
  ms: number;
}

export const ROUTE_TOL = 0.004;

/**
 * Header support zones. An explicit header (lintel) is placed where the opening
 * stops self-supporting — the first layer whose jamb step exceeds Maximum
 * Overhang (for a flat top: the top itself) — and supports the opening span
 * from there to just above the opening's top.
 */
function headerZones(p: Project, arch: LayerArch): Vec[][][] {
  const zones: Vec[][][] = [];
  const lh = p.assembly.layerHeight;
  for (const o of p.openings) {
    if (!o.header) continue;
    const top = o.sill + o.height;
    const zh = headerStart(p, o);
    if (!(arch.zTop > zh - 1e-9 && arch.zBottom < top + lh * 1.5)) continue;
    const wl = arch.walls.get(o.hostId);
    if (!wl) continue;
    const half = (o.width * wl.k) / 2 + p.material.beadWidth;
    const sc = o.s * wl.k;
    const pts: Vec[] = [];
    const w2 = wl.width / 2 + p.material.beadWidth;
    const n = 16;
    for (let i = 0; i <= n; i++) pts.push(mapST(wl.world, sc - half + (2 * half * i) / n, wl.center - w2));
    for (let i = n; i >= 0; i--) pts.push(mapST(wl.world, sc - half + (2 * half * i) / n, wl.center + w2));
    pts.push(pts[0]);
    zones.push([pts]);
  }
  void frameAt;
  return zones;
}

/** Height where a headed opening stops self-supporting (header bearing level). */
function headerStart(p: Project, o: Project['openings'][number]): number {
  const lh = p.assembly.layerHeight;
  const top = o.sill + o.height;
  let prev = 0;
  for (let z = o.sill + lh / 2; z < top + lh; z += lh) {
    const hw = openingHalfWidth(o, z - o.sill) ?? 0;
    if (prev - hw > p.material.maxOverhang + 1e-9) return z - lh / 2;
    prev = hw;
  }
  return top;
}

export function generate(p: Project, onProgress?: (done: number, total: number) => void): GenerationResult {
  const t0 = Date.now();
  const N = layerCount(p);
  const topo = newTopologyCache();
  const curves = new CurveCache();
  const layers: LayerResult[] = [];
  const findings: SupportFinding[] = [];
  const notes = new Set<string>();
  let state: LayerGenState | null = null;
  let prevBeads: Bead[] | null = null;
  const dynamicEnds = dynamicWallEnds(p, N, topo, curves);
  let seam: Vec = p.routing.start ?? { x: 0, y: 0 };
  const progressive = new Map<string, [number, number]>();
  for (let i = 0; i < N; i++) {
    const arch = evaluateLayer(p, i, topo, curves);
    const g = generateLayer(p, arch, state, dynamicEnds);
    state = g.state;
    g.notes.forEach((n) => notes.add(n));
    const f = finalSupport(prevBeads, g.beads, i, arch.z, p.material, headerZones(p, arch));
    findings.push(...f);
    const trails = buildTrails(g.beads);
    const ord = orderTrails(trails, { start: seam, direction: p.routing.direction });
    // the next layer starts where this one ended (least travel); a user start point overrides
    if (!p.routing.start) seam = ord.end;
    const runs = ord.runs
      .filter((r, k) => !(k === 0 && r.kind === 'travel')) // inter-layer travel is added by the plan
      .map((r) => (r.kind === 'print' ? { ...r, pts: simplify(r.pts, ROUTE_TOL) } : r));
    const anchors: LayerResult['anchors'] = [];
    for (const ch of arch.chains) {
      for (const a of g.anchors.get(ch.id) ?? []) anchors.push({ chainId: ch.id, ...a, p: mapST(ch.curve, a.s, ch.center) });
    }
    for (const u of g.unsolved) notes.add(`Layer ${i + 1}: ${u.message}`);
    for (const w of g.progressive) {
      const r = progressive.get(w);
      progressive.set(w, r ? [r[0], i] : [i, i]);
    }
    layers.push({
      index: i,
      z: arch.z,
      zBottom: arch.zBottom,
      stateId: arch.section.stateId,
      beads: g.beads,
      runs,
      anchors,
      notes: g.notes,
      unsolved: g.unsolved,
      trails: trails.length,
    });
    prevBeads = g.beads;
    onProgress?.(i + 1, N);
  }
  for (const [w, [a, b]] of progressive) {
    const name = p.walls.find((x) => x.id === w)?.name ?? w;
    notes.add(`${name}: newly appearing end caps close progressively (stubs grow ≤ Maximum Overhang per layer) — open between layers ${a + 1}–${b + 1}.`);
  }
  return { hash: constructionHash(p), layers, findings, notes: [...notes], issues: wallIssues(p), ms: Date.now() - t0 };
}

/**
 * Architectural look-ahead: wall ends that at some layer are cut, trimmed,
 * opened into or absent. Their construction ends are square from the start, so
 * no decorative cap ever has to transform into a moving end mid-height.
 */
export function dynamicWallEnds(p: Project, N: number, topo = newTopologyCache(), curves = new CurveCache()): Set<string> {
  const out = new Set<string>();
  const seen = new Map<string, number>();
  for (let i = 0; i < N; i++) {
    const arch = evaluateLayer(p, i, topo, curves);
    for (const wl of arch.walls.values()) {
      if (wl.world.closed) continue;
      const L = wl.world.length;
      const start = wl.intervals.find((iv) => iv.s0 <= 1e-6);
      const end = wl.intervals.find((iv) => iv.s1 >= L - 1e-6);
      const a = start?.b0?.kind ?? 'gone';
      const b = end?.b1?.kind ?? 'gone';
      for (const [k, kind] of [[`${wl.wall.id}|a`, a], [`${wl.wall.id}|b`, b]] as const) {
        if (kind !== 'free' && kind !== 'junction') out.add(k);
        seen.set(k, (seen.get(k) ?? 0) + 1);
      }
    }
  }
  return out;
}

export interface PrelimResult {
  issues: { wallId: string; message: string }[];
  findings: PrelimFinding[];
  openings: { id: string; valid: boolean; hint: string; maxStep: number; needsHeader: boolean }[];
  envelopes: EnvPiece[][];
}

/** Fast preliminary Assembly analysis (architecture only). */
export function preliminary(p: Project, keepEnvelopes = false): PrelimResult {
  const N = layerCount(p);
  const topo = newTopologyCache();
  const curves = new CurveCache();
  const findings: PrelimFinding[] = [];
  const envs: EnvPiece[][] = [];
  let prev: EnvPiece[] = [];
  for (let i = 0; i < N; i++) {
    const arch = evaluateLayer(p, i, topo, curves);
    const env = envelopePieces(arch);
    if (i > 0) {
      const hz = headerZones(p, arch);
      findings.push(...prelimSupport(prev, env, i, arch.z, p.material.maxOverhang, (q) => hz.some((rings) => pointInRings(q, rings))));
    }
    if (keepEnvelopes) envs.push(env);
    prev = env;
  }
  const openings = p.openings.map((o) => {
    const c = validateOpening(p, o);
    return { id: o.id, valid: c.valid, hint: c.hint, maxStep: c.maxStep, needsHeader: c.needsHeader };
  });
  return { issues: wallIssues(p), findings, openings, envelopes: envs };
}
