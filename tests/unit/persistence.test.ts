import { describe, it, expect } from 'vitest';
import { generate, LayerResult } from '../../src/engine/pipeline';
import { makeTopCut, makeOpening } from '../../src/model/defaults';
import { addWall, line, project } from './helpers';
import type { Project } from '../../src/model/types';

type A = LayerResult['anchors'][number];
const byId = (l: LayerResult) => new Map(l.anchors.map((a) => [a.id, a] as [number, A]));

/** For each consecutive layer pair: survivors identical, deaths/births reported. */
function transitions(layers: LayerResult[]) {
  const out: { i: number; died: A[]; born: A[]; moved: number }[] = [];
  for (let i = 1; i < layers.length; i++) {
    const a = byId(layers[i - 1]);
    const b = byId(layers[i]);
    let moved = 0;
    for (const [id, x] of b) {
      const y = a.get(id);
      if (y) moved = Math.max(moved, Math.hypot(x.p.x - y.p.x, x.p.y - y.p.y));
    }
    out.push({ i, died: [...a.values()].filter((x) => !b.has(x.id)), born: [...b.values()].filter((x) => !a.has(x.id)), moved });
  }
  return out;
}

function longWall(sys = 'sys_interleaved', setup?: (p: Project, wid: string) => void) {
  const p = project();
  const w = addWall(p, line(10, 60, 110, 60), { systemId: sys });
  setup?.(p, w.id);
  return { p, w };
}

describe('A8 cross-Z persistence', () => {
  it('unchanged wall: identical construction every layer', () => {
    const { p } = longWall();
    const g = generate(p);
    const tr = transitions(g.layers);
    expect(tr.every((t) => t.moved === 0 && t.died.length === 0 && t.born.length === 0)).toBe(true);
    expect(g.layers[0].anchors.length).toBeGreaterThan(4);
  });

  it('shortening from one end consumes repeats locally; survivors stay registered', () => {
    const { p, w } = longWall('sys_interleaved', (q, id) => {
      q.topCuts.push(makeTopCut('linear', [id], { x: 10, y: 0, angle: 0, z0: 0, slope: 0.5 }));
    });
    void w;
    const g = generate(p);
    const tr = transitions(g.layers);
    const deaths = tr.flatMap((t) => t.died);
    expect(deaths.length).toBeGreaterThanOrEqual(3);
    for (const t of tr) {
      expect(t.moved).toBe(0); // survivors never move
      expect(t.born.length).toBe(0);
      // the dying repeat is always the leftmost one of the previous layer
      if (t.died.length) {
        const prevMin = Math.min(...g.layers[t.i - 1].anchors.map((a) => a.p.x));
        for (const d of t.died) expect(d.p.x).toBeCloseTo(prevMin, 6);
      }
    }
    // the right end never changes
    const rightmost = (l: LayerResult) => Math.max(...l.anchors.map((a) => a.p.x));
    expect(rightmost(g.layers[g.layers.length - 1])).toBe(rightmost(g.layers[0]));
  });

  it('both ends consume independently', () => {
    const { p } = longWall('sys_linked', (q, id) => {
      q.topCuts.push(makeTopCut('linear', [id], { x: 10, y: 0, angle: 0, z0: 0, slope: 0.5 }));
      q.topCuts.push(makeTopCut('linear', [id], { x: 110, y: 0, angle: 180, z0: 4, slope: 1.0 }));
    });
    const g = generate(p);
    const tr = transitions(g.layers);
    let left = 0;
    let right = 0;
    for (const t of tr) {
      expect(t.moved).toBe(0);
      const prev = g.layers[t.i - 1].anchors.map((a) => a.p.x);
      const mid = (Math.min(...prev) + Math.max(...prev)) / 2;
      for (const d of t.died) (d.p.x < mid ? left++ : right++);
    }
    expect(left).toBeGreaterThan(1);
    expect(right).toBeGreaterThan(1);
  });

  it('expansion (Preserve Physical scale-up) keeps survivors and grows only at the ends', () => {
    const { p } = longWall('sys_interleaved', (q) => {
      q.assembly.center = { x: 60, y: 60 };
      q.assembly.scaleMode = 'preserve-physical';
      q.assembly.sections[0].end = { dx: 0, dy: 0, rot: 0, scale: 1.25 };
    });
    const g = generate(p);
    const tr = transitions(g.layers);
    const births = tr.flatMap((t) => t.born);
    expect(births.length).toBeGreaterThan(1);
    for (const t of tr) {
      expect(t.moved).toBeLessThan(1e-6); // no stretch, no slide
      const prev = g.layers[t.i - 1].anchors.map((a) => a.p.x);
      for (const b of t.born) expect(b.p.x < Math.min(...prev) || b.p.x > Math.max(...prev)).toBe(true);
    }
    // spacing of survivors is the physical pitch everywhere
    const xs = g.layers[g.layers.length - 1].anchors.map((a) => a.p.x).sort((a, b) => a - b);
    const gaps = xs.slice(1).map((x, i) => x - xs[i]);
    expect(Math.max(...gaps) - Math.min(...gaps)).toBeLessThan(1e-6);
  });

  it('Scale Construction carries the pattern with the architecture (no births/deaths)', () => {
    const { p } = longWall('sys_interleaved', (q) => {
      q.assembly.center = { x: 60, y: 60 };
      q.assembly.sections[0].end = { dx: 0, dy: 0, rot: 0, scale: 1.2 };
    });
    const g = generate(p);
    const tr = transitions(g.layers);
    expect(tr.every((t) => t.died.length === 0 && t.born.length === 0)).toBe(true);
  });

  it('diamond opening: jambs consume then expose construction locally', () => {
    const { p, w } = longWall('sys_interleaved');
    p.openings.push(makeOpening(w.id, 50, { shape: 'diamond', width: 16, sill: 4, height: 16 }));
    const g = generate(p);
    const tr = transitions(g.layers);
    for (const t of tr) {
      expect(t.moved).toBe(0);
      for (const d of [...t.died, ...t.born]) expect(Math.abs(d.p.x - 60)).toBeLessThan(8 + 16); // only near the opening
    }
    expect(tr.some((t) => t.died.length > 0)).toBe(true);
    expect(tr.some((t) => t.born.length > 0)).toBe(true);
  });
});

describe('A9 rigid motion vs changing territory', () => {
  it('rigid rotation carries construction (same ids every layer)', () => {
    const { p } = longWall('sys_interleaved', (q) => {
      q.assembly.center = { x: 60, y: 60 };
      q.assembly.sections[0].end = { dx: 3, dy: 2, rot: 6, scale: 1 };
    });
    const g = generate(p);
    const tr = transitions(g.layers);
    expect(tr.every((t) => t.died.length === 0 && t.born.length === 0)).toBe(true);
    const ids0 = g.layers[0].anchors.map((a) => a.id).sort();
    const idsN = g.layers[g.layers.length - 1].anchors.map((a) => a.id).sort();
    expect(idsN).toEqual(ids0);
    // and it moved in world: construction travels with the host
    expect(tr.some((t) => t.moved > 0.01)).toBe(true);
  });
});
