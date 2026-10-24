import { useEffect, useRef, useState, useCallback } from 'react';
import { useStore, lifecycle, EMPTY_SEL } from './store';
import type { Project, Shape, Wall } from '../model/types';
import { BASE } from '../model/types';
import { Vec, dist, sub, add, closestOnSegment } from '../geom/vec';
import { evaluateLayer, globalCurves, stateTopology, layerCount } from '../arch/layer';
import { envelopePieces } from '../arch/envelope';
import { wallsInState, trimsInState, openingsInState } from '../arch/states';
import { makeWall, makeOpening, newId } from '../model/defaults';
import { moveShape, shapeHandles, setHandle, snapPoint, SnapResult } from './editing';
import { project as projectCurve, subPoints, pointAt } from '../geom/curve';
import { crossingKey } from '../arch/topology';
import { deleteSelection, duplicateSelection } from './actions';

interface ViewT {
  scale: number; // px per inch
  ox: number;
  oy: number;
}

const ROLE_COLORS: Record<string, string> = {
  lane: '#2f6fd6',
  strand: '#1f9d55',
  cap: '#b7287c',
  web: '#c9930a',
  connector: '#d9452f',
  coil: '#7a42d8',
};

type Drag =
  | { kind: 'pan'; sx: number; sy: number; ox: number; oy: number }
  | { kind: 'move'; start: Vec; grab: Vec; orig: Map<string, Shape>; moved: boolean }
  | { kind: 'handle'; wallId: string; handle: string; orig: Shape }
  | { kind: 'marquee'; a: Vec; b: Vec; add: boolean }
  | { kind: 'rect' | 'circle' | 'ellipse'; a: Vec; b: Vec }
  | { kind: 'trim'; wallId: string; s0: number; s1: number }
  | { kind: 'pathHandle'; idx: number; start: Vec }
  | { kind: 'opening'; id: string; hostId: string; s: number; moved: boolean }
  | { kind: 'cut'; id: string; dx: number; dy: number; moved: boolean; orig: Project; x: number; y: number };

export function PlanCanvas() {
  const ref = useRef<HTMLCanvasElement>(null);
  const wrapRef = useRef<HTMLDivElement>(null);
  const viewRef = useRef<ViewT>({ scale: 6, ox: 60, oy: 760 });
  const [, force] = useState(0);
  const redraw = useCallback(() => force((x) => x + 1), []);
  const dragRef = useRef<Drag | null>(null);
  const overrides = useRef<Map<string, Shape>>(new Map());
  const drawPts = useRef<{ x: number; y: number; hin?: Vec | null; hout?: Vec | null; smooth?: boolean }[]>([]);
  const hover = useRef<SnapResult | null>(null);
  const spaceDown = useRef(false);
  const fitted = useRef(false);
  const focusRef = useRef<{ x: number; y: number; t: number } | null>(null);
  const archCache = useRef<{ project: Project; key: string; arch: ReturnType<typeof evaluateLayer>; pieces: ReturnType<typeof envelopePieces> } | null>(null);
  const st = useStore();
  const { project, tool, sel, activeState, stage } = st;

  const toScreen = (p: Vec): Vec => {
    const v = viewRef.current;
    return { x: p.x * v.scale + v.ox, y: -p.y * v.scale + v.oy };
  };
  const toWorld = (sx: number, sy: number): Vec => {
    const v = viewRef.current;
    return { x: (sx - v.ox) / v.scale, y: -(sy - v.oy) / v.scale };
  };

  // test/automation hook: world ↔ client coordinates of this canvas
  useEffect(() => {
    (window as any).__mudView = {
      toClient: (x: number, y: number) => {
        const r = ref.current!.getBoundingClientRect();
        const q = toScreen({ x, y });
        return { x: r.left + q.x, y: r.top + q.y };
      },
      fit: () => fit(),
    };
  });

  const displayProject = (): Project => {
    if (overrides.current.size === 0) return project;
    return { ...project, walls: project.walls.map((w) => (overrides.current.has(w.id) ? { ...w, shape: overrides.current.get(w.id)! } : w)) };
  };

  const fit = useCallback(() => {
    const el = wrapRef.current;
    if (!el) return;
    const W = el.clientWidth;
    const H = el.clientHeight;
    const p = useStore.getState().project;
    let minX = 0, minY = 0, maxX = p.machine.envelopeX, maxY = p.machine.envelopeY;
    for (const w of p.walls) {
      for (const q of globalCurves.get(w).pts) {
        minX = Math.min(minX, q.x - w.thickness);
        minY = Math.min(minY, q.y - w.thickness);
        maxX = Math.max(maxX, q.x + w.thickness);
        maxY = Math.max(maxY, q.y + w.thickness);
      }
    }
    const scale = Math.min((W - 60) / (maxX - minX), (H - 60) / (maxY - minY));
    viewRef.current = { scale, ox: 30 - minX * scale + (W - 60 - (maxX - minX) * scale) / 2, oy: H - 30 + minY * scale - (H - 60 - (maxY - minY) * scale) / 2 };
    redraw();
  }, [redraw]);

  useEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => {
      if (!fitted.current) {
        fitted.current = true;
        fit();
      } else redraw();
    });
    ro.observe(el);
    const onFit = () => fit();
    const onFocus = (e: Event) => {
      const { x, y } = (e as CustomEvent).detail as { x: number; y: number };
      const W = el.clientWidth;
      const H = el.clientHeight;
      const scale = Math.max(viewRef.current.scale, 10);
      viewRef.current = { scale, ox: W / 2 - x * scale, oy: H / 2 + y * scale };
      focusRef.current = { x, y, t: Date.now() };
      redraw();
    };
    window.addEventListener('mud-fit', onFit);
    window.addEventListener('mud-focus', onFocus);
    return () => {
      ro.disconnect();
      window.removeEventListener('mud-fit', onFit);
      window.removeEventListener('mud-focus', onFocus);
    };
  }, [fit, redraw]);

  // ---------------------------------------------------------------- drawing
  useEffect(() => {
    const cv = ref.current;
    const wrap = wrapRef.current;
    if (!cv || !wrap) return;
    const dpr = window.devicePixelRatio || 1;
    const W = wrap.clientWidth;
    const H = wrap.clientHeight;
    if (cv.width !== Math.round(W * dpr) || cv.height !== Math.round(H * dpr)) {
      cv.width = Math.round(W * dpr);
      cv.height = Math.round(H * dpr);
      cv.style.width = W + 'px';
      cv.style.height = H + 'px';
    }
    const g = cv.getContext('2d')!;
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    draw(g, W, H);
  });

  function draw(g: CanvasRenderingContext2D, W: number, H: number) {
    const v = viewRef.current;
    const s = useStore.getState();
    const P = displayProject();
    g.fillStyle = '#f7f6f2';
    g.fillRect(0, 0, W, H);
    // grid
    const tl = toWorld(0, 0);
    const br = toWorld(W, H);
    const minor = s.gridStep;
    if (v.scale * minor >= 6) {
      g.strokeStyle = '#ebe8e0';
      g.lineWidth = 1;
      g.beginPath();
      for (let x = Math.floor(tl.x / minor) * minor; x <= br.x; x += minor) {
        const sx = Math.round(toScreen({ x, y: 0 }).x) + 0.5;
        g.moveTo(sx, 0);
        g.lineTo(sx, H);
      }
      for (let y = Math.floor(br.y / minor) * minor; y <= tl.y; y += minor) {
        const sy = Math.round(toScreen({ x: 0, y }).y) + 0.5;
        g.moveTo(0, sy);
        g.lineTo(W, sy);
      }
      g.stroke();
    }
    const major = P.machine.grid;
    g.strokeStyle = '#d9d4c7';
    g.beginPath();
    for (let x = Math.floor(tl.x / major) * major; x <= br.x; x += major) {
      const sx = Math.round(toScreen({ x, y: 0 }).x) + 0.5;
      g.moveTo(sx, 0);
      g.lineTo(sx, H);
    }
    for (let y = Math.floor(br.y / major) * major; y <= tl.y; y += major) {
      const sy = Math.round(toScreen({ x: 0, y }).y) + 0.5;
      g.moveTo(0, sy);
      g.lineTo(W, sy);
    }
    g.stroke();
    // printer envelope (reference only)
    const e0 = toScreen({ x: 0, y: 0 });
    const e1 = toScreen({ x: P.machine.envelopeX, y: P.machine.envelopeY });
    g.setLineDash([8, 5]);
    g.strokeStyle = '#8a7f63';
    g.lineWidth = 1.5;
    g.strokeRect(e0.x, e1.y, e1.x - e0.x, e0.y - e1.y);
    g.setLineDash([]);
    g.fillStyle = '#8a7f63';
    g.font = '11px system-ui';
    g.fillText(`Printer envelope ${P.machine.envelopeX}×${P.machine.envelopeY} in`, e0.x + 4, e1.y - 6);

    const lc = lifecycle(s);
    const designView = s.stage === 'design';
    const N = layerCount(P);
    const li = Math.max(0, Math.min(N - 1, s.layer));
    // architecture of the displayed layer, cached per project state / layer / view
    const archKey = `${designView ? 'd:' + s.activeState : 'l:' + li}`;
    let cached = archCache.current;
    if (!cached || cached.project !== P || cached.key !== archKey) {
      const a = designView ? evaluateLayer(P, 0, undefined, globalCurves, { stateId: s.activeState, identity: true }) : evaluateLayer(P, li);
      cached = { project: P, key: archKey, arch: a, pieces: envelopePieces(a) };
      archCache.current = cached;
    }
    const arch = cached.arch;
    const stateId = arch.section.stateId;

    // architectural envelope
    if (s.showEnvelope && arch.chains.length) {
      const pieces = cached.pieces;
      for (const pc of pieces) {
        const selected = pc.wallIds.some((w) => s.sel.walls.includes(w));
        g.beginPath();
        for (const r of pc.rings) {
          r.forEach((q, i) => {
            const t = toScreen(q);
            if (i === 0) g.moveTo(t.x, t.y);
            else g.lineTo(t.x, t.y);
          });
          g.closePath();
        }
        g.fillStyle = selected ? 'rgba(80,130,220,0.20)' : s.compare ? 'rgba(140,120,90,0.10)' : 'rgba(140,120,90,0.18)';
        g.fill('evenodd');
        g.strokeStyle = selected ? 'rgba(60,110,210,0.8)' : 'rgba(120,100,70,0.55)';
        g.lineWidth = 1;
        g.stroke();
      }
    }

    // generated construction at the inspected layer
    const res = s.gen.result;
    if (!designView && s.showConstruction && res && res.layers[li]) {
      const L = res.layers[li];
      const stale = lc.construction !== 'current';
      g.lineJoin = 'round';
      g.lineCap = 'round';
      const beadPx = Math.max(1, P.material.beadWidth * v.scale * (s.compare ? 0.35 : 0.8));
      for (const b of L.beads) {
        g.strokeStyle = stale ? 'rgba(120,120,120,0.55)' : ROLE_COLORS[b.role] ?? '#333';
        g.globalAlpha = stale ? 0.6 : 0.85;
        g.lineWidth = beadPx;
        g.beginPath();
        b.pts.forEach((q, i) => {
          const t = toScreen(q);
          if (i === 0) g.moveTo(t.x, t.y);
          else g.lineTo(t.x, t.y);
        });
        g.stroke();
      }
      g.globalAlpha = 1;
      if (s.showRoute) {
        // print runs as thin dark centre lines with direction ticks; travel dashed
        for (const r of L.runs) {
          g.strokeStyle = r.kind === 'print' ? '#111' : '#e0533d';
          g.setLineDash(r.kind === 'print' ? [] : [6, 4]);
          g.lineWidth = r.kind === 'print' ? 1 : 1.5;
          g.beginPath();
          r.pts.forEach((q, i) => {
            const t = toScreen(q);
            if (i === 0) g.moveTo(t.x, t.y);
            else g.lineTo(t.x, t.y);
          });
          g.stroke();
          g.setLineDash([]);
          if (r.kind === 'print' && r.pts.length) {
            const t = toScreen(r.pts[0]);
            g.fillStyle = '#111';
            g.beginPath();
            g.arc(t.x, t.y, 3.5, 0, Math.PI * 2);
            g.fill();
          }
        }
      }
      // support findings at this layer
      for (const f of res.findings.filter((x) => x.layer === li)) {
        const t = toScreen({ x: f.x, y: f.y });
        g.strokeStyle = '#d0021b';
        g.lineWidth = 2.5;
        g.beginPath();
        g.arc(t.x, t.y, 9, 0, Math.PI * 2);
        g.stroke();
      }
      if (stale) {
        g.fillStyle = 'rgba(160,60,20,0.9)';
        g.font = 'bold 13px system-ui';
        g.fillText('Construction is STALE — regenerate to see current construction', 12, H - 14);
      }
    }

    // reference paths (design coordinates in Design; transformed in other stages)
    const walls = designView ? wallsInState(P, stateId) : [];
    const trims = trimsInState(P, stateId);
    if (designView) {
      for (const w of walls) {
        const c = globalCurves.get(w);
        const selected = s.sel.walls.includes(w.id);
        g.strokeStyle = selected ? '#1d4ed8' : w.kind === 'thin' ? '#7c3aed' : '#3b3b3b';
        g.lineWidth = selected ? 2.5 : 1.5;
        g.setLineDash(w.kind === 'thin' ? [5, 3] : []);
        // trimmed portions are drawn as faint dashes (non-interactive)
        const tr = trims.filter((t) => t.wallId === w.id).map((t) => [Math.min(t.s0, t.s1), Math.max(t.s0, t.s1)]);
        g.beginPath();
        c.pts.forEach((q, i) => {
          const t = toScreen(q);
          const inTrim = tr.some(([a, b]) => c.s[i] >= a && c.s[i] <= b);
          if (i === 0 || inTrim) g.moveTo(t.x, t.y);
          else g.lineTo(t.x, t.y);
        });
        g.stroke();
        g.setLineDash([]);
        for (const [a, b] of tr) {
          const sp = subPoints(c, a, b);
          g.strokeStyle = 'rgba(200,40,40,0.45)';
          g.setLineDash([3, 4]);
          g.lineWidth = 1;
          g.beginPath();
          sp.pts.forEach((q, i) => {
            const t = toScreen(q);
            if (i === 0) g.moveTo(t.x, t.y);
            else g.lineTo(t.x, t.y);
          });
          g.stroke();
          g.setLineDash([]);
        }
        // direction arrow at the start
        if (selected && !c.closed) {
          const p0 = toScreen(c.pts[0]);
          g.fillStyle = '#1d4ed8';
          g.beginPath();
          g.arc(p0.x, p0.y, 3, 0, Math.PI * 2);
          g.fill();
        }
      }
      // openings (as host spans)
      for (const o of openingsInState(P, stateId)) {
        const w = P.walls.find((x) => x.id === o.hostId);
        if (!w || !walls.includes(w)) continue;
        const c = globalCurves.get(w);
        const sp = subPoints(c, o.s - o.width / 2, o.s + o.width / 2);
        g.strokeStyle = s.sel.opening === o.id ? '#ea580c' : '#f59e0b';
        g.lineWidth = Math.max(4, w.thickness * v.scale * 0.5);
        g.globalAlpha = 0.65;
        g.beginPath();
        sp.pts.forEach((q, i) => {
          const t = toScreen(q);
          if (i === 0) g.moveTo(t.x, t.y);
          else g.lineTo(t.x, t.y);
        });
        g.stroke();
        g.globalAlpha = 1;
        const m = toScreen(pointAt(c, o.s));
        g.fillStyle = '#9a3412';
        g.font = '10px system-ui';
        g.fillText(o.shape === 'rect' ? 'opening' : o.shape, m.x + 6, m.y - 6);
      }
      // junctions and crossings
      const topo = stateTopology(P, stateId);
      for (const j of topo.junctions) {
        const t = toScreen(j.point);
        g.fillStyle = s.sel.junction === j.key ? '#1d4ed8' : '#fff';
        g.strokeStyle = '#0f766e';
        g.lineWidth = 2;
        g.beginPath();
        g.arc(t.x, t.y, 5, 0, Math.PI * 2);
        g.fill();
        g.stroke();
      }
      for (const c of topo.crossings) {
        const t = toScreen(c.point);
        const connected = P.connectedCrossings.includes(crossingKey(c.a, c.b));
        g.strokeStyle = s.sel.crossing === c.key ? '#1d4ed8' : connected ? '#0f766e' : '#9ca3af';
        g.lineWidth = 2;
        g.beginPath();
        g.moveTo(t.x - 5, t.y - 5);
        g.lineTo(t.x + 5, t.y + 5);
        g.moveTo(t.x + 5, t.y - 5);
        g.lineTo(t.x - 5, t.y + 5);
        g.stroke();
        if (connected) {
          g.beginPath();
          g.arc(t.x, t.y, 7, 0, Math.PI * 2);
          g.stroke();
        }
      }
      // handles of the single selected wall
      if (s.sel.walls.length === 1 && s.tool === 'select') {
        const w = P.walls.find((x) => x.id === s.sel.walls[0]);
        if (w) {
          for (const h of shapeHandles(w.shape)) {
            const t = toScreen(h.p);
            if (h.anchor) {
              const a = toScreen(h.anchor);
              g.strokeStyle = '#60a5fa';
              g.lineWidth = 1;
              g.beginPath();
              g.moveTo(a.x, a.y);
              g.lineTo(t.x, t.y);
              g.stroke();
            }
            g.fillStyle = h.kind === 'hin' || h.kind === 'hout' ? '#93c5fd' : '#fff';
            g.strokeStyle = '#1d4ed8';
            g.lineWidth = 1.5;
            const r = h.kind === 'center' ? 4 : 4.5;
            if (h.kind === 'hin' || h.kind === 'hout') {
              g.beginPath();
              g.arc(t.x, t.y, r, 0, Math.PI * 2);
              g.fill();
              g.stroke();
            } else {
              g.fillRect(t.x - r, t.y - r, 2 * r, 2 * r);
              g.strokeRect(t.x - r, t.y - r, 2 * r, 2 * r);
            }
          }
        }
      }
    } else {
      // stage views: show transformed reference paths faintly
      for (const ch of arch.chains) {
        g.strokeStyle = 'rgba(60,60,60,0.35)';
        g.lineWidth = 1;
        g.beginPath();
        ch.curve.pts.forEach((q, i) => {
          const t = toScreen(q);
          if (i === 0) g.moveTo(t.x, t.y);
          else g.lineTo(t.x, t.y);
        });
        g.stroke();
      }
      for (const j of arch.junctions) {
        const t = toScreen(j.point);
        g.strokeStyle = '#0f766e';
        g.lineWidth = 1.5;
        g.beginPath();
        g.arc(t.x, t.y, 4, 0, Math.PI * 2);
        g.stroke();
      }
    }

    // Assembly: top-cut references and opening validity markers
    if (s.stage === 'assembly') {
      for (const c of P.topCuts) {
        const t = toScreen({ x: c.x, y: c.y });
        const a = (c.angle * Math.PI) / 180;
        const t2 = toScreen({ x: c.x + Math.cos(a) * 10, y: c.y + Math.sin(a) * 10 });
        const sel = s.sel.cut === c.id;
        g.strokeStyle = sel ? '#1d4ed8' : '#7c2d12';
        g.fillStyle = g.strokeStyle;
        g.lineWidth = 2;
        g.beginPath();
        g.arc(t.x, t.y, 5, 0, Math.PI * 2);
        g.moveTo(t.x, t.y);
        g.lineTo(t2.x, t2.y);
        g.stroke();
        g.font = '11px system-ui';
        g.fillText(`${c.name} (${c.kind})`, t.x + 8, t.y - 8);
      }
    }
    const fr = focusRef.current;
    if (fr && Date.now() - fr.t < 4000) {
      const t = toScreen(fr);
      g.strokeStyle = '#d0021b';
      g.lineWidth = 3;
      g.beginPath();
      g.arc(t.x, t.y, 16, 0, Math.PI * 2);
      g.stroke();
    }

    // tool previews
    const d = dragRef.current;
    if (d && (d.kind === 'rect' || d.kind === 'circle' || d.kind === 'ellipse')) {
      g.strokeStyle = '#1d4ed8';
      g.lineWidth = 1.5;
      g.setLineDash([4, 3]);
      const a = toScreen(d.a);
      const b = toScreen(d.b);
      if (d.kind === 'rect') g.strokeRect(Math.min(a.x, b.x), Math.min(a.y, b.y), Math.abs(b.x - a.x), Math.abs(b.y - a.y));
      if (d.kind === 'circle') {
        g.beginPath();
        g.arc(a.x, a.y, dist(a, b), 0, Math.PI * 2);
        g.stroke();
      }
      if (d.kind === 'ellipse') {
        g.beginPath();
        g.ellipse((a.x + b.x) / 2, (a.y + b.y) / 2, Math.abs(b.x - a.x) / 2, Math.abs(b.y - a.y) / 2, 0, 0, Math.PI * 2);
        g.stroke();
      }
      g.setLineDash([]);
    }
    if (d && d.kind === 'opening' && d.moved) {
      const w = P.walls.find((x) => x.id === d.hostId);
      const o = P.openings.find((x) => x.id === d.id);
      if (w && o) {
        const c = globalCurves.get(w);
        const sp = subPoints(c, d.s - o.width / 2, d.s + o.width / 2);
        g.strokeStyle = 'rgba(234,88,12,0.9)';
        g.lineWidth = Math.max(4, w.thickness * v.scale * 0.5);
        g.beginPath();
        sp.pts.forEach((q2, i) => {
          const t = toScreen(q2);
          if (i === 0) g.moveTo(t.x, t.y);
          else g.lineTo(t.x, t.y);
        });
        g.stroke();
      }
    }
    if (d && d.kind === 'marquee') {
      const a = toScreen(d.a);
      const b = toScreen(d.b);
      g.fillStyle = 'rgba(59,130,246,0.08)';
      g.strokeStyle = '#3b82f6';
      g.lineWidth = 1;
      g.fillRect(Math.min(a.x, b.x), Math.min(a.y, b.y), Math.abs(b.x - a.x), Math.abs(b.y - a.y));
      g.strokeRect(Math.min(a.x, b.x), Math.min(a.y, b.y), Math.abs(b.x - a.x), Math.abs(b.y - a.y));
    }
    if (d && d.kind === 'trim') {
      const w = P.walls.find((x) => x.id === d.wallId);
      if (w) {
        const c = globalCurves.get(w);
        const sp = subPoints(c, Math.min(d.s0, d.s1), Math.max(d.s0, d.s1));
        g.strokeStyle = 'rgba(220,38,38,0.8)';
        g.lineWidth = 6;
        g.beginPath();
        sp.pts.forEach((q, i) => {
          const t = toScreen(q);
          if (i === 0) g.moveTo(t.x, t.y);
          else g.lineTo(t.x, t.y);
        });
        g.stroke();
      }
    }
    const dp = drawPts.current;
    if ((s.tool === 'line' || s.tool === 'path') && dp.length) {
      const hv = hover.current?.p;
      g.strokeStyle = '#1d4ed8';
      g.lineWidth = 2;
      g.setLineDash([5, 4]);
      g.beginPath();
      const pts = [...dp];
      if (hv) pts.push({ x: hv.x, y: hv.y });
      const P0 = toScreen(pts[0]);
      g.moveTo(P0.x, P0.y);
      for (let i = 1; i < pts.length; i++) {
        const a = pts[i - 1];
        const b = pts[i];
        const ta = toScreen(b);
        if (a.hout || b.hin) {
          const c1 = toScreen(add(a, a.hout ?? { x: 0, y: 0 }));
          const c2 = toScreen(add(b, b.hin ?? { x: 0, y: 0 }));
          g.bezierCurveTo(c1.x, c1.y, c2.x, c2.y, ta.x, ta.y);
        } else g.lineTo(ta.x, ta.y);
      }
      g.stroke();
      g.setLineDash([]);
    }
    // snap indicator
    const hv = hover.current;
    if (hv && hv.kind !== 'none' && s.stage === 'design' && s.tool !== 'select') {
      const t = toScreen(hv.p);
      g.strokeStyle = hv.kind === 'grid' ? '#9ca3af' : '#16a34a';
      g.lineWidth = 2;
      g.beginPath();
      if (hv.kind === 'endpoint' || hv.kind === 'junction') g.rect(t.x - 6, t.y - 6, 12, 12);
      else if (hv.kind === 'path') {
        g.moveTo(t.x - 7, t.y);
        g.lineTo(t.x + 7, t.y);
        g.moveTo(t.x, t.y - 7);
        g.lineTo(t.x, t.y + 7);
      } else g.arc(t.x, t.y, 4, 0, Math.PI * 2);
      g.stroke();
      g.fillStyle = '#166534';
      g.font = '10px system-ui';
      g.fillText(`${hv.kind} ${hv.p.x.toFixed(2)}, ${hv.p.y.toFixed(2)}`, t.x + 9, t.y + 14);
    }
  }

  // ---------------------------------------------------------------- input helpers
  const doSnap = (q: Vec, anchor?: Vec | null, exclude?: string[]): SnapResult => {
    const s = useStore.getState();
    return snapPoint(displayProject(), s.activeState, q, { ...s.snaps, gridStep: s.gridStep, scale: 1 / viewRef.current.scale, anchor, exclude });
  };

  const doSnapGrid = (q: Vec): Vec => {
    const s = useStore.getState();
    if (!s.snaps.grid) return q;
    const g = s.gridStep;
    return { x: Math.round(q.x / g) * g, y: Math.round(q.y / g) * g };
  };

  const hitWall = (q: Vec): Wall | null => {
    const s = useStore.getState();
    const walls = wallsInState(s.project, s.activeState);
    const tol = 6 / viewRef.current.scale;
    let best: Wall | null = null;
    let bd = Infinity;
    const trims = trimsInState(s.project, s.activeState);
    for (const w of walls) {
      const c = globalCurves.get(w);
      const pr = projectCurve(c, q);
      const half = w.kind === 'thin' ? 0.5 : w.thickness / 2;
      const lim = Math.max(tol, half);
      // trimmed portions leave no interaction geometry
      if (trims.some((t) => t.wallId === w.id && pr.s >= Math.min(t.s0, t.s1) && pr.s <= Math.max(t.s0, t.s1))) continue;
      if (pr.d <= lim && pr.d < bd) {
        bd = pr.d;
        best = w;
      }
    }
    return best;
  };

  const hitHandle = (q: Vec): { wallId: string; id: string } | null => {
    const s = useStore.getState();
    if (s.sel.walls.length !== 1) return null;
    const w = s.project.walls.find((x) => x.id === s.sel.walls[0]);
    if (!w) return null;
    const tol = 7 / viewRef.current.scale;
    for (const h of shapeHandles(w.shape)) if (dist(h.p, q) <= tol) return { wallId: w.id, id: h.id };
    return null;
  };

  const hitMarker = (q: Vec): { junction?: string; crossing?: string } | null => {
    const s = useStore.getState();
    const tol = 7 / viewRef.current.scale;
    const topo = stateTopology(s.project, s.activeState);
    for (const j of topo.junctions) if (dist(j.point, q) <= tol) return { junction: j.key };
    for (const c of topo.crossings) if (dist(c.point, q) <= tol) return { crossing: c.key };
    return null;
  };

  const hitOpening = (q: Vec): string | null => {
    const s = useStore.getState();
    for (const o of openingsInState(s.project, s.activeState)) {
      const w = s.project.walls.find((x) => x.id === o.hostId);
      if (!w) continue;
      const c = globalCurves.get(w);
      const pr = projectCurve(c, q);
      if (pr.d <= Math.max(w.thickness / 2, 6 / viewRef.current.scale) && Math.abs(pr.s - o.s) <= o.width / 2) return o.id;
    }
    return null;
  };

  const finishPath = (closed: boolean) => {
    const pts = drawPts.current;
    drawPts.current = [];
    if (pts.length < 2) return;
    const s = useStore.getState();
    s.update((d) => {
      const w = makeWall(d as Project, { type: 'path', nodes: pts.map((p) => ({ ...p })), closed: closed && pts.length > 2 }, { origin: s.activeState });
      d.walls.push(w);
    });
  };

  // ---------------------------------------------------------------- events
  const onPointerDown = (e: React.PointerEvent) => {
    const cv = ref.current!;
    cv.setPointerCapture(e.pointerId);
    const r = cv.getBoundingClientRect();
    const sx = e.clientX - r.left;
    const sy = e.clientY - r.top;
    const q = toWorld(sx, sy);
    const s = useStore.getState();
    if (s.stage === 'assembly' && e.button === 0 && !spaceDown.current) {
      const tol = 9 / viewRef.current.scale;
      const c = s.project.topCuts.find((x) => dist({ x: x.x, y: x.y }, q) <= tol);
      if (c) {
        s.set({ sel: { ...EMPTY_SEL, cut: c.id } });
        dragRef.current = { kind: 'cut', id: c.id, dx: c.x - q.x, dy: c.y - q.y, moved: false, orig: s.project, x: c.x, y: c.y };
        return;
      }
    }
    if (e.button === 1 || e.button === 2 || spaceDown.current || s.stage !== 'design') {
      if (e.button === 2 && (s.tool === 'line' || s.tool === 'path') && drawPts.current.length) {
        finishPath(false);
        redraw();
        return;
      }
      dragRef.current = { kind: 'pan', sx, sy, ox: viewRef.current.ox, oy: viewRef.current.oy };
      return;
    }
    switch (s.tool) {
      case 'select': {
        const h = hitHandle(q);
        if (h) {
          const w = s.project.walls.find((x) => x.id === h.wallId)!;
          dragRef.current = { kind: 'handle', wallId: h.wallId, handle: h.id, orig: w.shape };
          return;
        }
        const m = hitMarker(q);
        if (m) {
          s.select(m.junction ? { junction: m.junction } : { crossing: m.crossing! });
          return;
        }
        const op = hitOpening(q);
        if (op && !e.shiftKey) {
          s.select({ opening: op });
          const o = s.project.openings.find((x) => x.id === op)!;
          dragRef.current = { kind: 'opening', id: op, hostId: o.hostId, s: o.s, moved: false };
          return;
        }
        const w = hitWall(q);
        if (w) {
          let walls = s.sel.walls;
          if (e.shiftKey) walls = walls.includes(w.id) ? walls.filter((x) => x !== w.id) : [...walls, w.id];
          else if (!walls.includes(w.id)) walls = [w.id];
          s.select({ walls });
          const orig = new Map<string, Shape>();
          for (const id of walls) {
            const ww = s.project.walls.find((x) => x.id === id);
            if (ww) orig.set(id, ww.shape);
          }
          const c = globalCurves.get(w);
          const grab = pointAt(c, projectCurve(c, q).s);
          dragRef.current = { kind: 'move', start: q, grab, orig, moved: false };
          return;
        }
        if (!e.shiftKey) s.select({});
        dragRef.current = { kind: 'marquee', a: q, b: q, add: e.shiftKey };
        return;
      }
      case 'line': {
        const sp = doSnap(q, drawPts.current[drawPts.current.length - 1] ?? null).p;
        if (drawPts.current.length === 0) drawPts.current = [{ x: sp.x, y: sp.y }];
        else {
          const a = drawPts.current[0];
          if (dist(a, sp) > 1e-6) {
            s.update((d) => {
              d.walls.push(makeWall(d as Project, { type: 'path', nodes: [{ x: a.x, y: a.y }, { x: sp.x, y: sp.y }], closed: false }, { origin: s.activeState }));
            });
          }
          drawPts.current = [{ x: sp.x, y: sp.y }];
        }
        redraw();
        return;
      }
      case 'path': {
        const last = drawPts.current[drawPts.current.length - 1] ?? null;
        const sp = doSnap(q, last).p;
        if (drawPts.current.length > 2 && dist(sp, drawPts.current[0]) < 8 / viewRef.current.scale) {
          finishPath(true);
          redraw();
          return;
        }
        drawPts.current.push({ x: sp.x, y: sp.y });
        dragRef.current = { kind: 'pathHandle', idx: drawPts.current.length - 1, start: sp };
        redraw();
        return;
      }
      case 'rect':
      case 'circle':
      case 'ellipse': {
        const sp = doSnap(q).p;
        dragRef.current = { kind: s.tool, a: sp, b: sp };
        return;
      }
      case 'opening': {
        const w = hitWall(q);
        if (!w) return;
        const c = globalCurves.get(w);
        const sPos = projectCurve(c, q).s;
        const total = s.project.assembly.sections.reduce((a, x) => a + x.height, 0);
        s.update((d) => {
          const o = makeOpening(w.id, sPos, {
            width: Math.min(24, c.length * 0.4),
            height: Math.max(4, Math.min(30, total - 4)),
            stateId: s.activeState === BASE ? null : s.activeState,
          });
          d.openings.push(o);
          setTimeout(() => useStore.getState().select({ opening: o.id }), 0);
        });
        return;
      }
      case 'trim': {
        const w = hitWall(q);
        if (!w) return;
        const c = globalCurves.get(w);
        const s0 = projectCurve(c, q).s;
        dragRef.current = { kind: 'trim', wallId: w.id, s0, s1: s0 };
        return;
      }
    }
  };

  const onPointerMove = (e: React.PointerEvent) => {
    const cv = ref.current!;
    const r = cv.getBoundingClientRect();
    const sx = e.clientX - r.left;
    const sy = e.clientY - r.top;
    const q = toWorld(sx, sy);
    const s = useStore.getState();
    const d = dragRef.current;
    if (s.stage === 'design' && s.tool !== 'select') {
      const anchor = s.tool === 'line' || s.tool === 'path' ? drawPts.current[drawPts.current.length - 1] ?? null : null;
      hover.current = doSnap(q, d?.kind === 'pathHandle' ? null : anchor);
    } else hover.current = null;
    if (!d) {
      redraw();
      return;
    }
    switch (d.kind) {
      case 'pan':
        viewRef.current = { ...viewRef.current, ox: d.ox + (sx - d.sx), oy: d.oy + (sy - d.sy) };
        break;
      case 'move': {
        const raw = sub(q, d.start);
        const target = add(d.grab, raw);
        const sp = doSnap(target, null, [...d.orig.keys()]);
        const delta = sp.kind === 'none' ? raw : sub(sp.p, d.grab);
        d.moved = true;
        overrides.current = new Map([...d.orig].map(([id, shp]) => [id, moveShape(shp, delta.x, delta.y)]));
        break;
      }
      case 'handle': {
        const sp = doSnap(q, null, [d.wallId]);
        overrides.current = new Map([[d.wallId, setHandle(d.orig, d.handle, sp.p)]]);
        break;
      }
      case 'marquee':
        d.b = q;
        break;
      case 'rect':
      case 'circle':
      case 'ellipse':
        d.b = doSnap(q).p;
        break;
      case 'trim': {
        const w = s.project.walls.find((x) => x.id === d.wallId);
        if (w) d.s1 = projectCurve(globalCurves.get(w), q).s;
        break;
      }
      case 'opening': {
        const w = s.project.walls.find((x) => x.id === d.hostId);
        if (w) {
          d.s = projectCurve(globalCurves.get(w), q).s;
          d.moved = true;
        }
        break;
      }
      case 'cut': {
        d.moved = true;
        const sn = doSnapGrid({ x: q.x + d.dx, y: q.y + d.dy });
        d.x = sn.x;
        d.y = sn.y;
        // live preview without history; committed once on release
        useStore.setState((st) => ({ project: { ...d.orig, topCuts: d.orig.topCuts.map((c) => (c.id === d.id ? { ...c, x: sn.x, y: sn.y } : c)) } }));
        break;
      }
      case 'pathHandle': {
        const node = drawPts.current[d.idx];
        const h = sub(q, d.start);
        if (Math.hypot(h.x, h.y) > 4 / viewRef.current.scale) {
          node.hout = h;
          node.hin = { x: -h.x, y: -h.y };
          node.smooth = true;
        }
        break;
      }
    }
    redraw();
  };

  const onPointerUp = () => {
    const d = dragRef.current;
    dragRef.current = null;
    const s = useStore.getState();
    if (!d) return;
    switch (d.kind) {
      case 'move':
      case 'handle': {
        const ov = overrides.current;
        overrides.current = new Map();
        if (ov.size && (d.kind === 'handle' || d.moved)) {
          s.update((dr) => {
            for (const w of dr.walls) if (ov.has(w.id)) w.shape = ov.get(w.id)!;
          });
        }
        break;
      }
      case 'opening': {
        if (d.moved)
          s.update((dr) => {
            const o = dr.openings.find((x) => x.id === d.id);
            if (o) o.s = d.s;
          });
        break;
      }
      case 'cut': {
        if (d.moved) {
          // restore the pre-drag state, then commit the move as one undoable edit
          useStore.setState({ project: d.orig });
          useStore.getState().update((dr) => {
            const c = dr.topCuts.find((x) => x.id === d.id);
            if (c) {
              c.x = d.x;
              c.y = d.y;
            }
          });
        }
        break;
      }
      case 'marquee': {
        const a = d.a;
        const b = d.b;
        if (dist(a, b) * viewRef.current.scale < 4) break;
        const x0 = Math.min(a.x, b.x), x1 = Math.max(a.x, b.x), y0 = Math.min(a.y, b.y), y1 = Math.max(a.y, b.y);
        const ids = wallsInState(s.project, s.activeState)
          .filter((w) => globalCurves.get(w).pts.every((q) => q.x >= x0 && q.x <= x1 && q.y >= y0 && q.y <= y1))
          .map((w) => w.id);
        s.select({ walls: d.add ? [...new Set([...s.sel.walls, ...ids])] : ids });
        break;
      }
      case 'rect': {
        const w = Math.abs(d.b.x - d.a.x);
        const h = Math.abs(d.b.y - d.a.y);
        if (w > 1 && h > 1)
          s.update((dr) => {
            dr.walls.push(makeWall(dr as Project, { type: 'rect', cx: (d.a.x + d.b.x) / 2, cy: (d.a.y + d.b.y) / 2, w, h, rot: 0 }, { origin: s.activeState }));
          });
        break;
      }
      case 'circle': {
        const r = dist(d.a, d.b);
        if (r > 1)
          s.update((dr) => {
            dr.walls.push(makeWall(dr as Project, { type: 'circle', cx: d.a.x, cy: d.a.y, r }, { origin: s.activeState }));
          });
        break;
      }
      case 'ellipse': {
        const rx = Math.abs(d.b.x - d.a.x) / 2;
        const ry = Math.abs(d.b.y - d.a.y) / 2;
        if (rx > 1 && ry > 1)
          s.update((dr) => {
            dr.walls.push(makeWall(dr as Project, { type: 'ellipse', cx: (d.a.x + d.b.x) / 2, cy: (d.a.y + d.b.y) / 2, rx, ry, rot: 0 }, { origin: s.activeState }));
          });
        break;
      }
      case 'trim': {
        if (Math.abs(d.s1 - d.s0) > 0.5)
          s.update((dr) => {
            dr.trims.push({ id: newId('trim'), wallId: d.wallId, s0: Math.min(d.s0, d.s1), s1: Math.max(d.s0, d.s1), stateId: s.activeState === BASE ? null : s.activeState });
          });
        break;
      }
    }
    redraw();
  };

  const onWheel = (e: React.WheelEvent) => {
    const cv = ref.current!;
    const r = cv.getBoundingClientRect();
    const sx = e.clientX - r.left;
    const sy = e.clientY - r.top;
    const before = toWorld(sx, sy);
    const v = viewRef.current;
    const k = Math.exp(-e.deltaY * 0.0015);
    const scale = Math.max(0.5, Math.min(200, v.scale * k));
    viewRef.current = { scale, ox: sx - before.x * scale, oy: sy + before.y * scale };
    redraw();
  };

  const onDoubleClick = () => {
    const s = useStore.getState();
    if (s.tool === 'path' && drawPts.current.length >= 2) {
      // the double-click added a duplicate node
      const pts = drawPts.current;
      if (pts.length >= 2 && dist(pts[pts.length - 1], pts[pts.length - 2]) < 1e-6) pts.pop();
      finishPath(false);
    }
    if (s.tool === 'line') drawPts.current = [];
    redraw();
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const tgt = e.target as HTMLElement;
      if (tgt && (tgt.tagName === 'INPUT' || tgt.tagName === 'SELECT' || tgt.tagName === 'TEXTAREA')) return;
      const s = useStore.getState();
      if (e.key === ' ') spaceDown.current = e.type === 'keydown';
      if (e.type !== 'keydown') return;
      const mod = e.metaKey || e.ctrlKey;
      if (mod && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        if (e.shiftKey) s.redo();
        else s.undo();
        return;
      }
      if (mod && e.key.toLowerCase() === 'y') {
        e.preventDefault();
        s.redo();
        return;
      }
      if (mod && e.key.toLowerCase() === 'd') {
        e.preventDefault();
        duplicateSelection();
        return;
      }
      if (e.key === 'Escape') {
        drawPts.current = [];
        dragRef.current = null;
        overrides.current = new Map();
        if (s.tool !== 'select') s.set({ tool: 'select' });
        else s.select({});
        redraw();
        return;
      }
      if (e.key === 'Enter' && s.tool === 'path') {
        finishPath(false);
        redraw();
        return;
      }
      if ((e.key === 'Delete' || e.key === 'Backspace') && s.stage === 'design') {
        e.preventDefault();
        deleteSelection();
        return;
      }
      if (mod) return;
      const tools: Record<string, typeof s.tool> = { v: 'select', l: 'line', p: 'path', r: 'rect', c: 'circle', e: 'ellipse', o: 'opening', t: 'trim' };
      const t = tools[e.key.toLowerCase()];
      if (t && s.stage === 'design') {
        drawPts.current = [];
        s.set({ tool: t });
      }
      if (e.key.toLowerCase() === 'f') window.dispatchEvent(new Event('mud-fit'));
    };
    window.addEventListener('keydown', onKey);
    window.addEventListener('keyup', onKey);
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('keyup', onKey);
    };
  }, [redraw]);

  // tool change clears in-progress drawing
  useEffect(() => {
    drawPts.current = [];
    redraw();
  }, [tool, redraw]);

  void sel;
  void activeState;
  void stage;
  void EMPTY_SEL;
  void closestOnSegment;

  const cursor = tool === 'select' || stage !== 'design' ? 'default' : 'crosshair';
  return (
    <div ref={wrapRef} className="canvas-wrap" data-testid="plan-canvas">
      <canvas
        ref={ref}
        style={{ cursor, display: 'block', touchAction: 'none' }}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onWheel={onWheel}
        onDoubleClick={onDoubleClick}
        onContextMenu={(e) => e.preventDefault()}
      />
    </div>
  );
}
