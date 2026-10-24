import { useEffect, useMemo, useDeferredValue } from 'react';
import { useStore, lifecycle, Stage, ViewMode } from './store';
import { PlanCanvas } from './PlanCanvas';
import { ToolBar, DesignPanel } from './DesignPanel';
import { Inspector } from './Inspector';
import { AssemblyPanel } from './AssemblyPanel';
import { SystemsPanel } from './SystemsPanel';
import { SimulationPanel } from './SimulationPanel';
import { ExportPanel } from './ExportPanel';
import { View3D } from './View3D';
import { Elevation } from './Elevation';
import { SimTop } from './SimTop';
import { useSim } from './simStore';
import { Chip } from './widgets';
import { layerCount, totalHeight } from '../arch/layer';
import { envelopeFit } from '../arch/fit';
import { serializeProject, parseProject } from '../model/schema';
import { newProject } from '../model/defaults';
import { download, pickFile } from './files';
import { stateName } from '../arch/states';
import { stateTopology } from '../arch/layer';

const STAGES: [Stage, string][] = [
  ['design', '1 Designer'],
  ['assembly', '2 Assembly'],
  ['systems', '3 Wall Systems'],
  ['simulate', '4 Print Simulation'],
  ['export', '5 Export'],
];

export function App() {
  const s = useStore();
  useEffect(() => {
    (window as any).__mud = {
      useStore,
      useSim,
      serializeProject,
      parseProject,
      topology: (stateId: string) => {
        const t = stateTopology(useStore.getState().project, stateId);
        return { junctions: t.junctions.map((j) => ({ key: j.key, point: j.point })), crossings: t.crossings.map((c) => ({ key: c.key, point: c.point })) };
      },
    };
  }, []);
  const stage = s.stage;
  const viewOptions: [ViewMode, string][] = stage === 'design' ? [['plan', 'Plan']] : [['plan', 'Top'], ['3d', '3D'], ['elevation', 'Elevation']];
  const view = stage === 'design' ? 'plan' : s.view;
  return (
    <div className="app">
      <TopBar />
      <div className="main">
        <aside className="left">
          {stage === 'design' && (
            <>
              <ToolBar />
              <DesignPanel />
            </>
          )}
          {stage === 'assembly' && <AssemblyPanel />}
          {stage === 'systems' && <SystemsPanel />}
          {stage === 'simulate' && <SimulationPanel />}
          {stage === 'export' && <ExportPanel />}
        </aside>
        <main className="center">
          {stage !== 'simulate' && (
            <div className="viewtabs">
              {viewOptions.map(([v, l]) => (
                <button key={v} className={view === v ? 'on' : ''} onClick={() => s.set({ view: v })} data-testid={`view-${v}`}>
                  {l}
                </button>
              ))}
              {stage === 'design' && <span className="hint">Wheel: zoom · Right/middle drag or Space+drag: pan · F: fit · Esc: cancel</span>}
              {stage !== 'design' && <span className="hint">{stage === 'assembly' ? 'Architecture through Z (envelope)' : 'Construction at the selected layer'}</span>}
            </div>
          )}
          <div className="viewport">
            {stage === 'simulate' ? <SimView /> : view === 'plan' ? <PlanCanvas /> : view === '3d' ? <View3D mode={stage === 'assembly' || stage === 'design' ? 'envelope' : 'construction'} /> : <Elevation />}
          </div>
        </main>
        {(stage === 'design' || stage === 'assembly' || stage === 'systems') && (
          <aside className="right">
            <Inspector />
          </aside>
        )}
      </div>
      <BottomBar />
      {s.message && (
        <div className="toast" onClick={() => s.notify(null)} data-testid="toast">
          {s.message}
        </div>
      )}
    </div>
  );
}

function SimView() {
  const view = useSim((x) => x.view);
  return view === 'top' ? <SimTop /> : <View3D mode="simulation" />;
}

function TopBar() {
  const s = useStore();
  const lc = lifecycle(s);
  const save = () => {
    const name = (s.project.name || 'design').replace(/[^\w.-]+/g, '_');
    download(`${name}.muddesign`, serializeProject(s.project));
    s.notify(`Saved ${name}.muddesign`);
  };
  const open = async () => {
    const f = await pickFile('.muddesign,.json');
    if (!f) return;
    try {
      s.setProject(parseProject(f.text), f.name);
      s.notify(`Opened ${f.name} — generated construction and plans must be regenerated.`);
      window.dispatchEvent(new Event('mud-fit'));
    } catch (e) {
      s.notify(`Could not open ${f.name}: ${(e as Error).message}`);
    }
  };
  return (
    <header className="topbar">
      <div className="brand">Mud Designer</div>
      <input className="pname" data-testid="project-name" value={s.project.name} onChange={(e) => s.update((d) => void (d.name = e.target.value))} />
      <div className="btnrow">
        <button data-testid="new" onClick={() => (s.project.walls.length === 0 || window.confirm('Discard the current project?')) && s.setProject(newProject('Untitled'))}>New</button>
        <button data-testid="open" onClick={open}>Open…</button>
        <button data-testid="save" onClick={save}>Save</button>
        <button data-testid="undo" disabled={!s.past.length} onClick={() => s.undo()} title="Undo (Ctrl/Cmd+Z)">↶</button>
        <button data-testid="redo" disabled={!s.future.length} onClick={() => s.redo()} title="Redo (Ctrl/Cmd+Shift+Z)">↷</button>
      </div>
      <nav className="stages">
        {STAGES.map(([st, label]) => (
          <button key={st} data-testid={`stage-${st}`} className={s.stage === st ? 'on' : ''} onClick={() => s.set({ stage: st, tool: 'select' })}>
            {label}
          </button>
        ))}
      </nav>
      <div className="status">
        <Chip kind={lc.construction === 'current' ? 'ok' : lc.construction === 'stale' ? 'warn' : lc.construction === 'running' ? 'run' : lc.construction === 'error' ? 'bad' : 'info'} testid="chip-construction">
          Construction: {lc.construction === 'running' ? `${Math.round(s.gen.progress * 100)}%` : lc.construction}
        </Chip>
        <Chip kind={lc.plan === 'current' ? 'ok' : lc.plan === 'stale' ? 'warn' : 'info'} testid="chip-plan">
          Plan: {lc.plan}
        </Chip>
      </div>
    </header>
  );
}

function BottomBar() {
  const s = useStore();
  const p = useDeferredValue(s.project);
  const N = layerCount(s.project);
  const lh = s.project.assembly.layerHeight;
  const fit = useMemo(() => envelopeFit(p, 8), [p]);
  const li = Math.max(0, Math.min(N - 1, s.layer));
  return (
    <footer className="bottombar">
      {s.stage !== 'design' && N > 0 && (
        <div className="layer-ctl">
          <span>Layer</span>
          <input type="range" min={0} max={Math.max(0, N - 1)} value={li} onChange={(e) => s.set({ layer: Number(e.target.value) })} data-testid="layer-slider" />
          <b data-testid="layer-readout">
            {li + 1}/{N} · z {(li * lh).toFixed(2)}–{((li + 1) * lh).toFixed(2)} in
          </b>
        </div>
      )}
      {s.stage === 'design' && (
        <div className="layer-ctl">
          Editing <b data-testid="active-state">{stateName(s.project, s.activeState)}</b> · {s.project.walls.length} walls · {totalHeight(s.project)} in tall, {N} layers
        </div>
      )}
      <span className="grow" />
      <div data-testid="fit-status" className={fit.fits ? 'ok-text' : 'bad-text'}>
        {fit.empty ? 'Envelope: —' : fit.fits ? `✓ Fits ${s.project.machine.envelopeX}×${s.project.machine.envelopeY} in` : `✗ Outside printer envelope (${Object.entries(fit.over).filter(([, v]) => v > 1e-6).map(([k, v]) => `${k} +${v.toFixed(1)}`).join(', ')} in)`}
      </div>
      {s.fileName && <span className="small">· {s.fileName}</span>}
    </footer>
  );
}
