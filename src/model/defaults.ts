import type { Project, WallSystem, SystemType, Wall, Shape, Transform2, Section, Opening, TopCut } from './types';
import { BASE } from './types';

let counter = 0;
export function newId(prefix: string): string {
  counter = (counter + 1) % 1e6;
  const rnd = Math.random().toString(36).slice(2, 8);
  return `${prefix}_${Date.now().toString(36)}${counter.toString(36)}${rnd}`;
}

export const SYSTEM_LABEL: Record<SystemType, string> = {
  hollow: 'Hollow',
  'skin-web': 'Skin + Web',
  parallel: 'Parallel Walls',
  interleaved: 'Interleaved Waves',
  linked: 'Linked Waves',
  chained: 'Chained Loop',
  thin: 'THIN',
};

export function defaultSystem(type: SystemType, id?: string): WallSystem {
  return {
    id: id ?? `sys_${type}`,
    name: SYSTEM_LABEL[type],
    type,
    webAngle: 45,
    pathCount: type === 'parallel' ? 3 : 2,
    wavelength: 0,
    endStyle: type === 'interleaved' || type === 'linked' ? 'looped' : 'rounded',
    variation: 0,
  };
}

export const IDENTITY: Transform2 = { dx: 0, dy: 0, rot: 0, scale: 1 };

export function defaultSection(height = 24, stateId = BASE, name = 'Section 1'): Section {
  return { id: newId('sec'), name, height, stateId, end: { ...IDENTITY } };
}

export function newProject(name = 'Untitled'): Project {
  const types: SystemType[] = ['hollow', 'skin-web', 'parallel', 'interleaved', 'linked', 'chained', 'thin'];
  return {
    format: 'mud-designer-project',
    version: 1,
    name,
    units: 'in',
    machine: { envelopeX: 120, envelopeY: 120, grid: 12, liftZ: 18, printSpeed: 600, travelSpeed: 1200 },
    material: { beadWidth: 1.0, contactOverlap: 0.15, parallelOverlap: 0.2, maxOverhang: 0.35 },
    walls: [],
    variants: [],
    openings: [],
    trims: [],
    junctions: {},
    connectedCrossings: [],
    systems: types.map((t) => defaultSystem(t)),
    defaultSystemId: 'sys_hollow',
    assembly: { layerHeight: 0.5, scaleMode: 'scale-construction', center: { x: 60, y: 60 }, sections: [defaultSection(24)] },
    topCuts: [],
    routing: { start: null, direction: 'auto' },
  };
}

export function makeWall(p: Project, shape: Shape, over: Partial<Wall> = {}): Wall {
  const n = p.walls.length + 1;
  return {
    id: newId('w'),
    name: `Wall ${n}`,
    shape,
    kind: 'thick',
    thickness: 10,
    alignment: 'center',
    cornerStyle: 'miter',
    endShape: 'square',
    systemId: p.defaultSystemId,
    origin: BASE,
    ...over,
  };
}

export function makeOpening(hostId: string, s: number, over: Partial<Opening> = {}): Opening {
  return {
    id: newId('op'),
    hostId,
    s,
    width: 24,
    sill: 0,
    height: 30,
    shape: 'rect',
    header: false,
    transform: 'plumb',
    stateId: null,
    ...over,
  };
}

export function makeTopCut(kind: TopCut['kind'], wallIds: string[], over: Partial<TopCut> = {}): TopCut {
  return {
    id: newId('cut'),
    name: kind === 'linear' ? 'Linear cut' : kind === 'stepped' ? 'Stepped cut' : 'Curved cut',
    kind,
    wallIds,
    x: 60,
    y: 60,
    angle: 0,
    z0: 18,
    slope: 0.2,
    stepLength: 12,
    stepHeight: 3,
    radius: 30,
    ...over,
  };
}

export function clone<T>(x: T): T {
  return JSON.parse(JSON.stringify(x));
}
