// Render one layer of each Wall System on a few host shapes for visual inspection.
import fs from 'node:fs';
import { newProject, makeWall } from '../src/model/defaults';
import type { Shape, SystemType } from '../src/model/types';
import { evaluateLayer } from '../src/arch/layer';
import { generateLayer } from '../src/construct/layerGen';
import { toSvg } from './debugSvg';

const out = process.argv[2] ?? 'artifacts/tmp';
const shapes: Record<string, Shape> = {
  straight: { type: 'path', nodes: [{ x: 10, y: 60 }, { x: 110, y: 60 }], closed: false },
  rect: { type: 'rect', cx: 60, cy: 60, w: 80, h: 50, rot: 0 },
  circle: { type: 'circle', cx: 60, cy: 60, r: 35 },
  scurve: { type: 'path', closed: false, nodes: [{ x: 10, y: 40, hout: { x: 30, y: 0 } }, { x: 60, y: 70, hin: { x: -25, y: 0 }, hout: { x: 25, y: 0 }, smooth: true }, { x: 110, y: 40, hin: { x: -30, y: 0 } }] },
};
const systems: SystemType[] = (process.argv[3]?.split(',') as SystemType[]) ?? ['hollow', 'skin-web', 'parallel', 'interleaved', 'linked', 'chained', 'thin'];
for (const sysT of systems) {
  for (const [name, shape] of Object.entries(shapes)) {
    const p = newProject();
    const w = makeWall(p, shape, { systemId: `sys_${sysT}`, kind: sysT === 'thin' ? 'thin' : 'thick' });
    p.walls.push(w);
    const arch = evaluateLayer(p, 0);
    const g = generateLayer(p, arch, null);
    fs.writeFileSync(`${out}/sys_${sysT}_${name}.svg`, toSvg([{ beads: g.beads }], { title: `${sysT} ${name} beads=${g.beads.length}` }, 700));
  }
}
