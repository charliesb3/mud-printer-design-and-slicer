import { describe, it, expect } from 'vitest';
import { shapeToCurve, frameAt, project as proj, subPoints } from '../../src/geom/curve';
import { offsetPath, offsetLoop } from '../../src/geom/offset';
import { line, poly } from './helpers';

describe('host curves', () => {
  it('circle has zero corners at any radius', () => {
    for (const r of [3, 12, 60, 400]) {
      const c = shapeToCurve({ type: 'circle', cx: 0, cy: 0, r });
      expect(c.corners.length).toBe(0);
      expect(c.length).toBeCloseTo(2 * Math.PI * r, 1);
      expect(c.closed).toBe(true);
    }
  });
  it('ellipse has zero corners', () => {
    const c = shapeToCurve({ type: 'ellipse', cx: 0, cy: 0, rx: 30, ry: 12, rot: 20 });
    expect(c.corners.length).toBe(0);
  });
  it('rectangle has exactly four corners', () => {
    const c = shapeToCurve({ type: 'rect', cx: 0, cy: 0, w: 40, h: 20, rot: 0 });
    expect(c.corners.length).toBe(4);
    expect(c.length).toBeCloseTo(120, 6);
    for (const k of c.corners) expect(Math.abs(k.angle)).toBeCloseTo(Math.PI / 2, 6);
  });
  it('smooth S-curve has no corners; polyline has authored corners', () => {
    const s = shapeToCurve({
      type: 'path',
      closed: false,
      nodes: [
        { x: 0, y: 0, hout: { x: 20, y: 0 } },
        { x: 40, y: 20, hin: { x: -20, y: 0 }, hout: { x: 20, y: 0 }, smooth: true },
        { x: 80, y: 0, hin: { x: -20, y: 0 } },
      ],
    });
    expect(s.corners.length).toBe(0);
    const pl = shapeToCurve(poly([[0, 0], [10, 0], [10, 10]]));
    expect(pl.corners.length).toBe(1);
  });
  it('frame and projection', () => {
    const c = shapeToCurve(line(0, 0, 60, 0));
    const f = frameAt(c, 30);
    expect(f.p.x).toBeCloseTo(30);
    expect(f.n.y).toBeCloseTo(1);
    expect(proj(c, { x: 22, y: 5 }).s).toBeCloseTo(22);
  });
  it('subPoints wraps across the seam of closed curves', () => {
    const c = shapeToCurve({ type: 'circle', cx: 0, cy: 0, r: 10 });
    const sp = subPoints(c, c.length - 5, c.length + 5);
    expect(sp.pts.length).toBeGreaterThan(5);
    expect(sp.s[0]).toBeCloseTo(c.length - 5);
    expect(sp.s[sp.s.length - 1]).toBeCloseTo(c.length + 5);
  });
});

describe('offsets', () => {
  it('miter offset of an L', () => {
    const c = shapeToCurve(poly([[0, 0], [20, 0], [20, 20]]));
    const outer = offsetPath(c, 0, c.length, -2); // right side is outer for a left turn
    const last = outer[outer.length - 1];
    expect(last.x).toBeCloseTo(22);
    expect(outer.some((p) => Math.abs(p.x - 22) < 1e-6 && Math.abs(p.y + 2) < 1e-6)).toBe(true);
    const inner = offsetPath(c, 0, c.length, 2);
    expect(inner.some((p) => Math.abs(p.x - 18) < 1e-6 && Math.abs(p.y - 2) < 1e-6)).toBe(true);
    // inner trimmed: no point beyond x=18 on the first leg
    expect(inner.filter((p) => p.y < 1.99).every((p) => p.x <= 18 + 1e-6)).toBe(true);
  });
  it('rect offset loop is a closed ring with mitered corners', () => {
    const c = shapeToCurve({ type: 'rect', cx: 0, cy: 0, w: 40, h: 20, rot: 0 });
    const out = offsetLoop(c, -5);
    const inn = offsetLoop(c, 5);
    const bb = (pts: { x: number; y: number }[]) => [Math.min(...pts.map((p) => p.x)), Math.max(...pts.map((p) => p.x)), Math.min(...pts.map((p) => p.y)), Math.max(...pts.map((p) => p.y))];
    expect(bb(out).map((x) => Math.round(x * 1e6) / 1e6)).toEqual([-25, 25, -15, 15]);
    expect(bb(inn).map((x) => Math.round(x * 1e6) / 1e6)).toEqual([-15, 15, -5, 5]);
    expect(out[0]).toEqual(out[out.length - 1]);
  });
  it('round outer join stays at distance |t| from the corner', () => {
    const c = shapeToCurve(poly([[0, 0], [20, 0], [20, 20]]));
    const outer = offsetPath(c, 0, c.length, -3, () => 'round');
    const near = outer.filter((p) => p.x > 20 && p.y < 0);
    expect(near.length).toBeGreaterThan(3);
    for (const p of near) expect(Math.hypot(p.x - 20, p.y)).toBeCloseTo(3, 6);
  });
});
