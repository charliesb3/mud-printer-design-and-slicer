import { create } from 'zustand';
import { produce, Draft } from 'immer';
import type { Project } from '../model/types';
import { BASE } from '../model/types';
import { newProject } from '../model/defaults';
import type { GenerationResult } from '../engine/pipeline';
import { constructionHash, planHash, timingHash } from '../engine/hash';
import { buildPlan, timePlan, PrintPlan, Timing } from '../plan/plan';

export type Stage = 'design' | 'assembly' | 'systems' | 'simulate' | 'export';
export type Tool = 'select' | 'line' | 'path' | 'rect' | 'circle' | 'ellipse' | 'opening' | 'trim';
export type ViewMode = 'plan' | '3d' | 'elevation';

export interface Selection {
  walls: string[];
  opening: string | null;
  junction: string | null;
  crossing: string | null;
  cut: string | null;
  trim: string | null;
}

export const EMPTY_SEL: Selection = { walls: [], opening: null, junction: null, crossing: null, cut: null, trim: null };

export interface Snaps {
  grid: boolean;
  endpoints: boolean;
  paths: boolean;
  junctions: boolean;
  ortho: boolean;
}

export interface GenState {
  status: 'none' | 'running' | 'done' | 'error';
  progress: number;
  result: GenerationResult | null;
  error: string | null;
}

export interface Store {
  project: Project;
  past: Project[];
  future: Project[];
  stage: Stage;
  tool: Tool;
  view: ViewMode;
  activeState: string;
  sel: Selection;
  snaps: Snaps;
  gridStep: number;
  layer: number;
  showEnvelope: boolean;
  showConstruction: boolean;
  showRoute: boolean;
  compare: boolean;
  gen: GenState;
  plan: PrintPlan | null;
  timing: Timing | null;
  message: string | null;
  fileName: string | null;
  // actions
  update: (fn: (d: Draft<Project>) => void, label?: string) => void;
  undo: () => void;
  redo: () => void;
  setProject: (p: Project, fileName?: string | null) => void;
  set: (patch: Partial<Store>) => void;
  select: (patch: Partial<Selection>) => void;
  generate: () => void;
  ensureTiming: () => void;
  notify: (m: string | null) => void;
}

let worker: Worker | null = null;
let jobId = 0;

function getWorker(): Worker {
  if (!worker) worker = new Worker(new URL('../engine/worker.ts', import.meta.url), { type: 'module' });
  return worker;
}

export const useStore = create<Store>((set, get) => ({
  project: newProject('Untitled'),
  past: [],
  future: [],
  stage: 'design',
  tool: 'select',
  view: 'plan',
  activeState: BASE,
  sel: EMPTY_SEL,
  snaps: { grid: true, endpoints: true, paths: true, junctions: true, ortho: true },
  gridStep: 1,
  layer: 0,
  showEnvelope: true,
  showConstruction: true,
  showRoute: false,
  compare: false,
  gen: { status: 'none', progress: 0, result: null, error: null },
  plan: null,
  timing: null,
  message: null,
  fileName: null,

  update: (fn) => {
    const prev = get().project;
    const next = produce(prev, fn);
    if (next === prev) return;
    set({ project: next, past: [...get().past.slice(-199), prev], future: [] });
    get().ensureTiming();
  },
  undo: () => {
    const { past, project, future } = get();
    if (!past.length) return;
    set({ project: past[past.length - 1], past: past.slice(0, -1), future: [project, ...future] });
    get().ensureTiming();
  },
  redo: () => {
    const { past, project, future } = get();
    if (!future.length) return;
    set({ project: future[0], future: future.slice(1), past: [...past, project] });
    get().ensureTiming();
  },
  setProject: (p, fileName = null) => {
    set({
      project: p,
      past: [],
      future: [],
      sel: EMPTY_SEL,
      activeState: BASE,
      layer: 0,
      gen: { status: 'none', progress: 0, result: null, error: null },
      plan: null,
      timing: null,
      fileName,
    });
  },
  set: (patch) => set(patch),
  select: (patch) => set({ sel: { ...EMPTY_SEL, ...patch } }),
  notify: (m) => set({ message: m }),

  generate: () => {
    const project = get().project;
    const id = ++jobId;
    set({ gen: { ...get().gen, status: 'running', progress: 0, error: null } });
    const w = getWorker();
    w.onmessage = (e: MessageEvent) => {
      const d = e.data;
      if (d.id !== jobId) return; // superseded
      if (d.progress !== undefined) set({ gen: { ...get().gen, progress: d.progress } });
      if (d.error) set({ gen: { ...get().gen, status: 'error', error: d.error } });
      if (d.result) {
        const result = d.result as GenerationResult;
        // the plan is derived from the generation of exactly this project state
        const plan = buildPlan(project, result);
        const timing = timePlan(plan, project.machine.printSpeed, project.machine.travelSpeed, timingHash(project));
        set({ gen: { status: 'done', progress: 1, result, error: null }, plan, timing });
        get().ensureTiming();
      }
    };
    w.postMessage({ id, project });
  },

  /** Speed-only edits re-time the existing plan without regenerating. */
  ensureTiming: () => {
    const { project, plan, timing } = get();
    if (!plan || plan.hash !== planHash(project)) return;
    const th = timingHash(project);
    if (timing && timing.hash === th) return;
    set({ timing: timePlan(plan, project.machine.printSpeed, project.machine.travelSpeed, th) });
  },
}));

/** Lifecycle status of downstream results relative to the current project. */
export function lifecycle(s: Pick<Store, 'project' | 'gen' | 'plan' | 'timing'>) {
  const ch = constructionHash(s.project);
  const construction: 'none' | 'running' | 'current' | 'stale' | 'error' =
    s.gen.status === 'running' ? 'running' : s.gen.status === 'error' ? 'error' : !s.gen.result ? 'none' : s.gen.result.hash === ch ? 'current' : 'stale';
  const plan: 'none' | 'current' | 'stale' = !s.plan ? 'none' : s.plan.hash === planHash(s.project) ? 'current' : 'stale';
  return { construction, plan };
}
