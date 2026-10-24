import type { Project } from '../model/types';

function stable(v: unknown): string {
  if (v === null || typeof v !== 'object') return JSON.stringify(v);
  if (Array.isArray(v)) return '[' + v.map(stable).join(',') + ']';
  const o = v as Record<string, unknown>;
  return '{' + Object.keys(o).sort().map((k) => JSON.stringify(k) + ':' + stable(o[k])).join(',') + '}';
}

export function hashString(s: string): string {
  // FNV-1a 53-bit-ish via two 32-bit lanes
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 16777619);
    h2 = Math.imul(h2 ^ c, 2246822507);
  }
  return (h1 >>> 0).toString(16).padStart(8, '0') + (h2 >>> 0).toString(16).padStart(8, '0');
}

/** Architecture: everything that shapes wall territory through Z. */
export function archHash(p: Project): string {
  return hashString(stable({ w: p.walls.map((w) => ({ ...w, systemId: undefined, name: undefined })), v: p.variants, o: p.openings, t: p.trims, j: p.junctions, a: p.assembly, c: p.topCuts, m: p.material }));
}

/** Construction + routing: architecture plus Wall Systems and routing preferences. */
export function constructionHash(p: Project): string {
  return hashString(stable({ a: archHash(p), s: p.systems, ws: p.walls.map((w) => [w.id, w.systemId]), x: p.connectedCrossings, r: p.routing }));
}

/** Plan: construction plus lift limits. */
export function planHash(p: Project): string {
  return hashString(stable({ c: constructionHash(p), lift: p.machine.liftZ }));
}

export function timingHash(p: Project): string {
  return hashString(stable({ p: planHash(p), s: [p.machine.printSpeed, p.machine.travelSpeed] }));
}
