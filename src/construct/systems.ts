import type { WallSystem, Material, ScaleMode, SystemType } from '../model/types';

export interface SystemSpec {
  type: SystemType;
  /** half band of bead centres from the territory centre */
  h: number;
  /** lane offsets (relative to the territory centre) for lane-based parts */
  lanes: number[];
  /** cell (repeat) systems */
  cells: boolean;
  /** physical pitch between consecutive cell anchors */
  pitch: number;
  /** phase advance per cell */
  dphi: number;
  /** phase offset at j = 0 */
  phi0: number;
  /** strands / rows / coils count */
  count: number;
  /** wave amplitude (interleaved: h; linked: per-row a; chained: loop radius) */
  amp: number;
  /** row centres (linked/chained) relative to the territory centre */
  rows: number[];
  /** depth of a free-end cap zone (from the edge to the first anchor) */
  endZone: number;
  notes: string[];
}

export const MAX_LANES = 12;

/**
 * Physical description of a Wall System for a given territory width. Pitch and
 * wave lengths are derived from the (current) width so that Scale Construction
 * scales them with the architecture and Preserve Physical keeps them physical.
 */
export function systemSpec(sys: WallSystem, width: number, open: boolean, mat: Material, k: number, mode: ScaleMode): SystemSpec {
  const b = mat.beadWidth;
  const h = Math.max(0, width / 2 - b / 2);
  const notes: string[] = [];
  const userLen = sys.wavelength > 0 ? sys.wavelength * (mode === 'scale-construction' ? k : 1) : 0;
  const base: SystemSpec = { type: sys.type, h, lanes: [], cells: false, pitch: 0, dphi: Math.PI, phi0: 0, count: 0, amp: 0, rows: [], endZone: b, notes };
  switch (sys.type) {
    case 'thin': {
      if (open) {
        const d = (b - mat.parallelOverlap) / 2;
        return { ...base, h: d, lanes: [-d, d] };
      }
      return { ...base, h: 0, lanes: [0] };
    }
    case 'hollow':
      return { ...base, lanes: h > 1e-6 ? [-h, h] : [0] };
    case 'parallel': {
      const minSp = Math.max(0.05, b - mat.parallelOverlap);
      const maxN = Math.max(1, Math.floor((2 * h) / minSp + 1e-9) + 1);
      let n = Math.max(2, Math.min(MAX_LANES, Math.round(sys.pathCount)));
      if (n > maxN) {
        notes.push(`Parallel Walls: ${n} lanes do not fit ${width.toFixed(1)} in; using ${maxN}.`);
        n = maxN;
      }
      const lanes = n === 1 ? [0] : Array.from({ length: n }, (_, i) => -h + (2 * h * i) / (n - 1));
      return { ...base, lanes, count: n };
    }
    case 'skin-web': {
      const th = (Math.max(15, Math.min(80, sys.webAngle)) * Math.PI) / 180;
      const pitch = Math.max(b, (2 * h) / Math.tan(th));
      return { ...base, lanes: [-h, h], cells: true, pitch, dphi: Math.PI, phi0: 0, count: 1, amp: h, endZone: b * 1.5 };
    }
    case 'interleaved': {
      const K = Math.max(2, Math.min(4, Math.round(sys.pathCount)));
      const lambda = userLen > 0 ? userLen : 2 * Math.PI * h;
      const pitch = Math.max(2 * b, lambda / 2);
      const endZone = sys.endStyle === 'flat' ? 1.5 * b : sys.endStyle === 'looped' ? Math.max(1.4 * h, 2 * b) : Math.max(0.8 * h, 1.5 * b);
      return { ...base, cells: true, pitch, dphi: Math.PI, phi0: K === 2 ? 0 : Math.PI / (2 * K), count: K, amp: h, endZone };
    }
    case 'linked': {
      let K = Math.max(2, Math.min(4, Math.round(sys.pathCount)));
      const gap = b - mat.contactOverlap;
      let a = (2 * h - (K - 1) * gap) / (2 * K);
      while (a < b * 0.6 && K > 2) {
        K--;
        a = (2 * h - (K - 1) * gap) / (2 * K);
        notes.push(`Linked Waves: reduced to ${K} rows to fit the width.`);
      }
      a = Math.max(0.1, a);
      const D = 2 * a + gap;
      const rows = Array.from({ length: K }, (_, r) => -h + a + r * D);
      const lambda = userLen > 0 ? userLen : 2 * Math.PI * a;
      const pitch = Math.max(1.5 * b, lambda / 2);
      return { ...base, cells: true, pitch, dphi: Math.PI, phi0: Math.PI / 2, count: K, amp: a, rows, endZone: Math.max(D * 0.8, 1.5 * b) };
    }
    case 'chained': {
      const rho = Math.max(b, (2 * h + b) / 4);
      const pitch = userLen > 0 ? userLen : 1.6 * rho;
      const rows = [-(h - rho), h - rho];
      return { ...base, cells: true, pitch, dphi: 2 * Math.PI, phi0: 0, count: 2, amp: rho, rows, endZone: Math.max(rho * 1.6, 2 * b) };
    }
  }
}
