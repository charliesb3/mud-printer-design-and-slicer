import { useEffect, useRef, useMemo } from 'react';
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { useStore, lifecycle } from './store';
import { useSim } from './simStore';
import { preliminary } from '../engine/pipeline';
import { positionAt, along } from '../plan/sim';
import type { PrintPlan } from '../plan/plan';

export type View3DMode = 'envelope' | 'construction' | 'simulation';

const SYS_COLORS = [0x2f6fd6, 0x1f9d55, 0xb7287c, 0xc9930a, 0x7a42d8, 0x0e7490, 0xd9452f, 0x4b5563];

/** three.js: plan (x, y, z) → scene (x, z, -y) */
const P = (x: number, y: number, z: number) => [x, z, -y];

export function View3D({ mode }: { mode: View3DMode }) {
  const wrap = useRef<HTMLDivElement>(null);
  const ctx = useRef<{ renderer: THREE.WebGLRenderer; scene: THREE.Scene; camera: THREE.PerspectiveCamera; controls: OrbitControls; group: THREE.Group; nozzle: THREE.Mesh } | null>(null);
  const project = useStore((s) => s.project);
  const gen = useStore((s) => s.gen);
  const plan = useStore((s) => s.plan);
  const timing = useStore((s) => s.timing);
  const layer = useStore((s) => s.layer);
  const s = useStore();
  const lc = lifecycle(s);

  useEffect(() => {
    const el = wrap.current!;
    const renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true });
    renderer.setPixelRatio(window.devicePixelRatio);
    renderer.setClearColor(0xf4f2ec);
    el.appendChild(renderer.domElement);
    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(40, 1, 0.5, 5000);
    camera.position.set(-60, 140, 180);
    const controls = new OrbitControls(camera, renderer.domElement);
    controls.target.set(60, 10, -60);
    scene.add(new THREE.AmbientLight(0xffffff, 0.8));
    const dl = new THREE.DirectionalLight(0xffffff, 0.6);
    dl.position.set(50, 200, 100);
    scene.add(dl);
    const group = new THREE.Group();
    scene.add(group);
    const nozzle = new THREE.Mesh(new THREE.SphereGeometry(1.2, 16, 12), new THREE.MeshStandardMaterial({ color: 0xd9452f }));
    nozzle.visible = false;
    scene.add(nozzle);
    ctx.current = { renderer, scene, camera, controls, group, nozzle };
    let raf = 0;
    const loop = () => {
      const W = el.clientWidth;
      const H = el.clientHeight;
      if (renderer.domElement.width !== Math.round(W * renderer.getPixelRatio())) {
        renderer.setSize(W, H, false);
        renderer.domElement.style.width = W + 'px';
        renderer.domElement.style.height = H + 'px';
        camera.aspect = W / Math.max(1, H);
        camera.updateProjectionMatrix();
      }
      controls.update();
      onFrame.current?.();
      renderer.render(scene, camera);
      raf = requestAnimationFrame(loop);
    };
    loop();
    return () => {
      cancelAnimationFrame(raf);
      renderer.dispose();
      el.removeChild(renderer.domElement);
    };
  }, []);

  const onFrame = useRef<(() => void) | null>(null);

  // grid + printer envelope frame
  const frame = useMemo(() => {
    const g = new THREE.Group();
    const m = project.machine;
    const pts: number[] = [];
    for (let x = 0; x <= m.envelopeX; x += m.grid) pts.push(...P(x, 0, 0), ...P(x, m.envelopeY, 0));
    for (let y = 0; y <= m.envelopeY; y += m.grid) pts.push(...P(0, y, 0), ...P(m.envelopeX, y, 0));
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(pts, 3));
    g.add(new THREE.LineSegments(geo, new THREE.LineBasicMaterial({ color: 0xcfc8b6 })));
    return g;
  }, [project.machine]);

  // expensive inputs, independent of the inspected layer
  const pre = useMemo(() => (mode === 'envelope' ? preliminary(project, true) : null), [mode, project]);

  // content
  useEffect(() => {
    const c = ctx.current;
    if (!c) return;
    c.group.clear();
    c.group.add(frame);
    onFrame.current = null;
    c.nozzle.visible = false;
    const lh = project.assembly.layerHeight;
    if (mode === 'envelope') {
      if (!pre) return;
      const pos: number[] = [];
      const sel: number[] = [];
      pre.envelopes.forEach((pieces, i) => {
        const z = (i + 1) * lh;
        for (const pc of pieces)
          for (const r of pc.rings)
            for (let k = 0; k + 1 < r.length; k++) {
              const arr = i === layer ? sel : pos;
              arr.push(...P(r[k].x, r[k].y, z), ...P(r[k + 1].x, r[k + 1].y, z));
            }
      });
      const g1 = new THREE.BufferGeometry();
      g1.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
      c.group.add(new THREE.LineSegments(g1, new THREE.LineBasicMaterial({ color: 0x9a8a68, transparent: true, opacity: 0.55 })));
      const g2 = new THREE.BufferGeometry();
      g2.setAttribute('position', new THREE.Float32BufferAttribute(sel, 3));
      c.group.add(new THREE.LineSegments(g2, new THREE.LineBasicMaterial({ color: 0x1d4ed8 })));
      // preliminary findings
      for (const f of pre.findings) {
        const m = new THREE.Mesh(new THREE.SphereGeometry(0.9, 10, 8), new THREE.MeshBasicMaterial({ color: 0xd0021b }));
        const [x, y, z] = P(f.at.x, f.at.y, (f.layer + 1) * lh);
        m.position.set(x, y, z);
        c.group.add(m);
      }
      return;
    }
    if (mode === 'construction') {
      const res = gen.result;
      if (!res) return;
      const stale = lc.construction !== 'current';
      const sysIds = [...new Set(project.systems.map((x) => x.id))];
      const pos: number[] = [];
      const col: number[] = [];
      const hi: number[] = [];
      const color = new THREE.Color();
      res.layers.forEach((L, i) => {
        const z = L.zBottom + lh;
        for (const b of L.beads) {
          color.setHex(stale ? 0x9ca3af : SYS_COLORS[Math.max(0, sysIds.indexOf(b.systemId)) % SYS_COLORS.length]);
          for (let k = 0; k + 1 < b.pts.length; k++) {
            const a = P(b.pts[k].x, b.pts[k].y, z);
            const d = P(b.pts[k + 1].x, b.pts[k + 1].y, z);
            if (i === layer) hi.push(...a, ...d);
            pos.push(...a, ...d);
            col.push(color.r, color.g, color.b, color.r, color.g, color.b);
          }
        }
      });
      const g1 = new THREE.BufferGeometry();
      g1.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
      g1.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
      c.group.add(new THREE.LineSegments(g1, new THREE.LineBasicMaterial({ vertexColors: true, transparent: true, opacity: 0.75 })));
      const g2 = new THREE.BufferGeometry();
      g2.setAttribute('position', new THREE.Float32BufferAttribute(hi, 3));
      c.group.add(new THREE.LineSegments(g2, new THREE.LineBasicMaterial({ color: 0x111111 })));
      for (const f of res.findings) {
        const m = new THREE.Mesh(new THREE.SphereGeometry(0.9, 10, 8), new THREE.MeshBasicMaterial({ color: 0xd0021b }));
        const [x, y, z] = P(f.x, f.y, f.z + lh / 2);
        m.position.set(x, y, z);
        c.group.add(m);
      }
      return;
    }
    if (mode === 'simulation' && plan && timing) {
      buildSim(c, plan, lh, project.systems.map((x) => x.id));
    }
    void 0;
  }, [mode, project, gen, plan, timing, layer, frame, lc.construction, pre]);

  // frame the building once per mode (and when it first gets content)
  const framed = useRef<string>('');
  useEffect(() => {
    const c = ctx.current;
    if (!c) return;
    const key = mode + ':' + project.walls.length;
    if (framed.current === key) return;
    const box = new THREE.Box3();
    c.group.children.forEach((o) => {
      if (o !== frame) box.expandByObject(o);
    });
    if (box.isEmpty()) return;
    framed.current = key;
    const center = box.getCenter(new THREE.Vector3());
    const size = box.getSize(new THREE.Vector3()).length();
    c.controls.target.copy(center);
    c.camera.position.set(center.x - size * 0.55, center.y + size * 0.65, center.z + size * 0.9);
    c.camera.updateProjectionMatrix();
  });

  function buildSim(c: NonNullable<typeof ctx.current>, plan: PrintPlan, lh: number, sysIds: string[]) {
    // one segment buffer in plan order; segStart[m] = first segment of move m
    const segStart = new Int32Array(plan.moves.length + 1);
    let nSeg = 0;
    plan.moves.forEach((m, i) => {
      segStart[i] = nSeg;
      nSeg += Math.max(0, m.pts.length - 1);
    });
    segStart[plan.moves.length] = nSeg;
    const pos = new Float32Array(nSeg * 6);
    const col = new Float32Array(nSeg * 6);
    const color = new THREE.Color();
    let k = 0;
    plan.moves.forEach((m) => {
      const z = (m.layer + 1) * lh;
      if (m.kind === 'travel') color.setHex(0xe0533d);
      else color.setHex(SYS_COLORS[Math.max(0, sysIds.indexOf(m.systemIds[0])) % SYS_COLORS.length]);
      for (let j = 0; j + 1 < m.pts.length; j++) {
        pos.set([...P(m.pts[j].x, m.pts[j].y, z), ...P(m.pts[j + 1].x, m.pts[j + 1].y, z)], k * 6);
        col.set([color.r, color.g, color.b, color.r, color.g, color.b], k * 6);
        k++;
      }
    });
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
    const lines = new THREE.LineSegments(geo, new THREE.LineBasicMaterial({ vertexColors: true, transparent: true, opacity: 0.9 }));
    c.group.add(lines);
    // partial segment of the current move
    const partGeo = new THREE.BufferGeometry();
    partGeo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(6), 3));
    const part = new THREE.LineSegments(partGeo, new THREE.LineBasicMaterial({ color: 0x111111 }));
    c.group.add(part);
    c.nozzle.visible = true;
    onFrame.current = () => {
      const tm = useStore.getState().timing;
      if (!tm) return;
      const st = positionAt(plan, tm, useSim.getState().t);
      const m = plan.moves[st.move];
      // completed segments: all of earlier moves + segments of this move before the current point
      let done = segStart[st.move];
      let acc = 0;
      const dTarget = st.f * m.length;
      let j = 0;
      for (; j + 1 < m.pts.length; j++) {
        const l = Math.hypot(m.pts[j + 1].x - m.pts[j].x, m.pts[j + 1].y - m.pts[j].y);
        if (acc + l > dTarget) break;
        acc += l;
      }
      done += st.kind === 'done' ? m.pts.length - 1 : j;
      geo.setDrawRange(0, done * 2);
      const z = (m.layer + 1) * lh;
      const a = m.pts[Math.min(j, m.pts.length - 1)];
      const pnow = st.kind === 'done' ? m.pts[m.pts.length - 1] : along(m.pts, dTarget);
      (partGeo.attributes.position as THREE.BufferAttribute).set([...P(a.x, a.y, z), ...P(pnow.x, pnow.y, z)]);
      partGeo.attributes.position.needsUpdate = true;
      const [x, y, zz] = P(pnow.x, pnow.y, z + 0.6);
      c.nozzle.position.set(x, y, zz);
    };
  }

  return <div ref={wrap} className="canvas-wrap" data-testid={`view3d-${mode}`} />;
}
