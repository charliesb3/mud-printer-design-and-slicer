/**
 * Persistent repeat lattice for cell-based Wall Systems.
 *
 * Layer N+1 starts from layer N's anchors (already carried into this layer's
 * chain coordinates). Anchors that remain inside valid territory stay exactly
 * where they are. Boundaries consume anchors locally (death) and expose
 * territory locally (birth continuing the neighbour's phase). Nothing is
 * re-phased, re-counted or redistributed after a span's first layer.
 */

export interface Anchor {
  id: number;
  s: number;
  j: number;
  born?: boolean;
}

export interface Run {
  a: number;
  b: number;
}

export interface LatticeParams {
  pitch: number;
  /** Preserve Physical: bounded relaxation toward nominal spacing */
  relax: boolean;
  /** maximum slide of a surviving anchor in one layer */
  slip: number;
  variation: number;
  newId: () => number;
  /** closed loop without bounds: length; anchors wrap */
  loopLength?: number;
  /** count parity wanted for a first loop layout (strand closure) */
  loopParity?: 'even' | 'odd' | 'any';
}

export interface LatticeResult {
  anchors: Anchor[];
  died: number[];
  born: number[];
}

const EPS = 1e-9;

function inRuns(runs: Run[], s: number): number {
  for (let i = 0; i < runs.length; i++) if (s >= runs[i].a - EPS && s <= runs[i].b + EPS) return i;
  return -1;
}

function variationShift(v: number, pitch: number): number {
  if (!v) return 0;
  const seq = [0, 0.25, -0.25, 0.5, 0.125, -0.375, 0.375, -0.125];
  return seq[((v % seq.length) + seq.length) % seq.length] * pitch;
}

/** First-layer symmetric layout of an empty run. */
function layoutRun(run: Run, pitch: number, variation: number, newId: () => number, j0: number): Anchor[] {
  const len = run.b - run.a;
  if (len < -EPS) return [];
  const n = Math.floor(len / pitch + 1e-9) + 1;
  const span = (n - 1) * pitch;
  let start = run.a + (len - span) / 2;
  const shift = variationShift(variation, pitch);
  const slack = (len - span) / 2;
  start += Math.max(-slack, Math.min(slack, shift));
  const out: Anchor[] = [];
  const jStart = j0 + (variation % 2 === 1 ? 1 : 0);
  for (let i = 0; i < n; i++) out.push({ id: newId(), s: start + i * pitch, j: jStart + i, born: true });
  return out;
}

export function updateLattice(prev: Anchor[], runs: Run[], P: LatticeParams): LatticeResult {
  const died: number[] = [];
  const born: number[] = [];
  const { pitch } = P;

  if (P.loopLength !== undefined) return updateLoop(prev, P);

  // 1. survivors: anchors still inside valid territory
  let alive = prev
    .filter((a) => {
      const ok = inRuns(runs, a.s) >= 0;
      if (!ok) died.push(a.id);
      return ok;
    })
    .map((a) => ({ id: a.id, s: a.s, j: a.j }))
    .sort((x, y) => x.s - y.s);

  // remove anchors that collapsed onto a neighbour (keep the older)
  alive = dedupe(alive, pitch * 0.35, died);

  const out: Anchor[] = [];
  runs.forEach((run) => {
    let inRun = alive.filter((a) => a.s >= run.a - EPS && a.s <= run.b + EPS);
    if (inRun.length === 0) {
      // new territory with no deposited ancestry: first layout, phase from a neighbour run if any
      const neighbour = out[out.length - 1];
      const j0 = neighbour ? neighbour.j + Math.max(1, Math.round((run.a - neighbour.s) / pitch)) : 0;
      const laid = layoutRun(run, pitch, P.variation, P.newId, j0);
      laid.forEach((a) => born.push(a.id));
      out.push(...laid);
      return;
    }
    if (P.relax && inRun.length > 1) inRun = relaxRun(inRun, (run.a + run.b) / 2, pitch, P.slip);
    inRun = inRun.filter((a) => {
      const ok = a.s >= run.a - EPS && a.s <= run.b + EPS;
      if (!ok) died.push(a.id);
      return ok;
    });
    if (inRun.length === 0) return;
    // 2. fill interior gaps that opened (e.g. an opening closing above)
    const filled: Anchor[] = [inRun[0]];
    for (let i = 1; i < inRun.length; i++) {
      const cur = filled[filled.length - 1];
      const nxt = inRun[i];
      let s = cur.s + pitch;
      let j = cur.j + 1;
      while (nxt.s - s >= pitch * 0.75 && j < nxt.j) {
        const a = { id: P.newId(), s, j, born: true };
        filled.push(a);
        born.push(a.id);
        s += pitch;
        j += 1;
      }
      filled.push(nxt);
    }
    // 3. births into exposed territory at the run ends, continuing the neighbour's phase
    while (filled[0].s - pitch >= run.a - EPS) {
      const a = { id: P.newId(), s: filled[0].s - pitch, j: filled[0].j - 1, born: true };
      filled.unshift(a);
      born.push(a.id);
    }
    while (filled[filled.length - 1].s + pitch <= run.b + EPS) {
      const l = filled[filled.length - 1];
      const a = { id: P.newId(), s: l.s + pitch, j: l.j + 1, born: true };
      filled.push(a);
      born.push(a.id);
    }
    out.push(...filled);
  });
  return { anchors: out, died, born };
}

function dedupe(list: Anchor[], minGap: number, died: number[]): Anchor[] {
  const out: Anchor[] = [];
  for (const a of list) {
    const l = out[out.length - 1];
    if (l && a.s - l.s < minGap) {
      if (a.id < l.id) {
        died.push(l.id);
        out[out.length - 1] = a;
      } else died.push(a.id);
    } else out.push(a);
  }
  return out;
}

/** Bounded slide toward nominal spacing, registered at the anchor nearest `reg`. */
function relaxRun(list: Anchor[], reg: number, pitch: number, slip: number): Anchor[] {
  const a = list.map((x) => ({ ...x }));
  let r = 0;
  let best = Infinity;
  a.forEach((x, i) => {
    const d = Math.abs(x.s - reg);
    if (d < best) {
      best = d;
      r = i;
    }
  });
  const dead = pitch * 0.02;
  for (let i = r + 1; i < a.length; i++) {
    const target = a[i - 1].s + pitch * (a[i].j - a[i - 1].j);
    const d = target - a[i].s;
    if (Math.abs(d) > dead) a[i].s += Math.max(-slip, Math.min(slip, d));
  }
  for (let i = r - 1; i >= 0; i--) {
    const target = a[i + 1].s - pitch * (a[i + 1].j - a[i].j);
    const d = target - a[i].s;
    if (Math.abs(d) > dead) a[i].s += Math.max(-slip, Math.min(slip, d));
  }
  return a;
}

function updateLoop(prev: Anchor[], P: LatticeParams): LatticeResult {
  const L = P.loopLength!;
  const { pitch } = P;
  const died: number[] = [];
  const born: number[] = [];
  const wrap = (s: number) => ((s % L) + L) % L;
  if (prev.length === 0) {
    let n = Math.max(2, Math.round(L / pitch));
    if (P.loopParity === 'even' && n % 2 === 1) n += L / pitch > n ? 1 : -1;
    if (P.loopParity === 'odd' && n % 2 === 0) n += L / pitch > n ? 1 : -1;
    n = Math.max(P.loopParity === 'odd' ? 3 : 2, n);
    const step = L / n;
    const shift = variationShift(P.variation, step);
    const anchors: Anchor[] = [];
    for (let i = 0; i < n; i++) {
      const a = { id: P.newId(), s: wrap((i + 0.5) * step + shift), j: i, born: true };
      anchors.push(a);
      born.push(a.id);
    }
    // anchors stay in phase order; the seam is where j wraps
    return { anchors, died, born };
  }
  // order by phase index (ancestry), not by position — the seam is where j wraps
  let list = prev.map((a) => ({ id: a.id, s: wrap(a.s), j: a.j })).sort((x, y) => x.j - y.j);
  const step = L / Math.max(1, list.length);
  if (P.relax && list.length > 2) {
    // register opposite the seam (the anchor in the middle of the phase order)
    const r = Math.floor(list.length / 2);
    const unwrapped = unwrapByOrder(list, L);
    const target = pitch;
    const dead = pitch * 0.02;
    for (let i = r + 1; i < unwrapped.length; i++) {
      const t = unwrapped[i - 1].s + target * (unwrapped[i].j - unwrapped[i - 1].j);
      const d = t - unwrapped[i].s;
      if (Math.abs(d) > dead) unwrapped[i].s += Math.max(-P.slip, Math.min(P.slip, d));
    }
    for (let i = r - 1; i >= 0; i--) {
      const t = unwrapped[i + 1].s - target * (unwrapped[i + 1].j - unwrapped[i].j);
      const d = t - unwrapped[i].s;
      if (Math.abs(d) > dead) unwrapped[i].s += Math.max(-P.slip, Math.min(P.slip, d));
    }
    list = unwrapped;
    // seam: gap between last and first (+L)
    for (;;) {
      const gap = list[0].s + L - list[list.length - 1].s;
      if (gap < 0.5 * pitch && list.length > 2) {
        // circumference shrank: the repeat at the seam dies
        const dying = list.pop()!;
        died.push(dying.id);
        continue;
      }
      if (gap >= 2 * pitch) {
        const l = list[list.length - 1];
        const a = { id: P.newId(), s: l.s + pitch, j: l.j + 1, born: true };
        list.push(a);
        born.push(a.id);
        continue;
      }
      break;
    }
    void step;
  }
  const anchors = list.map((a) => ({ ...a, s: wrap(a.s) }));
  return { anchors, died, born };
}

/** Make positions monotonic in phase order (unwrap across the seam). */
function unwrapByOrder(list: Anchor[], L: number): Anchor[] {
  const out = list.map((a) => ({ ...a }));
  for (let i = 1; i < out.length; i++) {
    while (out[i].s < out[i - 1].s) out[i].s += L;
    while (out[i].s - out[i - 1].s > L) out[i].s -= L;
  }
  return out;
}
