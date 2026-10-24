import { newProject, makeWall, makeOpening, makeTopCut, newId } from '../src/model/defaults';
import type { Project, Shape, SystemType } from '../src/model/types';
import { globalCurves } from '../src/arch/layer';
import { curvatureIssue, junctionIssues } from '../src/arch/validity';

function rng(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

export function randomProject(seed: number): Project {
  const r = rng(seed);
  const p = newProject(`fuzz ${seed}`);
  const sys: SystemType[] = ['hollow', 'skin-web', 'parallel', 'interleaved', 'linked', 'chained'];
  const n = 2 + Math.floor(r() * 4);
  const pt = () => ({ x: 10 + r() * 100, y: 10 + r() * 100 });
  for (let i = 0; i < n; i++) {
    const kind = Math.floor(r() * 6);
    let shape: Shape;
    if (kind === 0 || kind === 5) {
      const a = pt();
      const b = pt();
      shape = { type: 'path', nodes: [a, b], closed: false };
    } else if (kind === 1) {
      const a = pt();
      shape = { type: 'path', nodes: [a, { x: a.x + 20 + r() * 20, y: a.y }, { x: a.x + 20 + r() * 20, y: a.y + 20 + r() * 20 }], closed: false };
    } else if (kind === 2) shape = { type: 'rect', cx: 30 + r() * 60, cy: 30 + r() * 60, w: 25 + r() * 40, h: 25 + r() * 40, rot: r() * 90 };
    else if (kind === 3) shape = { type: 'circle', cx: 30 + r() * 60, cy: 30 + r() * 60, r: 14 + r() * 20 };
    else shape = { type: 'path', closed: false, nodes: [{ ...pt(), hout: { x: 20, y: 10 } }, { ...pt(), hin: { x: -20, y: 10 } }] };
    const thin = r() < 0.15;
    const w = makeWall(p, shape, thin ? { kind: 'thin', systemId: 'sys_thin' } : { systemId: `sys_${sys[Math.floor(r() * sys.length)]}`, thickness: 6 + r() * 8, alignment: r() < 0.2 ? 'left' : 'center' });
    if (globalCurves.get(w).length < 15) continue;
    p.walls.push(w);
    // invalid architecture (curved tighter than the half-width) is reported, not constructed: keep the fuzz valid
    if (curvatureIssue(p, w)) p.walls.pop();
  }
  // snap a branch onto a host sometimes (junctions)
  if (p.walls.length >= 2 && r() < 0.6) {
    const host = p.walls[0];
    const c = globalCurves.get(host);
    const q = c.pts[Math.floor(c.pts.length / 2)];
    p.walls.push(makeWall(p, { type: 'path', nodes: [{ x: q.x, y: q.y }, { x: q.x + 15 + r() * 15, y: q.y + 15 + r() * 15 }], closed: false }, { systemId: `sys_${sys[Math.floor(r() * sys.length)]}` }));
  }
  for (const w of p.walls) {
    const L = globalCurves.get(w).length;
    if (r() < 0.35 && L > 40) p.openings.push(makeOpening(w.id, L * (0.3 + r() * 0.4), { width: 8 + r() * 6, sill: r() * 4, height: 8 + r() * 6, shape: (['rect', 'diamond', 'lens', 'arch'] as const)[Math.floor(r() * 4)], header: r() < 0.5 }));
    if (r() < 0.15 && L > 40) p.trims.push({ id: newId('t'), wallId: w.id, s0: L * 0.2, s1: L * 0.3, stateId: null });
  }
  if (r() < 0.3 && p.walls.length) p.topCuts.push(makeTopCut((['linear', 'stepped', 'curved'] as const)[Math.floor(r() * 3)], [p.walls[0].id], { x: 60, y: 60, angle: r() * 360, z0: 6 + r() * 4, slope: 0.5 + r(), stepLength: 10, stepHeight: 2, radius: 40 }));
  if (r() < 0.3 && p.walls.length > 2) {
    const v = { id: newId('v'), name: 'V', removed: [p.walls[1].id] };
    p.variants.push(v);
    p.assembly.sections = [
      { id: 'a', name: 'A', height: 5, stateId: 'base', end: { dx: 0, dy: 0, rot: 0, scale: 1 } },
      { id: 'b', name: 'B', height: 5, stateId: v.id, end: { dx: r() * 2, dy: 0, rot: r() * 3, scale: 1 + (r() - 0.5) * 0.06 } },
    ];
  } else p.assembly.sections[0].height = 8;
  if (r() < 0.3) p.assembly.scaleMode = 'preserve-physical';
  // invalid architecture is reported (tested separately); keep the robustness fuzz on valid designs
  for (let i = 0; i < 4 && junctionIssues(p).length; i++) {
    const bad = junctionIssues(p)[0].wallId;
    p.walls = p.walls.filter((w) => w.id !== bad);
    p.openings = p.openings.filter((o) => o.hostId !== bad);
    p.trims = p.trims.filter((t) => t.wallId !== bad);
    p.topCuts.forEach((c) => (c.wallIds = c.wallIds.filter((x) => x !== bad)));
    p.variants.forEach((v) => (v.removed = v.removed.filter((x) => x !== bad)));
  }
  return p;
}

