import type { Project } from '../model/types';
import { evaluateLayer, layerCount, newTopologyCache, CurveCache } from './layer';
import { envelopePieces } from './envelope';

export interface FitResult {
  fits: boolean;
  bounds: { minX: number; minY: number; maxX: number; maxY: number } | null;
  over: { left: number; right: number; bottom: number; top: number };
  empty: boolean;
}

/** Preflight of the architectural envelope against the printer XY envelope (never clips). */
export function envelopeFit(p: Project, samples = 16): FitResult {
  const N = layerCount(p);
  const topo = newTopologyCache();
  const curves = new CurveCache();
  const idx = new Set<number>();
  if (N > 0) {
    for (let k = 0; k <= samples; k++) idx.add(Math.min(N - 1, Math.round(((N - 1) * k) / samples)));
    let z = 0;
    for (const s of p.assembly.sections) {
      idx.add(Math.max(0, Math.min(N - 1, Math.floor(z / p.assembly.layerHeight))));
      z += s.height;
      idx.add(Math.max(0, Math.min(N - 1, Math.floor(z / p.assembly.layerHeight) - 1)));
    }
  }
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const i of idx) {
    const arch = evaluateLayer(p, i, topo, curves);
    for (const pc of envelopePieces(arch))
      for (const r of pc.rings)
        for (const q of r) {
          if (q.x < minX) minX = q.x;
          if (q.y < minY) minY = q.y;
          if (q.x > maxX) maxX = q.x;
          if (q.y > maxY) maxY = q.y;
        }
  }
  if (!Number.isFinite(minX)) return { fits: true, bounds: null, over: { left: 0, right: 0, bottom: 0, top: 0 }, empty: true };
  const over = {
    left: Math.max(0, -minX),
    bottom: Math.max(0, -minY),
    right: Math.max(0, maxX - p.machine.envelopeX),
    top: Math.max(0, maxY - p.machine.envelopeY),
  };
  const fits = over.left + over.right + over.top + over.bottom < 1e-6;
  return { fits, bounds: { minX, minY, maxX, maxY }, over, empty: false };
}
