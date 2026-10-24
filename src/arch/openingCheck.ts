import type { Project, Opening } from '../model/types';
import { checkOpening, OpeningCheck } from './profiles';
import { globalCurves, wallWidth } from './layer';
import { frameAt } from '../geom/curve';
import { angleBetween } from '../geom/vec';

/**
 * Ratio between the jamb step on the outer face and on the host centreline.
 * On a curved host the convex face is longer than the centreline by
 * (R + w/2) / R, so its jambs step further per layer.
 */
export function faceFactor(p: Project, o: Opening): number {
  const w = p.walls.find((x) => x.id === o.hostId);
  if (!w) return 1;
  const c = globalCurves.get(w);
  const half = Math.max(1, o.width / 2);
  const a = frameAt(c, o.s - half).t;
  const b = frameAt(c, o.s + half).t;
  const turn = Math.abs(angleBetween(a, b));
  if (turn < 1e-6) return 1;
  const R = (2 * half) / turn;
  const width = wallWidth(p, w, 1);
  return (R + width / 2) / R;
}

export function validateOpening(p: Project, o: Opening): OpeningCheck {
  return checkOpening(o, p.assembly.layerHeight, p.material, faceFactor(p, o));
}
