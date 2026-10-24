import type { Project } from './types';
import { newProject, defaultSystem } from './defaults';

export const FILE_FORMAT = 'mud-designer-project';
export const FILE_VERSION = 1;

/** .muddesign: authoring intent only (no generated construction / plans). */
export function serializeProject(p: Project): string {
  return JSON.stringify({ ...p, format: FILE_FORMAT, version: FILE_VERSION, savedAt: new Date().toISOString() }, null, 2);
}

export class ProjectFormatError extends Error {}

export function parseProject(text: string): Project {
  let doc: any;
  try {
    doc = JSON.parse(text);
  } catch (e) {
    throw new ProjectFormatError(`Not valid JSON: ${(e as Error).message}`);
  }
  if (!doc || typeof doc !== 'object') throw new ProjectFormatError('Not a project file.');
  if (doc.format === 'mudprinter-job') throw new ProjectFormatError('This is a print job (.mudjob), not an editable design.');
  if (doc.format !== FILE_FORMAT) throw new ProjectFormatError(`Unknown format "${doc.format}" (expected ${FILE_FORMAT}). Old Designer files are not supported.`);
  if (typeof doc.version !== 'number' || doc.version > FILE_VERSION) throw new ProjectFormatError(`Unsupported version ${doc.version}.`);
  const base = newProject(doc.name ?? 'Untitled');
  const p: Project = {
    ...base,
    ...doc,
    format: FILE_FORMAT,
    version: 1,
    machine: { ...base.machine, ...(doc.machine ?? {}) },
    material: { ...base.material, ...(doc.material ?? {}) },
    assembly: { ...base.assembly, ...(doc.assembly ?? {}) },
    routing: { ...base.routing, ...(doc.routing ?? {}) },
  };
  for (const k of ['walls', 'variants', 'openings', 'trims', 'topCuts', 'connectedCrossings', 'systems'] as const) {
    if (!Array.isArray((p as any)[k])) throw new ProjectFormatError(`"${k}" must be a list.`);
  }
  if (!p.systems.length) p.systems = base.systems;
  for (const w of p.walls) if (w.endShape !== 'round') w.endShape = 'square';
  for (const s of p.systems) Object.assign(s, { ...defaultSystem(s.type, s.id), ...s });
  const ids = new Set(p.walls.map((w) => w.id));
  if (ids.size !== p.walls.length) throw new ProjectFormatError('Duplicate wall ids.');
  delete (p as any).savedAt;
  return p;
}
