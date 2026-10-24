import { describe, it, expect } from 'vitest';
import { evaluateLayer, layerCount, stateTopology } from '../../src/arch/layer';
import { wallsInState } from '../../src/arch/states';
import { makeOpening, makeTopCut, newId } from '../../src/model/defaults';
import { checkOpening } from '../../src/arch/profiles';
import { addWall, line, poly, project } from './helpers';

describe('junction vs crossing', () => {
  it('T is a junction; X crossing is not', () => {
    const p = project();
    const host = addWall(p, line(0, 50, 100, 50));
    const branch = addWall(p, line(40, 50, 40, 90));
    const crosser = addWall(p, line(70, 20, 70, 80));
    const t = stateTopology(p, 'base');
    expect(t.junctions.length).toBe(1);
    expect(t.junctions[0].members.map((m) => m.role).sort()).toEqual(['start', 'through']);
    expect(t.crossings.length).toBe(1);
    expect(t.crossings[0].key.includes(crosser.id)).toBe(true);
    // move branch apart → no junction; back → same key returns
    const key = t.junctions[0].key;
    branch.shape = line(40, 52, 40, 90);
    expect(stateTopology(p, 'base').junctions.length).toBe(0);
    branch.shape = line(40, 50, 40, 90);
    expect(stateTopology(p, 'base').junctions[0].key).toBe(key);
    void host;
  });
});

describe('layer architecture', () => {
  it('straight wall: one interval, free ends', () => {
    const p = project();
    addWall(p, line(30, 60, 90, 60));
    expect(layerCount(p)).toBe(48);
    const L = evaluateLayer(p, 0);
    expect(L.chains.length).toBe(1);
    const ch = L.chains[0];
    expect(ch.intervals.length).toBe(1);
    expect(ch.intervals[0].b0!.kind).toBe('free');
    expect(ch.width).toBe(10);
  });

  it('four walls joined end to end with the same system form one closed chain', () => {
    const p = project();
    addWall(p, line(20, 20, 80, 20));
    addWall(p, line(80, 20, 80, 70));
    addWall(p, line(20, 70, 80, 70)); // reversed orientation on purpose
    addWall(p, line(20, 70, 20, 20));
    const L = evaluateLayer(p, 0);
    expect(L.chains.length).toBe(1);
    expect(L.chains[0].closed).toBe(true);
    expect(L.chains[0].intervals.length).toBe(1);
    expect(L.chains[0].intervals[0].loop).toBe(true);
    expect(L.chains[0].curve.corners.length).toBe(4);
    expect(L.chains[0].curve.length).toBeCloseTo(220, 6);
  });

  it('different systems do not chain; L ends get miter edges', () => {
    const p = project();
    addWall(p, line(20, 20, 80, 20));
    addWall(p, line(80, 20, 80, 70), { systemId: 'sys_parallel' });
    const L = evaluateLayer(p, 0);
    expect(L.chains.length).toBe(2);
    const a = L.chains.find((c) => c.systemId === 'sys_hollow')!;
    const b1 = a.intervals[0].b1!;
    expect(b1.kind).toBe('junction');
    // outer (right side of A, going +x then turning left) miter point (85,15)
    expect(b1.pR.x).toBeCloseTo(85);
    expect(b1.pR.y).toBeCloseTo(15);
    expect(b1.pL.x).toBeCloseTo(75);
    expect(b1.pL.y).toBeCloseTo(25);
  });

  it('T branch ends at the host face and knows its host', () => {
    const p = project();
    const host = addWall(p, line(0, 50, 100, 50));
    addWall(p, line(40, 50, 40, 90), { systemId: 'sys_thin', kind: 'thin' });
    const L = evaluateLayer(p, 0);
    const br = L.chains.find((c) => c.kind === 'thin')!;
    const b0 = br.intervals[0].b0!;
    expect(b0.kind).toBe('junction');
    expect(b0.junction!.host!.wallId).toBe(host.id);
    expect(b0.pL.y).toBeCloseTo(55);
    expect(b0.pR.y).toBeCloseTo(55);
  });

  it('opening removes territory along the host (complete wall) and is plumb by default', () => {
    const p = project();
    const w = addWall(p, line(0, 60, 100, 60));
    p.openings.push(makeOpening(w.id, 50, { width: 20, sill: 0, height: 10 }));
    const L0 = evaluateLayer(p, 0);
    expect(L0.chains[0].intervals.length).toBe(2);
    expect(L0.chains[0].intervals[0].s1).toBeCloseTo(40);
    expect(L0.chains[0].intervals[1].s0).toBeCloseTo(60);
    expect(L0.chains[0].intervals[0].b1!.kind).toBe('jamb');
    const L30 = evaluateLayer(p, 30);
    expect(L30.chains[0].intervals.length).toBe(1);
  });

  it('opening on a circle measures along the host', () => {
    const p = project();
    const w = addWall(p, { type: 'circle', cx: 60, cy: 60, r: 30 });
    p.openings.push(makeOpening(w.id, 47, { width: 20, sill: 0, height: 10 }));
    const L0 = evaluateLayer(p, 0);
    const iv = L0.chains[0].intervals;
    expect(iv.length).toBe(1);
    expect(iv[0].s1 - iv[0].s0).toBeCloseTo(2 * Math.PI * 30 - 20, 1);
  });

  it('variant removes inherited wall; adds own wall; identity preserved', () => {
    const p = project();
    const a = addWall(p, line(0, 0, 50, 0));
    const b = addWall(p, line(0, 20, 50, 20));
    const vid = newId('v');
    p.variants.push({ id: vid, name: 'Variant A', removed: [b.id] });
    const c = addWall(p, line(0, 40, 50, 40), { origin: vid });
    expect(wallsInState(p, 'base').map((w) => w.id)).toEqual([a.id, b.id]);
    expect(wallsInState(p, vid).map((w) => w.id)).toEqual([a.id, c.id]);
    a.thickness = 14; // change while variant active: same object in both states
    expect(wallsInState(p, 'base')[0].thickness).toBe(14);
    expect(wallsInState(p, vid)[0].thickness).toBe(14);
  });

  it('top cut removes territory only on target walls', () => {
    const p = project();
    const a = addWall(p, line(0, 60, 100, 60));
    const b = addWall(p, line(0, 90, 100, 90));
    p.topCuts.push(makeTopCut('linear', [a.id], { x: 0, y: 0, angle: 0, z0: 0, slope: 0.2 }));
    const L = evaluateLayer(p, 20); // z = 10.25 → cut where 0.2x < 10.25 → x < 51.25
    const ca = L.chains.find((c) => c.parts[0].wallId === a.id)!;
    const cb = L.chains.find((c) => c.parts[0].wallId === b.id)!;
    expect(ca.intervals[0].s0).toBeCloseTo(51.25, 2);
    expect(ca.intervals[0].b0!.kind).toBe('cut');
    expect(cb.intervals[0].s0).toBe(0);
  });

  it('transform: shift through height moves world geometry', () => {
    const p = project((q) => {
      q.assembly.sections[0].end = { dx: 6, dy: 0, rot: 0, scale: 1 };
    });
    addWall(p, line(30, 60, 90, 60));
    const top = evaluateLayer(p, 47);
    expect(top.chains[0].curve.pts[0].x).toBeCloseTo(30 + 6 * (47.5 / 48), 6);
  });
});

describe('opening support checks', () => {
  const mat = { beadWidth: 1, contactOverlap: 0.15, parallelOverlap: 0.2, maxOverhang: 0.35 };
  it('rect needs a header, diamond can self-support, arch crown fails at low overhang', () => {
    const o = makeOpening('w', 0, { shape: 'rect', width: 20, height: 30 });
    expect(checkOpening(o, 0.5, mat).valid).toBe(false);
    expect(checkOpening({ ...o, header: true }, 0.5, mat).valid).toBe(true);
    const d = makeOpening('w', 0, { shape: 'diamond', width: 12, height: 40 });
    expect(checkOpening(d, 0.5, mat).valid).toBe(true); // 6/20*0.5 = 0.15 per layer
    expect(checkOpening(d, 0.5, { ...mat, maxOverhang: 0.1 }).valid).toBe(false);
    const a = makeOpening('w', 0, { shape: 'arch', width: 20, height: 30 });
    expect(checkOpening(a, 0.5, mat).valid).toBe(false);
  });
});
