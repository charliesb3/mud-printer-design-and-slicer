import { newProject, makeWall } from '../../src/model/defaults';
import type { Project, Wall, Shape } from '../../src/model/types';

export function line(x0: number, y0: number, x1: number, y1: number): Shape {
  return { type: 'path', nodes: [{ x: x0, y: y0 }, { x: x1, y: y1 }], closed: false };
}

export function poly(pts: [number, number][], closed = false): Shape {
  return { type: 'path', nodes: pts.map(([x, y]) => ({ x, y })), closed };
}

export function addWall(p: Project, shape: Shape, over: Partial<Wall> = {}): Wall {
  const w = makeWall(p, shape, over);
  p.walls.push(w);
  return w;
}

export function project(over: (p: Project) => void = () => {}): Project {
  const p = newProject('test');
  over(p);
  return p;
}
