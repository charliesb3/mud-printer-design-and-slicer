import { describe, it, expect } from 'vitest';
import { generate } from '../../src/engine/pipeline';
import { evaluateLayer, stateTopology } from '../../src/arch/layer';
import { makeOpening, makeTopCut, newId } from '../../src/model/defaults';
import { buildPlan, timePlan } from '../../src/plan/plan';
import { exportMudJob } from '../../src/plan/mudjob';
import { compareMotion, jobMotion, planMotion, simulationMotion } from '../../src/plan/fidelity';
import { snapPoint } from '../../src/ui/editing';
import { validateOpening } from '../../src/arch/openingCheck';
import { envelopeFit } from '../../src/arch/fit';
import { crossingKey } from '../../src/arch/topology';
import { addWall, line, poly, project } from './helpers';
import { worstEscape, lengths } from './quality';
import type { SystemType, Project } from '../../src/model/types';

const SYSTEMS: SystemType[] = ['hollow', 'skin-web', 'parallel', 'interleaved', 'linked', 'chained'];
const room = (p: Project, sys: string) => {
  addWall(p, line(20, 20, 80, 20), { systemId: sys });
  addWall(p, line(80, 20, 80, 80), { systemId: sys });
  addWall(p, line(80, 80, 20, 80), { systemId: sys });
  addWall(p, line(20, 80, 20, 20), { systemId: sys });
};
const short = (p: Project, h = 4) => void (p.assembly.sections[0].height = h);

describe('A2 connected room', () => {
  for (const sys of SYSTEMS) {
    it(`${sys}: one closed construction domain, contained, one trail family`, () => {
      const p = project();
      short(p);
      room(p, `sys_${sys}`);
      const L = evaluateLayer(p, 0);
      expect(L.chains.length).toBe(1);
      expect(L.chains[0].closed).toBe(true);
      const g = generate(p);
      expect(worstEscape(p, g.layers).d).toBeLessThan(0.05);
      const ln = lengths(g.layers[0]);
      expect(Math.abs(ln.beads - ln.printed) / ln.beads).toBeLessThan(1e-3); // nothing retraced, nothing skipped
    });
  }
  it('equivalent corners of a square room are congruent (rotational symmetry)', () => {
    const p = project();
    short(p, 1);
    room(p, 'sys_interleaved');
    const g = generate(p);
    const pts = g.layers[0].beads.flatMap((b) => b.pts);
    // rotate by 90° about the room centre: every point should have a counterpart
    const c = { x: 50, y: 50 };
    const near = (q: { x: number; y: number }) => pts.some((r) => Math.hypot(r.x - q.x, r.y - q.y) < 0.3);
    const rot = pts.filter((_, i) => i % 7 === 0).map((q) => ({ x: c.x - (q.y - c.y), y: c.y + (q.x - c.x) }));
    const ok = rot.filter(near).length / rot.length;
    expect(ok).toBeGreaterThan(0.97);
  });
  it('rounded vs mitered corner treatment changes only the corners', () => {
    const p = project();
    short(p, 1);
    room(p, 'sys_hollow');
    const miter = generate(p).layers[0].beads.flatMap((b) => b.pts);
    for (const j of stateTopology(p, 'base').junctions) p.junctions[j.key] = { treatment: 'round' };
    const round = generate(p).layers[0].beads.flatMap((b) => b.pts);
    const outerCorner = (pts: { x: number; y: number }[]) => pts.some((q) => Math.hypot(q.x - 84.5, q.y - 15.5) < 0.01);
    expect(outerCorner(miter)).toBe(true);
    expect(outerCorner(round)).toBe(false);
  });
});

describe('A3 junction vs crossing', () => {
  it('crossing does not connect construction; junction does', () => {
    const p = project();
    short(p, 1);
    addWall(p, line(10, 50, 110, 50), { systemId: 'sys_hollow' });
    addWall(p, line(40, 50, 40, 90), { systemId: 'sys_hollow' }); // T
    addWall(p, line(80, 20, 80, 90), { systemId: 'sys_hollow' }); // crosses host
    const g = generate(p);
    const L = g.layers[0];
    // host+T is one component (1 trail); the crossing wall is its own component
    const prints = L.runs.filter((r) => r.kind === 'print');
    expect(prints.length).toBe(2);
    const crosser = prints.find((r) => r.wallIds.length === 1)!;
    expect(crosser).toBeDefined();
    // making the crossing intentional connects the constructions
    const ids = p.walls.map((w) => w.id);
    p.connectedCrossings.push(crossingKey(ids[0], ids[2]));
    const g2 = generate(p);
    expect(g2.layers[0].runs.filter((r) => r.kind === 'print').length).toBeLessThan(2);
  });
  it('no connector preserves a lost junction', () => {
    const p = project();
    short(p, 1);
    addWall(p, line(10, 50, 110, 50));
    const b = addWall(p, line(40, 51, 40, 90));
    expect(stateTopology(p, 'base').junctions.length).toBe(0);
    const g = generate(p);
    expect(g.layers[0].runs.filter((r) => r.kind === 'print').length).toBe(2);
    expect(g.layers[0].beads.every((x) => x.wallIds.length === 1)).toBe(true);
    void b;
  });
});

describe('A5 curves and curved openings', () => {
  it('circle has no corners; opening measured along host; jambs on local normals; arc preserved', () => {
    const p = project();
    short(p, 2);
    const w = addWall(p, { type: 'circle', cx: 60, cy: 60, r: 30 }, { systemId: 'sys_hollow' });
    p.openings.push(makeOpening(w.id, 47.12, { width: 15, sill: 0, height: 10 }));
    const L = evaluateLayer(p, 0);
    expect(L.chains[0].curve.corners.length).toBe(0);
    const iv = L.chains[0].intervals[0];
    expect(iv.s1 - iv.s0).toBeCloseTo(2 * Math.PI * 30 - 15, 2);
    const g = generate(p);
    // lanes are arcs: every lane point stays at radius 30±4.5 (no chord)
    const lanes = g.layers[0].beads.filter((b) => b.role === 'lane');
    for (const b of lanes)
      for (const q of b.pts) {
        const r = Math.hypot(q.x - 60, q.y - 60);
        expect(Math.min(Math.abs(r - 25.5), Math.abs(r - 34.5))).toBeLessThan(0.01);
      }
    // jamb: lane ends at both radii lie on the same radial line (local cross-section)
    const ends = lanes.flatMap((b) => [b.pts[0], b.pts[b.pts.length - 1]]);
    const ang = ends.map((q) => Math.atan2(q.y - 60, q.x - 60));
    const groups = new Map<number, number>();
    for (const a of ang) groups.set(Math.round(a * 100), (groups.get(Math.round(a * 100)) ?? 0) + 1);
    expect([...groups.values()].every((n) => n === 2)).toBe(true);
    expect(worstEscape(p, g.layers).d).toBeLessThan(0.05);
  });
  it('S-curve stays smooth and contained for every system', () => {
    for (const sys of SYSTEMS) {
      const p = project();
      short(p, 1);
      const w = addWall(p, { type: 'path', closed: false, nodes: [{ x: 10, y: 40, hout: { x: 30, y: 0 } }, { x: 60, y: 70, hin: { x: -25, y: 0 }, hout: { x: 25, y: 0 }, smooth: true }, { x: 110, y: 40, hin: { x: -30, y: 0 } }] }, { systemId: `sys_${sys}` });
      p.openings.push(makeOpening(w.id, 60, { width: 12, sill: 0, height: 10 }));
      expect(evaluateLayer(p, 0).chains[0].curve.corners.length).toBe(0);
      const g = generate(p);
      expect(worstEscape(p, g.layers).d, sys).toBeLessThan(0.05);
    }
  });
});

describe('A6 self-supporting openings (validation and bead-level support agree)', () => {
  const run = (shape: 'diamond' | 'lens' | 'arch' | 'rect', overhang: number, curved: boolean, header = false) => {
    const p = project();
    p.material.maxOverhang = overhang;
    p.assembly.sections[0].height = 30;
    const w = curved ? addWall(p, { type: 'circle', cx: 60, cy: 60, r: 40 }) : addWall(p, line(10, 60, 110, 60));
    const o = makeOpening(w.id, curved ? 60 : 50, { shape, width: 12, sill: 2, height: 24, header });
    p.openings.push(o);
    const g = generate(p);
    const top = o.sill + o.height;
    // findings attributable to the opening's closing (upper) part
    const closing = g.findings.filter((f) => f.z > o.sill + o.height / 2 - 1 && f.z < top + 1.5);
    return { valid: validateOpening(p, o).valid, closing: closing.length, all: g.findings.length };
  };
  for (const curved of [false, true])
    for (const shape of ['diamond', 'lens', 'arch'] as const) {
      it(`${shape} on a ${curved ? 'curved' : 'straight'} host: validity flips with Maximum Overhang and matches final support`, () => {
        const results = [0.1, 0.25, 0.5, 0.8, 1.2, 3.5].map((ov) => ({ ov, ...run(shape, ov, curved) }));
        for (const r of results) {
          // invalid profiles are always reported by bead-level support (never silently weakened)
          if (!r.valid) expect(r.closing, `${shape} ov=${r.ov}`).toBeGreaterThan(0);
        }
        // comfortably valid profiles produce clean construction
        const comfortable = results.filter((r) => validateMargin(shape, r.ov, curved));
        for (const r of comfortable) expect(r.closing, `${shape} ov=${r.ov}`).toBe(0);
        expect(results.some((r) => r.valid)).toBe(true);
        expect(results.some((r) => !r.valid)).toBe(true);
      });
    }
  // the profile's own step stays ≤ 80 % of Maximum Overhang
  function validateMargin(shape: 'diamond' | 'lens' | 'arch', ov: number, curved: boolean): boolean {
    const p = project();
    p.material.maxOverhang = ov * 0.8;
    const w = curved ? addWall(p, { type: 'circle', cx: 60, cy: 60, r: 40 }) : addWall(p, line(10, 60, 110, 60));
    const o = makeOpening(w.id, curved ? 60 : 50, { shape, width: 12, sill: 2, height: 24 });
    p.openings.push(o);
    return validateOpening(p, o).valid;
  }
  it('rectangular opening needs a header; the header makes it supported', () => {
    expect(run('rect', 0.35, false).closing).toBeGreaterThan(0);
    expect(run('rect', 0.35, false, true).closing).toBe(0);
  });
});

describe('A7 top cuts', () => {
  it('cuts affect only target walls; combine; stepped steps', () => {
    const p = project();
    const a = addWall(p, line(10, 40, 110, 40));
    const b = addWall(p, line(10, 80, 110, 80));
    p.topCuts.push(makeTopCut('stepped', [a.id], { x: 10, y: 0, angle: 0, z0: 6, stepLength: 25, stepHeight: 4 }));
    p.topCuts.push(makeTopCut('curved', [a.id], { x: 60, y: 0, angle: 0, z0: 22, radius: 60 }));
    const top = (layer: number, id: string) => evaluateLayer(p, layer).walls.get(id)!.intervals.map((iv) => [iv.s0, iv.s1]);
    expect(top(47, b.id)).toEqual([[0, 100]]);
    // stepped: at z=7.75 (layer 15) only x ≥ 35 survives (z_top = 6 + 4*floor((x-10)/25))
    expect(top(15, a.id)[0][0]).toBeCloseTo(25, 1);
    // combined at z = 15.25: stepped keeps x ≥ 85, curved keeps x ≤ 87.6 → one short piece
    const iv = top(30, a.id);
    expect(iv.length).toBe(1);
    expect(iv[0][0]).toBeCloseTo(75, 1);
    expect(iv[0][1]).toBeCloseTo(77.6, 0);
  });
});

describe('A10 vocabulary and path-count controls', () => {
  it('parallel lanes count, interleaved strands, linked rows respond', () => {
    for (const [type, n, expectBeads] of [
      ['parallel', 4, 4],
      ['parallel', 6, 6],
      ['interleaved', 3, 3],
      ['interleaved', 4, 4],
      ['linked', 3, 3],
    ] as const) {
      const p = project();
      short(p, 1);
      p.systems.find((s) => s.type === type)!.pathCount = n;
      addWall(p, line(10, 60, 110, 60), { systemId: `sys_${type}`, thickness: 14 });
      const beads = generate(p).layers[0].beads.filter((b) => b.role === (type === 'parallel' ? 'lane' : 'strand'));
      expect(beads.length, `${type} ${n}`).toBe(expectBeads);
    }
  });
  it('no automatic skins for waves/loops', () => {
    for (const t of ['interleaved', 'linked', 'chained'] as const) {
      const p = project();
      short(p, 1);
      addWall(p, line(10, 60, 110, 60), { systemId: `sys_${t}` });
      expect(generate(p).layers[0].beads.some((b) => b.role === 'lane'), t).toBe(false);
    }
  });
  it('chained loop is one continuous construction', () => {
    const p = project();
    short(p, 1);
    addWall(p, line(10, 60, 110, 60), { systemId: 'sys_chained' });
    const L = generate(p).layers[0];
    expect(L.runs.filter((r) => r.kind === 'print').length).toBe(1);
  });
});

describe('A12 THIN excursion', () => {
  for (const host of ['hollow', 'skin-web', 'interleaved', 'chained']) {
    it(`THIN into ${host}: excursion in the host route, host elsewhere unchanged`, () => {
      const base = project();
      short(base, 1);
      addWall(base, line(10, 50, 110, 50), { systemId: `sys_${host}` });
      const g0 = generate(base);
      const p = project();
      short(p, 1);
      addWall(p, line(10, 50, 110, 50), { systemId: `sys_${host}` });
      addWall(p, line(60, 50, 60, 85), { kind: 'thin', systemId: 'sys_thin' });
      // incidental crossing: a separate THIN wall crossing the host, not connected
      addWall(p, line(90, 30, 90, 70), { kind: 'thin', systemId: 'sys_thin' });
      const g = generate(p);
      const prints = g.layers[0].runs.filter((r) => r.kind === 'print');
      const hostRun = prints.find((r) => r.wallIds.length >= 2);
      expect(hostRun, 'host + excursion in one trail').toBeDefined();
      expect(prints.length).toBe(2); // host-with-excursion + the incidental crosser
      // unrelated host construction (away from the junction) unchanged
      const far = (q: { x: number }) => Math.abs(q.x - 60) > 20;
      const key = (q: { x: number; y: number }) => `${q.x.toFixed(4)},${q.y.toFixed(4)}`;
      const set0 = new Set(g0.layers[0].beads.flatMap((b) => b.pts).filter(far).map(key));
      const hostPts = g.layers[0].beads.filter((b) => b.wallIds.length === 1 && b.systemId === `sys_${host}`).flatMap((b) => b.pts).filter(far).map(key);
      const missing = hostPts.filter((k) => !set0.has(k)).length;
      expect(missing / Math.max(1, hostPts.length)).toBeLessThan(0.02);
      expect(worstEscape(p, g.layers).d).toBeLessThan(0.1);
    });
  }
});

describe('A13 same-system and mixed-system junctions', () => {
  it('differently shaped same-system walls joined end-to-end act as one domain', () => {
    const p = project();
    short(p, 1);
    addWall(p, line(10, 50, 60, 50), { systemId: 'sys_interleaved' });
    addWall(p, { type: 'path', closed: false, nodes: [{ x: 60, y: 50, hout: { x: 20, y: 0 } }, { x: 100, y: 80, hin: { x: 0, y: -20 } }] }, { systemId: 'sys_interleaved' });
    const L = evaluateLayer(p, 0);
    expect(L.chains.length).toBe(1);
    expect(L.chains[0].curve.corners.length).toBe(0); // tangent-continuous joint: no corner
    const g = generate(p);
    expect(g.layers[0].runs.filter((r) => r.kind === 'print').length).toBe(1);
  });
  it('mixed systems keep their character away from the junction', () => {
    const p = project();
    short(p, 1);
    addWall(p, line(10, 50, 60, 50), { systemId: 'sys_interleaved' });
    addWall(p, line(60, 50, 60, 100), { systemId: 'sys_hollow' });
    const g = generate(p);
    const beads = g.layers[0].beads;
    expect(beads.some((b) => b.role === 'strand')).toBe(true);
    expect(beads.some((b) => b.role === 'lane')).toBe(true);
    expect(g.layers[0].runs.filter((r) => r.kind === 'print').length).toBe(1);
    expect(worstEscape(p, g.layers).d).toBeLessThan(0.1);
  });
});

describe('A14 support hierarchy', () => {
  it('fast shift is reported by both; preliminary success does not suppress final findings', () => {
    const p = project();
    p.assembly.sections[0].height = 6;
    p.assembly.sections[0].end = { dx: 12, dy: 0, rot: 0, scale: 1 }; // 1 in per layer
    addWall(p, line(30, 60, 90, 60));
    expect(generate(p).findings.length).toBeGreaterThan(0);
  });
  it('variant removing a T-branch: envelope supported, construction needs support (final finding)', () => {
    const p = project();
    const host = addWall(p, line(10, 50, 110, 50), { systemId: 'sys_hollow' });
    const br = addWall(p, line(60, 50, 60, 90), { systemId: 'sys_hollow' });
    const vid = newId('v');
    p.variants.push({ id: vid, name: 'No branch', removed: [br.id] });
    p.assembly.sections = [
      { id: 's1', name: 'low', height: 3, stateId: 'base', end: { dx: 0, dy: 0, rot: 0, scale: 1 } },
      { id: 's2', name: 'high', height: 3, stateId: vid, end: { dx: 0, dy: 0, rot: 0, scale: 1 } },
    ];
    void host;
    const g = generate(p);
    const f = g.findings.filter((x) => x.layer === 6);
    expect(f.length).toBeGreaterThan(0);
  });
});

describe('A15 routing quality', () => {
  it('trivial wall: one trail per layer; disconnected walls travel; no retrace', () => {
    const p = project();
    short(p, 1);
    addWall(p, line(10, 20, 60, 20));
    addWall(p, line(10, 80, 60, 80));
    const L = generate(p).layers[0];
    expect(L.runs.filter((r) => r.kind === 'print').length).toBe(2);
    expect(L.runs.filter((r) => r.kind === 'travel').length).toBe(1);
    const ln = lengths(L);
    expect(Math.abs(ln.beads - ln.printed)).toBeLessThan(1e-6);
  });
  it('web/wave constructions are covered by minimal trails without retrace', () => {
    for (const sys of ['skin-web', 'interleaved', 'linked', 'parallel']) {
      const p = project();
      short(p, 1);
      addWall(p, line(10, 50, 110, 50), { systemId: `sys_${sys}` });
      const L = generate(p).layers[0];
      expect(L.trails, sys).toBeLessThanOrEqual(1);
      const ln = lengths(L);
      expect(Math.abs(ln.beads - ln.printed) / ln.beads, sys).toBeLessThan(1e-3); // only RDP simplification
    }
  });
});

describe('A18/A19 lifts and fidelity', () => {
  it('multi-lift complex project: ordered lifts, simulation and export agree with the plan', () => {
    const p = project();
    p.assembly.sections[0].height = 40;
    room(p, 'sys_interleaved');
    addWall(p, { type: 'circle', cx: 100, cy: 100, r: 14 }, { systemId: 'sys_chained' });
    addWall(p, line(80, 50, 105, 50), { kind: 'thin', systemId: 'sys_thin' });
    const g = generate(p);
    const plan = buildPlan(p, g);
    const timing = timePlan(plan, 600, 1200, 'x');
    expect(plan.lifts.length).toBe(3);
    for (let i = 1; i < plan.lifts.length; i++) {
      expect(plan.lifts[i].firstLayer).toBe(plan.lifts[i - 1].lastLayer + 1);
      expect(plan.lifts[i].zBottom).toBeGreaterThan(plan.lifts[i - 1].zBottom);
    }
    // moves never return to a lower lift
    let lift = 0;
    for (const m of plan.moves) {
      expect(m.lift).toBeGreaterThanOrEqual(lift);
      lift = m.lift;
    }
    const job = exportMudJob(p, plan, timing, []);
    const a = planMotion(plan);
    expect(compareMotion(a, simulationMotion(plan, timing)).ok).toBe(true);
    const r = compareMotion(a, jobMotion(job));
    expect(r.ok, r.firstProblem ?? '').toBe(true);
    expect(job.lifts.slice(1).every((l) => l.reposition_before)).toBe(true);
  });
});

describe('A21 snap reliability', () => {
  it('trimmed and deleted geometry does not attract snaps; valid geometry does', () => {
    const p = project();
    const a = addWall(p, line(0, 0, 100, 0));
    const b = addWall(p, line(0, 50, 100, 50));
    const opt = { grid: false, endpoints: true, paths: true, junctions: true, ortho: false, gridStep: 1, scale: 0.1 };
    expect(snapPoint(p, 'base', { x: 50, y: 0.5 }, opt).kind).toBe('path');
    p.trims.push({ id: 't', wallId: a.id, s0: 40, s1: 60, stateId: null });
    expect(snapPoint(p, 'base', { x: 50, y: 0.5 }, opt).kind).toBe('none');
    expect(snapPoint(p, 'base', { x: 20, y: 0.5 }, opt).kind).toBe('path');
    p.walls = p.walls.filter((w) => w.id !== b.id);
    expect(snapPoint(p, 'base', { x: 100, y: 50.5 }, opt).kind).toBe('none');
    expect(snapPoint(p, 'base', { x: 100.4, y: 0.3 }, opt).kind).toBe('endpoint');
  });
});

describe('A22 machine envelope', () => {
  it('fit status changes; geometry not clipped', () => {
    const p = project();
    const w = addWall(p, line(30, 60, 90, 60));
    expect(envelopeFit(p).fits).toBe(true);
    w.shape = line(80, 60, 140, 60);
    const f = envelopeFit(p);
    expect(f.fits).toBe(false);
    expect(f.over.right).toBeCloseTo(20, 3);
    const g = generate({ ...p, assembly: { ...p.assembly, sections: [{ ...p.assembly.sections[0], height: 1 }] } });
    expect(Math.max(...g.layers[0].beads.flatMap((b) => b.pts.map((q) => q.x)))).toBeGreaterThan(139);
  });
});

describe('A8 physical transitions in every Wall System', () => {
  for (const sys of SYSTEMS) {
    it(`${sys}: supportable expansion (births included) produces no support findings`, () => {
      const p = project();
      p.assembly.scaleMode = 'preserve-physical';
      p.assembly.center = { x: 60, y: 60 };
      p.assembly.sections[0].end = { dx: 0, dy: 0, rot: 0, scale: 1.3 };
      addWall(p, line(10, 60, 110, 60), { systemId: `sys_${sys}` });
      const g = generate(p);
      expect(g.findings.length).toBe(0);
      expect(worstEscape(p, g.layers.filter((_, i) => i % 6 === 0)).d).toBeLessThan(0.1);
    });
    it(`${sys}: a self-supporting diamond opening starts and closes without findings`, () => {
      const p = project();
      p.material.maxOverhang = 0.5;
      p.assembly.sections[0].height = 30;
      const w = addWall(p, line(10, 60, 110, 60), { systemId: `sys_${sys}` });
      p.openings.push(makeOpening(w.id, 50, { shape: 'diamond', width: 14, sill: 4, height: 22 }));
      const g = generate(p);
      expect(g.findings.length).toBe(0);
    });
  }
});

describe('Openings merge seamlessly (chain-aligned lattice)', () => {
  for (const sys of SYSTEMS) {
    it(`${sys}: headed rectangular opening from the ground closes without findings`, () => {
      const p = project();
      p.material.maxOverhang = 0.4;
      p.assembly.sections[0].height = 32;
      const w = addWall(p, line(8, 112, 8, 8), { systemId: `sys_${sys}` });
      p.openings.push(makeOpening(w.id, 50, { shape: 'rect', width: 24, sill: 0, height: 30, header: true }));
      expect(generate(p).findings.length).toBe(0);
    });
  }
  for (const sys of ['hollow', 'interleaved', 'linked', 'chained'] as const) {
    it(`${sys}: diamond opening in a closed ring opens and closes without findings`, () => {
      const p = project();
      p.material.maxOverhang = 0.5;
      p.assembly.sections[0].height = 30;
      const w = addWall(p, { type: 'circle', cx: 60, cy: 60, r: 35 }, { systemId: `sys_${sys}` });
      p.openings.push(makeOpening(w.id, 40, { shape: 'diamond', width: 12, sill: 3, height: 22 }));
      const g = generate(p);
      expect(g.findings.length).toBe(0);
      expect(worstEscape(p, g.layers.filter((_, i) => i % 5 === 0)).d).toBeLessThan(0.1);
    });
  }
});

describe('Variations are alternate valid solutions, not parameter changes', () => {
  for (const sys of ['interleaved', 'linked', 'chained', 'skin-web'] as const) {
    it(`${sys}: Try Again changes the solution, keeps parameters, stays valid`, () => {
      const mk = (variation: number) => {
        const p = project();
        short(p, 2);
        const s = p.systems.find((x) => x.type === sys)!;
        s.variation = variation;
        addWall(p, line(10, 60, 110, 60), { systemId: `sys_${sys}` });
        return { p, g: generate(p) };
      };
      const a = mk(0);
      const b = mk(1);
      const key = (L: any) => L.beads.flatMap((x: any) => x.pts).map((q: any) => `${q.x.toFixed(3)},${q.y.toFixed(3)}`).join(';');
      expect(key(a.g.layers[0])).not.toEqual(key(b.g.layers[0]));
      const sa = a.p.systems.find((x) => x.type === sys)!;
      const sb = b.p.systems.find((x) => x.type === sys)!;
      expect({ ...sa, variation: 0 }).toEqual({ ...sb, variation: 0 });
      expect(b.g.findings.length).toBe(0);
      expect(worstEscape(b.p, b.g.layers).d).toBeLessThan(0.1);
    });
  }
});

describe('Architectural validity is reported, not drawn around', () => {
  it('a wall curved tighter than its half-width is an unresolved issue; export is non-executable', async () => {
    const { exportMudJob } = await import('../../src/plan/mudjob');
    const p = project();
    short(p, 1);
    addWall(p, { type: 'circle', cx: 60, cy: 60, r: 4 }, { thickness: 10 });
    const g = generate(p);
    expect(g.issues.length).toBe(1);
    const plan = buildPlan(p, g);
    const job = exportMudJob(p, plan, timePlan(plan, 600, 1200, 'x'), g.findings, [], g.issues);
    expect(job.executable).toBe(false);
    expect(job.unresolved[0].summary).toMatch(/curves with a radius/);
  });
});

describe('Difficult junctions are reported (A13)', () => {
  it('a very shallow T is an architectural issue, construction stays local', () => {
    const p = project();
    short(p, 1);
    addWall(p, line(10, 50, 110, 50));
    addWall(p, line(40, 50, 100, 60)); // ~9.5° to the host
    const g = generate(p);
    expect(g.issues.some((x) => /too shallow/.test(x.message))).toBe(true);
    expect(worstEscape(p, g.layers).d).toBeLessThan(0.3);
  });
});
