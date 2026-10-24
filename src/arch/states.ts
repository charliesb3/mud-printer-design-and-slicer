import type { Project, Wall, Opening, Trim } from '../model/types';
import { BASE } from '../model/types';

/** Walls present in a layout state. Base walls are inherited unless removed. */
export function wallsInState(p: Project, stateId: string): Wall[] {
  if (stateId === BASE) return p.walls.filter((w) => w.origin === BASE);
  const v = p.variants.find((x) => x.id === stateId);
  const removed = new Set(v?.removed ?? []);
  return p.walls.filter((w) => (w.origin === BASE && !removed.has(w.id)) || w.origin === stateId);
}

export function openingsInState(p: Project, stateId: string): Opening[] {
  return p.openings.filter((o) => o.stateId === null || o.stateId === stateId);
}

export function trimsInState(p: Project, stateId: string): Trim[] {
  return p.trims.filter((t) => t.stateId === null || t.stateId === stateId);
}

export function stateName(p: Project, stateId: string): string {
  if (stateId === BASE) return 'Base';
  return p.variants.find((v) => v.id === stateId)?.name ?? '(missing state)';
}

export function allStateIds(p: Project): string[] {
  return [BASE, ...p.variants.map((v) => v.id)];
}
