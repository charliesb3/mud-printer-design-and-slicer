// A realistic complex project used for performance, fidelity and controller checks.
import { newProject, makeWall, makeOpening, makeTopCut, newId } from '../src/model/defaults';
import type { Project, Shape } from '../src/model/types';

export function house(transitions = false): Project {
  const p = newProject('Test house');
  const L = (a: number, b: number, c: number, d: number): Shape => ({ type: 'path', nodes: [{ x: a, y: b }, { x: c, y: d }], closed: false });
  const add = (shape: Shape, over: any = {}) => {
    const w = makeWall(p, shape, over);
    p.walls.push(w);
    return w;
  };
  // perimeter (interleaved woven shell)
  const s = add(L(8, 8, 112, 8), { systemId: 'sys_interleaved', name: 'South' });
  const e = add(L(112, 8, 112, 112), { systemId: 'sys_interleaved', name: 'East' });
  add(L(112, 112, 8, 112), { systemId: 'sys_interleaved', name: 'North' });
  const w = add(L(8, 112, 8, 8), { systemId: 'sys_interleaved', name: 'West' });
  // interior T walls (skin + web) and a THIN partition
  const i1 = add(L(60, 8, 60, 70), { systemId: 'sys_skin-web', name: 'Spine', thickness: 8 });
  add(L(8, 70, 60, 70), { systemId: 'sys_hollow', name: 'Cross', thickness: 8 });
  add(L(60, 40, 100, 40), { kind: 'thin', systemId: 'sys_thin', name: 'Partition' });
  // curved feature wall (chained loop) and a linked-wave screen
  add({ type: 'path', closed: false, nodes: [{ x: 70, y: 112, hout: { x: 0, y: -25 } }, { x: 112, y: 75, hin: { x: -25, y: 0 } }] }, { systemId: 'sys_chained', name: 'Curve' });
  add(L(20, 85, 45, 100), { systemId: 'sys_linked', name: 'Screen', thickness: 8 });
  // openings
  p.openings.push(makeOpening(s.id, 30, { shape: 'diamond', width: 14, sill: 4, height: 24 }));
  p.openings.push(makeOpening(e.id, 60, { shape: 'lens', width: 12, sill: 6, height: 26 }));
  p.openings.push(makeOpening(w.id, 50, { shape: 'rect', width: 24, sill: 0, height: 30, header: true }));
  p.openings.push(makeOpening(i1.id, 30, { shape: 'arch', width: 10, sill: 0, height: 26, header: true }));
  // variant above 24 in: open loft. With `transitions`, a junctioned wall is removed and the
  // gable cut reaches the corners (junctions disappear mid-height → reported, not solved).
  const screen = p.walls.find((x) => x.name === 'Screen')!;
  const v = { id: newId('var'), name: 'Loft', removed: [transitions ? p.walls[5].id : screen.id] };
  p.variants.push(v);
  p.assembly.sections = [
    { id: 's1', name: 'Ground', height: 24, stateId: 'base', end: { dx: 0, dy: 0, rot: 0, scale: 1 } },
    { id: 's2', name: 'Loft', height: 16, stateId: v.id, end: { dx: 0, dy: 0, rot: 0, scale: 1 } },
  ];
  if (transitions) p.topCuts.push(makeTopCut('curved', [e.id, w.id], { x: 60, y: 60, angle: 90, z0: 40, radius: 120 }));
  else p.topCuts.push(makeTopCut('linear', [p.walls.find((x) => x.name === 'Curve')!.id], { x: 70, y: 112, angle: 0, z0: 30, slope: 0.25 }));
  p.material.maxOverhang = 0.4;
  return p;
}
