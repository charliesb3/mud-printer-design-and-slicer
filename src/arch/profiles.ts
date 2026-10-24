import type { Opening, TopCut, Material } from '../model/types';
import type { Vec } from '../geom/vec';

/**
 * Half width of an opening at height zz above its sill, or null when the
 * layer is not inside the opening. Shapes are host-based: width is measured
 * along the host.
 */
export function openingHalfWidth(o: Opening, zz: number): number | null {
  const H = o.height;
  const W = o.width;
  if (zz < 0 || zz > H || W <= 0 || H <= 0) return null;
  switch (o.shape) {
    case 'rect':
      return W / 2;
    case 'diamond': {
      const f = 1 - Math.abs((2 * zz) / H - 1);
      return (W / 2) * f;
    }
    case 'lens': {
      // vesica: two circular arcs through top, bottom and the side extremes
      const a = W / 2;
      const b = H / 2;
      const R = (a * a + b * b) / (2 * a);
      const y = zz - b;
      const hw = a - R + Math.sqrt(Math.max(0, R * R - y * y));
      return Math.max(0, hw);
    }
    case 'arch': {
      const r = W / 2;
      const spring = Math.max(0, H - r);
      if (zz <= spring) return r;
      const y = zz - spring;
      return Math.sqrt(Math.max(0, r * r - y * y));
    }
  }
}

export interface OpeningCheck {
  valid: boolean;
  /** largest inward jamb step per layer (in) */
  maxStep: number;
  atZ: number;
  needsHeader: boolean;
  hint: string;
}

/**
 * Self-support validation of an opening shape against layer height, Maximum
 * Overhang and the host (scale k). The closing (upper) part must step inward
 * by no more than Maximum Overhang per layer; the final closure span counts
 * as a step from each side.
 */
export function checkOpening(o: Opening, layerHeight: number, mat: Material, k = 1): OpeningCheck {
  // k: jamb-step factor (curved hosts: outer face / centreline)
  const top = o.sill + o.height;
  let maxStep = 0;
  let atZ = o.sill;
  let prev = 0;
  // layer mids in the opening
  const first = Math.floor(o.sill / layerHeight);
  const last = Math.ceil(top / layerHeight) + 1;
  for (let i = first; i <= last; i++) {
    const z = (i + 0.5) * layerHeight;
    const hw = openingHalfWidth(o, z - o.sill);
    const w = hw === null ? 0 : hw * k;
    if (w < prev) {
      const step = prev - w;
      if (step > maxStep) {
        maxStep = step;
        atZ = z;
      }
    }
    prev = w;
    if (z > top) break;
  }
  if (o.header) {
    return { valid: true, maxStep, atZ, needsHeader: false, hint: 'Supported by an explicit header.' };
  }
  const valid = maxStep <= mat.maxOverhang + 1e-9;
  let hint = '';
  if (!valid) {
    if (o.shape === 'rect') hint = `Flat top spans ${(o.width * k).toFixed(1)} in — add a header or use a Diamond/Lens/Arch shape.`;
    else if (o.shape === 'arch')
      hint = `Arch crown closes ${maxStep.toFixed(2)} in per side in one layer (limit ${mat.maxOverhang} in) — use a Lens/Diamond, a narrower opening, or a header.`;
    if (k > 1.001) hint += ` (includes ×${k.toFixed(2)} for the curved host's outer face)`;
    else
      hint = `Jambs step ${maxStep.toFixed(2)} in per layer near z=${atZ.toFixed(1)} (limit ${mat.maxOverhang} in) — make it taller, narrower, or add a header.`;
    if (k > 1.001) hint += ` Includes ×${k.toFixed(2)} for the curved host's outer face.`;
  } else hint = `Self-supporting: max step ${maxStep.toFixed(2)} in ≤ ${mat.maxOverhang} in${k > 1.001 ? ` (outer face of the curved host)` : ''}.`;
  return { valid, maxStep, atZ, needsHeader: !valid && o.shape === 'rect', hint };
}

/** Top-cut height at a design-plan point. */
export function cutTop(c: TopCut, p: Vec): number {
  const a = (c.angle * Math.PI) / 180;
  const d = (p.x - c.x) * Math.cos(a) + (p.y - c.y) * Math.sin(a);
  switch (c.kind) {
    case 'linear':
      return c.z0 + c.slope * d;
    case 'stepped':
      return c.z0 + c.stepHeight * Math.floor(d / Math.max(1e-6, c.stepLength));
    case 'curved': {
      const R = Math.max(1e-6, c.radius);
      if (Math.abs(d) >= R) return c.z0 - R;
      return c.z0 - (R - Math.sqrt(R * R - d * d));
    }
  }
}
