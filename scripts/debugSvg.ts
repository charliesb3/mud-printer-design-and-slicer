import type { Bead } from '../src/construct/types';
import type { Vec } from '../src/geom/vec';

export interface SvgLayer { beads: Bead[]; color?: string; width?: number; opacity?: number }

export function toSvg(layers: SvgLayer[], extra: { polys?: Vec[][]; dots?: Vec[]; title?: string } = {}, px = 1000): string {
  const all: Vec[] = [];
  layers.forEach((l) => l.beads.forEach((b) => all.push(...b.pts)));
  (extra.polys ?? []).forEach((p) => all.push(...p));
  const minX = Math.min(...all.map((p) => p.x)) - 3, maxX = Math.max(...all.map((p) => p.x)) + 3;
  const minY = Math.min(...all.map((p) => p.y)) - 3, maxY = Math.max(...all.map((p) => p.y)) + 3;
  const sc = px / Math.max(maxX - minX, maxY - minY);
  const W = Math.ceil((maxX - minX) * sc), H = Math.ceil((maxY - minY) * sc) + 30;
  const X = (x: number) => ((x - minX) * sc).toFixed(2);
  const Y = (y: number) => (H - 30 - (y - minY) * sc).toFixed(2);
  const pal: Record<string, string> = { lane: '#1f6feb', strand: '#2da44e', cap: '#bf3989', web: '#d4a72c', connector: '#e5534b', coil: '#8250df' };
  let s = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" style="background:#fff">`;
  for (const p of extra.polys ?? []) s += `<polygon points="${p.map((q) => X(q.x) + ',' + Y(q.y)).join(' ')}" fill="#eee" stroke="#bbb"/>`;
  for (const l of layers) {
    for (const b of l.beads) {
      const col = l.color ?? pal[b.role] ?? '#000';
      s += `<polyline points="${b.pts.map((q) => X(q.x) + ',' + Y(q.y)).join(' ')}" fill="none" stroke="${col}" stroke-width="${l.width ?? Math.max(1, sc * 1.0 * 0.6)}" stroke-opacity="${l.opacity ?? 0.85}" stroke-linejoin="round" stroke-linecap="round"/>`;
    }
  }
  for (const d of extra.dots ?? []) s += `<circle cx="${X(d.x)}" cy="${Y(d.y)}" r="3" fill="#000"/>`;
  if (extra.title) s += `<text x="8" y="${H - 10}" font-family="sans-serif" font-size="14">${extra.title}</text>`;
  return s + '</svg>';
}
