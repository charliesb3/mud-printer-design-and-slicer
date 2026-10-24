// Visual inspection scenarios: layer stacks and junction close-ups → SVG
import fs from 'node:fs';
import { newProject, makeWall, makeTopCut, makeOpening } from '../src/model/defaults';
import type { Project, Shape } from '../src/model/types';
import { generate } from '../src/engine/pipeline';
import { toSvg } from './debugSvg';
import type { Bead } from '../src/construct/types';

const out = process.argv[2] ?? 'artifacts/tmp';
const only = process.argv[3]?.split(',');
const line = (a: number, b: number, c: number, d: number): Shape => ({ type: 'path', nodes: [{ x: a, y: b }, { x: c, y: d }], closed: false });

function stack(name: string, p: Project, layers: number[], dy: number) {
  const g = generate(p);
  const beads: Bead[] = [];
  layers.forEach((li, k) => {
    for (const b of g.layers[li]?.beads ?? []) beads.push({ ...b, pts: b.pts.map((q) => ({ x: q.x, y: q.y + k * dy })) });
  });
  const dots = layers.flatMap((li, k) => g.findings.filter((f) => f.layer === li).map((f) => ({ x: f.x, y: f.y + k * dy })));
  fs.writeFileSync(`${out}/sc_${name}.svg`, toSvg([{ beads }], { dots, title: `${name}: layers ${layers.map((l) => l + 1).join(',')} · findings ${g.findings.length} · notes ${g.notes.length}` }, 900));
  return g;
}

const S: Record<string, () => void> = {
  a8_cut_left() {
    const p = newProject();
    const w = makeWall(p, line(10, 60, 110, 60), { systemId: 'sys_interleaved' });
    p.walls.push(w);
    p.topCuts.push(makeTopCut('linear', [w.id], { x: 10, y: 0, angle: 0, z0: 0, slope: 2 }));
    stack('a8_cut_left', p, [0, 4, 8, 12, 16, 20, 24, 28, 32, 36, 40, 44, 47], 14);
  },
  a8_both_expand() {
    const p = newProject();
    p.assembly.scaleMode = 'preserve-physical';
    p.assembly.center = { x: 60, y: 60 };
    p.assembly.sections = [
      { id: 'a', name: 'shrink', height: 12, stateId: 'base', end: { dx: 0, dy: 0, rot: 0, scale: 0.85 } },
      { id: 'b', name: 'grow', height: 12, stateId: 'base', end: { dx: 0, dy: 0, rot: 0, scale: 1.1 } },
    ];
    p.walls.push(makeWall(p, line(10, 60, 110, 60), { systemId: 'sys_linked' }));
    stack('a8_both_expand', p, [0, 6, 12, 18, 23, 24, 30, 36, 42, 47], 14);
  },
  diamond_interleaved() {
    const p = newProject();
    p.assembly.sections[0].height = 30;
    const w = makeWall(p, line(10, 60, 110, 60), { systemId: 'sys_interleaved' });
    p.walls.push(w);
    p.openings.push(makeOpening(w.id, 50, { shape: 'diamond', width: 14, sill: 4, height: 22 }));
    stack('diamond_interleaved', p, [6, 8, 10, 14, 18, 24, 30, 36, 42, 48, 50, 52], 14);
  },
  diamond_hollow() {
    const p = newProject();
    p.assembly.sections[0].height = 30;
    const w = makeWall(p, line(10, 60, 110, 60), { systemId: 'sys_hollow' });
    p.walls.push(w);
    p.openings.push(makeOpening(w.id, 50, { shape: 'diamond', width: 14, sill: 4, height: 22 }));
    stack('diamond_hollow', p, [7, 8, 9, 10, 14, 20, 26, 32, 40, 46, 50, 51, 52], 14);
  },
  thin_excursion() {
    const p = newProject();
    p.assembly.sections[0].height = 1;
    for (const [k, sys] of ['hollow', 'skin-web', 'interleaved', 'chained'].entries()) {
      p.walls.push(makeWall(p, line(10, 20 + 30 * k, 110, 20 + 30 * k), { systemId: `sys_${sys}` }));
      p.walls.push(makeWall(p, line(50, 20 + 30 * k, 50, 38 + 30 * k), { kind: 'thin', systemId: 'sys_thin' }));
      p.walls.push(makeWall(p, line(85, 10 + 30 * k, 85, 32 + 30 * k), { kind: 'thin', systemId: 'sys_thin' }));
    }
    stack('thin_excursion', p, [0], 0);
  },
  junctions() {
    const p = newProject();
    p.assembly.sections[0].height = 1;
    // T same system, L mixed, cross (X) of same-system arms ending at a point
    p.walls.push(makeWall(p, line(5, 20, 60, 20), { systemId: 'sys_interleaved' }));
    p.walls.push(makeWall(p, line(30, 20, 30, 50), { systemId: 'sys_interleaved' }));
    p.walls.push(makeWall(p, line(70, 20, 110, 20), { systemId: 'sys_interleaved' }));
    p.walls.push(makeWall(p, line(110, 20, 110, 55), { systemId: 'sys_hollow' }));
    const c = { x: 55, y: 85 };
    for (const [dx, dy] of [[1, 0], [0, 1], [-1, 0], [0, -1]]) p.walls.push(makeWall(p, line(c.x, c.y, c.x + 32 * dx, c.y + 22 * dy), { systemId: 'sys_interleaved' }));
    stack('junctions', p, [0], 0);
  },
  ends() {
    const p = newProject();
    p.assembly.sections[0].height = 1;
    const styles = ['flat', 'rounded', 'looped'] as const;
    styles.forEach((st, k) => {
      const id = `sys_int_${st}`;
      p.systems.push({ ...p.systems.find((s) => s.type === 'interleaved')!, id, endStyle: st });
      p.walls.push(makeWall(p, line(10, 20 + 25 * k, 80, 20 + 25 * k), { systemId: id }));
    });
    stack('ends', p, [0], 0);
  },
};
for (const [k, f] of Object.entries(S)) if (!only || only.includes(k)) f();
