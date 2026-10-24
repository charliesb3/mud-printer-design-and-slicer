import { useEffect, useRef } from 'react';
import { useStore } from './store';
import { useSim } from './simStore';
import { positionAt, along } from '../plan/sim';

/** Top view of the Simulation: the current layer drawn from the plan's moves up to the current time. */
export function SimTop() {
  const ref = useRef<HTMLCanvasElement>(null);
  const wrap = useRef<HTMLDivElement>(null);
  useEffect(() => {
    let raf = 0;
    const draw = () => {
      raf = requestAnimationFrame(draw);
      const cv = ref.current;
      const el = wrap.current;
      const { plan, timing, project } = useStore.getState();
      if (!cv || !el) return;
      const dpr = window.devicePixelRatio || 1;
      const W = el.clientWidth;
      const H = el.clientHeight;
      if (cv.width !== Math.round(W * dpr)) {
        cv.width = W * dpr;
        cv.height = H * dpr;
        cv.style.width = W + 'px';
        cv.style.height = H + 'px';
      }
      const g = cv.getContext('2d')!;
      g.setTransform(dpr, 0, 0, dpr, 0, 0);
      g.fillStyle = '#f7f6f2';
      g.fillRect(0, 0, W, H);
      if (!plan || !timing) return;
      const ex = project.machine.envelopeX;
      const ey = project.machine.envelopeY;
      const sc = Math.min((W - 40) / ex, (H - 40) / ey);
      const X = (x: number) => 20 + x * sc;
      const Y = (y: number) => H - 20 - y * sc;
      g.setLineDash([6, 4]);
      g.strokeStyle = '#8a7f63';
      g.strokeRect(X(0), Y(ey), ex * sc, ey * sc);
      g.setLineDash([]);
      const st = positionAt(plan, timing, useSim.getState().t);
      const L = plan.layers[st.layer];
      if (!L) return;
      // previous layer faint
      const prev = plan.layers[st.layer - 1];
      if (prev) {
        g.strokeStyle = 'rgba(0,0,0,0.12)';
        g.lineWidth = Math.max(1, project.material.beadWidth * sc);
        for (let m = prev.firstMove; m < prev.lastMove; m++) {
          const mv = plan.moves[m];
          if (mv.kind !== 'print') continue;
          g.beginPath();
          mv.pts.forEach((q, i) => (i ? g.lineTo(X(q.x), Y(q.y)) : g.moveTo(X(q.x), Y(q.y))));
          g.stroke();
        }
      }
      g.lineJoin = 'round';
      g.lineCap = 'round';
      for (let m = L.firstMove; m <= st.move && m < L.lastMove; m++) {
        const mv = plan.moves[m];
        const pts = m === st.move ? partial(mv.pts, st.f * mv.length) : mv.pts;
        if (mv.kind === 'print') {
          g.strokeStyle = 'rgba(47,111,214,0.85)';
          g.lineWidth = Math.max(1.5, project.material.beadWidth * sc * 0.8);
          g.setLineDash([]);
        } else {
          g.strokeStyle = '#e0533d';
          g.lineWidth = 1.5;
          g.setLineDash([6, 4]);
        }
        g.beginPath();
        pts.forEach((q, i) => (i ? g.lineTo(X(q.x), Y(q.y)) : g.moveTo(X(q.x), Y(q.y))));
        g.stroke();
        g.setLineDash([]);
      }
      g.fillStyle = '#d9452f';
      g.beginPath();
      g.arc(X(st.p.x), Y(st.p.y), 5, 0, Math.PI * 2);
      g.fill();
    };
    draw();
    return () => cancelAnimationFrame(raf);
  }, []);
  return (
    <div ref={wrap} className="canvas-wrap" data-testid="sim-top">
      <canvas ref={ref} />
    </div>
  );
}

function partial(pts: { x: number; y: number }[], d: number) {
  const out = [pts[0]];
  let acc = 0;
  for (let i = 1; i < pts.length; i++) {
    const l = Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y);
    if (acc + l >= d) {
      out.push(along([pts[i - 1], pts[i]], d - acc));
      return out;
    }
    acc += l;
    out.push(pts[i]);
  }
  return out;
}
