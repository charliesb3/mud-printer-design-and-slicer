import type { LayerArch, Chain, Interval } from './layer';
import { chainToWall } from './layer';
import { project } from '../geom/curve';
import { offsetPath, offsetLoop } from '../geom/offset';
import { Vec, closestOnSegment } from '../geom/vec';
import { fitEnd } from '../construct/chainGen';
import { mapST, tangentAt } from '../construct/mapping';
import { mul } from '../geom/vec';

/** Architectural envelope piece: one territory interval as rings (outer + optional hole). */
export interface EnvPiece {
  chainId: string;
  wallIds: string[];
  rings: Vec[][];
}

function faceLine(ch: Chain, iv: Interval, t: number): Vec[] {
  const C = ch.curve;
  const L = C.length;
  let pts: Vec[];
  if (C.closed) pts = offsetPath(C, iv.s0, iv.s1, t, ch.joinAt);
  else {
    const a = Math.max(0, iv.s0);
    const b = Math.min(L, iv.s1);
    pts = b > a ? offsetPath(C, a, b, t, ch.joinAt) : [mapST(C, a, t), mapST(C, b, t)];
  }
  if (iv.b0) pts = fitEnd(pts, true, iv.b0.pR, iv.b0.pL, mul(tangentAt(C, iv.s0), -1), ch.width);
  if (iv.b1) pts = fitEnd(pts, false, iv.b1.pR, iv.b1.pL, tangentAt(C, iv.s1), ch.width);
  return pts;
}

function sOnChain(ch: Chain, q: Vec): number {
  return project(ch.curve, q).s;
}
function trimTo(pts: Vec[], ch: Chain, sMax: number): Vec[] {
  const kept = pts.filter((q) => sOnChain(ch, q) <= sMax + 1e-6);
  return kept.length >= 2 ? kept : pts;
}
function trimFrom(pts: Vec[], ch: Chain, sMin: number): Vec[] {
  const kept = pts.filter((q) => sOnChain(ch, q) >= sMin - 1e-6);
  return kept.length >= 2 ? kept : pts;
}

export function envelopePieces(arch: LayerArch): EnvPiece[] {
  const out: EnvPiece[] = [];
  for (const ch of arch.chains) {
    const wallIds = ch.parts.map((p) => p.wallId);
    const tL = ch.center + ch.width / 2;
    const tR = ch.center - ch.width / 2;
    for (const iv of ch.intervals) {
      if (iv.loop) {
        out.push({ chainId: ch.id, wallIds, rings: [offsetLoop(ch.curve, tL, ch.joinAt), offsetLoop(ch.curve, tR, ch.joinAt)] });
        continue;
      }
      let left = faceLine(ch, iv, tL);
      let right = faceLine(ch, iv, tR);
      // rounded architectural free ends: a half-disc within the wall's length
      const roundAt = (b: Interval['b0'], s: number) => {
        if (!b || b.kind !== 'free') return false;
        const w = arch.walls.get(chainToWall(ch, s).wallId)?.wall;
        return w?.endShape === 'round';
      };
      const r = ch.width / 2;
      const arc = (sC: number, dir: 1 | -1): Vec[] => {
        const pts: Vec[] = [];
        for (let k = 0; k <= 24; k++) {
          const th = -Math.PI / 2 + (Math.PI * k) / 24;
          pts.push(mapST(ch.curve, sC + dir * r * Math.cos(th), ch.center + r * Math.sin(th)));
        }
        return pts;
      };
      let endCap: Vec[] = [];
      let startCap: Vec[] = [];
      if (roundAt(iv.b1, iv.s1 - 1e-6) && iv.s1 - iv.s0 > 2 * r) {
        right = trimTo(right, ch, iv.s1 - r);
        left = trimTo(left, ch, iv.s1 - r);
        endCap = arc(iv.s1 - r, 1);
      }
      if (roundAt(iv.b0, iv.s0 + 1e-6) && iv.s1 - iv.s0 > 2 * r) {
        right = trimFrom(right, ch, iv.s0 + r);
        left = trimFrom(left, ch, iv.s0 + r);
        startCap = arc(iv.s0 + r, -1).reverse();
      }
      const ring = [...right, ...endCap, ...left.slice().reverse(), ...startCap];
      ring.push({ ...ring[0] });
      out.push({ chainId: ch.id, wallIds, rings: [ring] });
    }
  }
  return out;
}

export function pointInRings(p: Vec, rings: Vec[][]): boolean {
  let inside = false;
  for (const r of rings) {
    for (let i = 0, j = r.length - 1; i < r.length; j = i++) {
      const a = r[i];
      const b = r[j];
      if (a.y > p.y !== b.y > p.y && p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x) inside = !inside;
    }
  }
  return inside;
}

export function distToRings(p: Vec, rings: Vec[][]): number {
  let best = Infinity;
  for (const r of rings)
    for (let i = 0; i + 1 < r.length; i++) {
      const d = closestOnSegment(p, r[i], r[i + 1]).d2;
      if (d < best) best = d;
    }
  return Math.sqrt(best);
}

/** Sample a ring every `step` inches. */
export function sampleRing(r: Vec[], step: number): Vec[] {
  const out: Vec[] = [];
  for (let i = 0; i + 1 < r.length; i++) {
    const a = r[i];
    const b = r[i + 1];
    const L = Math.hypot(b.x - a.x, b.y - a.y);
    const n = Math.max(1, Math.ceil(L / step));
    for (let k = 0; k < n; k++) out.push({ x: a.x + ((b.x - a.x) * k) / n, y: a.y + ((b.y - a.y) * k) / n });
  }
  return out;
}


/** Spatial index over ring segments: near-distance queries and even-odd containment. */
class RingIndex {
  private cells = new Map<string, [Vec, Vec][]>();
  private rows = new Map<number, [Vec, Vec][]>();
  constructor(pieces: EnvPiece[], private cell = 2) {
    for (const pc of pieces)
      for (const r of pc.rings)
        for (let i = 0; i + 1 < r.length; i++) {
          const a = r[i];
          const b = r[i + 1];
          const x0 = Math.floor(Math.min(a.x, b.x) / cell);
          const x1 = Math.floor(Math.max(a.x, b.x) / cell);
          const y0 = Math.floor(Math.min(a.y, b.y) / cell);
          const y1 = Math.floor(Math.max(a.y, b.y) / cell);
          for (let x = x0; x <= x1; x++)
            for (let y = y0; y <= y1; y++) {
              const k = `${x},${y}`;
              if (!this.cells.has(k)) this.cells.set(k, []);
              this.cells.get(k)!.push([a, b]);
            }
          for (let y = y0; y <= y1; y++) {
            if (!this.rows.has(y)) this.rows.set(y, []);
            this.rows.get(y)!.push([a, b]);
          }
        }
  }
  /** true when some boundary segment is within `d` of p */
  near(p: Vec, d: number): boolean {
    const gx = Math.floor(p.x / this.cell);
    const gy = Math.floor(p.y / this.cell);
    const r = Math.ceil(d / this.cell);
    const d2 = d * d;
    for (let dx = -r; dx <= r; dx++)
      for (let dy = -r; dy <= r; dy++) {
        const segs = this.cells.get(`${gx + dx},${gy + dy}`);
        if (segs) for (const [a, b] of segs) if (closestOnSegment(p, a, b).d2 <= d2) return true;
      }
    return false;
  }
  /** distance to the nearest boundary within `max` (else max) */
  dist(p: Vec, max: number): number {
    const gx = Math.floor(p.x / this.cell);
    const gy = Math.floor(p.y / this.cell);
    const r = Math.ceil(max / this.cell);
    let best = max * max;
    for (let dx = -r; dx <= r; dx++)
      for (let dy = -r; dy <= r; dy++) {
        const segs = this.cells.get(`${gx + dx},${gy + dy}`);
        if (segs) for (const [a, b] of segs) best = Math.min(best, closestOnSegment(p, a, b).d2);
      }
    return Math.sqrt(best);
  }
  /** even-odd containment over all rings (ray toward +x) */
  inside(p: Vec): boolean {
    const segs = this.rows.get(Math.floor(p.y / this.cell)) ?? [];
    let c = false;
    for (const [a, b] of segs) {
      if (a.y > p.y !== b.y > p.y && p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x) c = !c;
    }
    return c;
  }
}

function signature(pieces: EnvPiece[]): string {
  return pieces
    .map((pc) => pc.rings.map((r) => `${r.length}:${r.reduce((a, q) => a + q.x * 1.37 + q.y * 0.71, 0).toFixed(4)}`).join('/'))
    .join('|');
}

export interface PrelimFinding {
  layer: number;
  z: number;
  at: Vec;
  overhang: number;
  wallIds: string[];
}

/** Preliminary (architectural) support: the envelope of layer N+1 against layer N. */
export function prelimSupport(prev: EnvPiece[], cur: EnvPiece[], layer: number, z: number, maxOverhang: number, skip?: (p: Vec) => boolean): PrelimFinding[] {
  const res: PrelimFinding[] = [];
  if (prev.length === 0) return res;
  if (signature(prev) === signature(cur)) return res; // identical envelope: nothing new to support
  const idx = new RingIndex(prev);
  for (const piece of cur) {
    let worst: PrelimFinding | null = null;
    for (const ring of piece.rings) {
      for (const p of sampleRing(ring, 0.75)) {
        if (idx.near(p, maxOverhang + 1e-6)) continue; // within reach of the boundary below
        if (idx.inside(p)) continue; // over material below
        if (skip && skip(p)) continue;
        const d = idx.dist(p, 50);
        if (!worst || d > worst.overhang) worst = { layer, z, at: p, overhang: d, wallIds: piece.wallIds };
      }
    }
    if (worst) res.push(worst);
  }
  return res;
}
