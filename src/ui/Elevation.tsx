import { useEffect, useRef, useMemo, useDeferredValue } from 'react';
import { useStore } from './store';
import { evaluateLayer, layerCount, newTopologyCache, CurveCache } from '../arch/layer';

/**
 * Unrolled elevation of one wall: horizontal = arc length along the host,
 * vertical = Z. Each layer's territory intervals are drawn, so openings
 * (diamond / lens / arch), cuts and variant changes read directly.
 */
export function Elevation() {
  const ref = useRef<HTMLCanvasElement>(null);
  const wrap = useRef<HTMLDivElement>(null);
  const project = useStore((s) => s.project);
  const sel = useStore((s) => s.sel);
  const layer = useStore((s) => s.layer);
  const gen = useStore((s) => s.gen);
  const p = useDeferredValue(project);
  const wallId = sel.walls[0] ?? (sel.opening ? p.openings.find((o) => o.id === sel.opening)?.hostId : undefined) ?? p.walls[0]?.id;
  const rows = useMemo(() => {
    if (!wallId) return [];
    const N = layerCount(p);
    const topo = newTopologyCache();
    const curves = new CurveCache();
    const out: { i: number; L: number; iv: [number, number, string, string][] }[] = [];
    for (let i = 0; i < N; i++) {
      const a = evaluateLayer(p, i, topo, curves);
      const wl = a.walls.get(wallId);
      if (!wl) {
        out.push({ i, L: 0, iv: [] });
        continue;
      }
      const Lr = wl.world.length / wl.k;
      const iv: [number, number, string, string][] = [];
      for (const x of wl.intervals) {
        const a = x.s0 / wl.k;
        const b = x.s1 / wl.k;
        // closed hosts: an interval may wrap past the seam — draw both parts
        if (b > Lr + 1e-9) {
          iv.push([a, Lr, x.b0?.kind ?? 'loop', 'seam']);
          iv.push([0, b - Lr, 'seam', x.b1?.kind ?? 'loop']);
        } else iv.push([a, b, x.b0?.kind ?? 'loop', x.b1?.kind ?? 'loop']);
      }
      out.push({ i, L: wl.world.length, iv });
    }
    return out;
  }, [p, wallId]);

  useEffect(() => {
    const cv = ref.current;
    const el = wrap.current;
    if (!cv || !el) return;
    const dpr = window.devicePixelRatio || 1;
    const W = el.clientWidth;
    const H = el.clientHeight;
    cv.width = W * dpr;
    cv.height = H * dpr;
    cv.style.width = W + 'px';
    cv.style.height = H + 'px';
    const g = cv.getContext('2d')!;
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.fillStyle = '#f7f6f2';
    g.fillRect(0, 0, W, H);
    const w = project.walls.find((x) => x.id === wallId);
    if (!w || rows.length === 0) {
      g.fillStyle = '#555';
      g.fillText('Select a wall to see its unrolled elevation.', 20, 30);
      return;
    }
    const lh = project.assembly.layerHeight;
    const maxL = Math.max(1, ...rows.flatMap((r) => r.iv.map((x) => x[1])), ...rows.map((r) => r.L));
    const Ht = rows.length * lh;
    const sc = Math.min((W - 80) / maxL, (H - 70) / Ht);
    const X = (s: number) => 50 + s * sc;
    const Y = (z: number) => H - 40 - z * sc;
    g.strokeStyle = '#ddd';
    for (let z = 0; z <= Ht + 1e-9; z += 6) {
      g.beginPath();
      g.moveTo(40, Y(z));
      g.lineTo(W - 20, Y(z));
      g.stroke();
      g.fillStyle = '#888';
      g.font = '10px system-ui';
      g.fillText(`${z}`, 14, Y(z) + 3);
    }
    const findings = gen.result?.findings.filter((f) => f.wallIds.includes(wallId)) ?? [];
    for (const r of rows) {
      for (const [a, b, ka, kb] of r.iv) {
        g.fillStyle = r.i === layer ? '#1d4ed8' : '#b9a57c';
        g.fillRect(X(a), Y((r.i + 1) * lh), Math.max(0.5, (b - a) * sc), Math.max(0.6, lh * sc - 0.4));
        void ka;
        void kb;
      }
    }
    g.fillStyle = '#d0021b';
    for (const f of findings) {
      g.beginPath();
      g.arc(30, Y(f.z), 3, 0, Math.PI * 2);
      g.fill();
    }
    g.fillStyle = '#333';
    g.font = '12px system-ui';
    g.fillText(`Unrolled elevation — ${w.name} (along host, in) · selected layer ${layer + 1}`, 50, 18);
  });

  return (
    <div ref={wrap} className="canvas-wrap" data-testid="elevation">
      <canvas ref={ref} />
    </div>
  );
}
