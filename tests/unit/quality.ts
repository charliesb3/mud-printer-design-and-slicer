import type { Project } from '../../src/model/types';
import { evaluateLayer } from '../../src/arch/layer';
import { envelopePieces, pointInRings, distToRings } from '../../src/arch/envelope';
import type { LayerResult } from '../../src/engine/pipeline';

/** Worst distance (in) by which a bead centreline leaves the architectural envelope at its layer. */
export function worstEscape(p: Project, layers: LayerResult[]): { d: number; layer: number; x: number; y: number } {
  let worst = { d: 0, layer: -1, x: 0, y: 0 };
  for (const L of layers) {
    const pieces = envelopePieces(evaluateLayer(p, L.index));
    for (const b of L.beads)
      for (const q of b.pts) {
        if (pieces.some((pc) => pointInRings(q, pc.rings))) continue;
        let d = Infinity;
        for (const pc of pieces) d = Math.min(d, distToRings(q, pc.rings));
        if (d > worst.d) worst = { d, layer: L.index, x: q.x, y: q.y };
      }
  }
  return worst;
}

/** Total bead length vs total printed length (exact retrace / omission check). */
export function lengths(L: LayerResult) {
  const len = (pts: { x: number; y: number }[]) => pts.slice(1).reduce((a, q, i) => a + Math.hypot(q.x - pts[i].x, q.y - pts[i].y), 0);
  const beads = L.beads.reduce((a, b) => a + len(b.pts), 0);
  const printed = L.runs.filter((r) => r.kind === 'print').reduce((a, r) => a + len(r.pts), 0);
  const travels = L.runs.filter((r) => r.kind === 'travel').length;
  return { beads, printed, travels };
}
