import { useStore, Tool } from './store';
import { BASE } from '../model/types';
import { Num, Check, Group, Sel, Text } from './widgets';
import { newId, SYSTEM_LABEL } from '../model/defaults';
import { restoreWall } from './actions';
import { purgeWall } from './actions';
import type { Project } from '../model/types';

const TOOLS: [Tool, string, string][] = [
  ['select', 'Select', 'V'],
  ['line', 'Line', 'L'],
  ['path', 'Path / Curve', 'P'],
  ['rect', 'Rectangle', 'R'],
  ['circle', 'Circle', 'C'],
  ['ellipse', 'Ellipse', 'E'],
  ['opening', 'Opening', 'O'],
  ['trim', 'Trim', 'T'],
];

export function ToolBar() {
  const tool = useStore((s) => s.tool);
  const set = useStore((s) => s.set);
  return (
    <div className="tools" data-testid="toolbar">
      {TOOLS.map(([t, label, key]) => (
        <button key={t} data-testid={`tool-${t}`} className={tool === t ? 'on' : ''} onClick={() => set({ tool: t })} title={`${label} (${key})`}>
          {label}
          <kbd>{key}</kbd>
        </button>
      ))}
    </div>
  );
}

export function StatesGroup() {
  const project = useStore((s) => s.project);
  const active = useStore((s) => s.activeState);
  const set = useStore((s) => s.set);
  const update = useStore((s) => s.update);
  const v = project.variants.find((x) => x.id === active);
  return (
    <Group title="Layout states" testid="states">
      <div className="state-tabs">
        <button data-testid="state-base" className={active === BASE ? 'on' : ''} onClick={() => set({ activeState: BASE, sel: { walls: [], opening: null, junction: null, crossing: null, cut: null, trim: null } })}>
          Base
        </button>
        {project.variants.map((x) => (
          <button key={x.id} data-testid={`state-${x.name}`} className={active === x.id ? 'on' : ''} onClick={() => set({ activeState: x.id, sel: { walls: [], opening: null, junction: null, crossing: null, cut: null, trim: null } })}>
            {x.name}
          </button>
        ))}
        <button
          data-testid="add-variant"
          onClick={() => {
            const id = newId('var');
            update((d) => {
              d.variants.push({ id, name: `Variant ${d.variants.length + 1}`, removed: [] });
            });
            set({ activeState: id });
          }}
        >
          + Variant
        </button>
      </div>
      {v && (
        <>
          <Text label="Name" value={v.name} onChange={(name) => update((d) => void (d.variants.find((x) => x.id === v.id)!.name = name))} testid="variant-name" />
          <div className="hint">
            Edits to inherited walls change the one shared wall. Deleting an inherited wall removes it from this Variant only. New walls belong to this Variant.
          </div>
          {v.removed.length > 0 && (
            <div className="list">
              <div className="lbl">Removed here:</div>
              {v.removed.map((id) => {
                const w = project.walls.find((x) => x.id === id);
                return (
                  <div key={id} className="row">
                    <span>{w?.name ?? id}</span>
                    <button onClick={() => restoreWall(id)}>Restore</button>
                  </div>
                );
              })}
            </div>
          )}
          <button
            className="danger"
            onClick={() => {
              update((d) => {
                const dd = d as Project;
                for (const w of dd.walls.filter((w) => w.origin === v.id)) purgeWall(dd, w.id);
                dd.openings = dd.openings.filter((o) => o.stateId !== v.id);
                dd.trims = dd.trims.filter((t) => t.stateId !== v.id);
                dd.variants = dd.variants.filter((x) => x.id !== v.id);
                for (const s of dd.assembly.sections) if (s.stateId === v.id) s.stateId = BASE;
              });
              set({ activeState: BASE });
            }}
          >
            Delete variant
          </button>
        </>
      )}
    </Group>
  );
}

export function SnapGroup() {
  const snaps = useStore((s) => s.snaps);
  const gridStep = useStore((s) => s.gridStep);
  const set = useStore((s) => s.set);
  const toggle = (k: keyof typeof snaps) => (v: boolean) => set({ snaps: { ...snaps, [k]: v } });
  return (
    <Group title="Snapping" testid="snapping">
      <div className="checks">
        <Check label="Grid" value={snaps.grid} onChange={toggle('grid')} testid="snap-grid" />
        <Check label="Endpoints" value={snaps.endpoints} onChange={toggle('endpoints')} testid="snap-endpoints" />
        <Check label="Paths" value={snaps.paths} onChange={toggle('paths')} testid="snap-paths" />
        <Check label="Junctions" value={snaps.junctions} onChange={toggle('junctions')} testid="snap-junctions" />
        <Check label="0°/45°" value={snaps.ortho} onChange={toggle('ortho')} testid="snap-ortho" />
      </div>
      <Num label="Grid step" value={gridStep} min={0.125} step={0.5} unit="in" onChange={(v) => set({ gridStep: v })} />
    </Group>
  );
}

export function MaterialGroup() {
  const m = useStore((s) => s.project.material);
  const update = useStore((s) => s.update);
  const setM = (k: keyof typeof m) => (v: number) => update((d) => void (d.material[k] = v));
  const thinOut = 2 * m.beadWidth - m.parallelOverlap;
  return (
    <Group title="Material / process" testid="material">
      <Num label="Bead width" value={m.beadWidth} min={0.1} step={0.05} unit="in" onChange={setM('beadWidth')} testid="mat-bead" />
      <Num label="Contact overlap" value={m.contactOverlap} min={0} step={0.05} unit="in" onChange={setM('contactOverlap')} testid="mat-contact" />
      <Num label="Parallel/return overlap" value={m.parallelOverlap} min={0} step={0.05} unit="in" onChange={setM('parallelOverlap')} testid="mat-parallel" />
      <Num label="Maximum overhang" value={m.maxOverhang} min={0} step={0.05} unit="in" onChange={setM('maxOverhang')} testid="mat-overhang" />
      <div className="derived">
        <div>THIN out-and-back width: <b>{thinOut.toFixed(2)} in</b></div>
        <div>THIN closed (single bead): <b>{m.beadWidth.toFixed(2)} in</b></div>
        <div>Lane pitch (parallel): <b>{(m.beadWidth - m.parallelOverlap).toFixed(2)} in</b></div>
        <div className="hint">Maximum Overhang is a hard limit for every bead, never a target.</div>
      </div>
    </Group>
  );
}

export function DefaultsGroup() {
  const project = useStore((s) => s.project);
  const update = useStore((s) => s.update);
  return (
    <Group title="New walls" open={false}>
      <Sel
        label="Default system"
        value={project.defaultSystemId}
        options={project.systems.filter((x) => x.type !== 'thin').map((x) => [x.id, x.name] as [string, string])}
        onChange={(v) => update((d) => void (d.defaultSystemId = v))}
      />
      <div className="hint">Changing one wall's system never changes this default ({SYSTEM_LABEL.hollow} unless set here).</div>
    </Group>
  );
}

export function DisplayGroup() {
  const s = useStore();
  return (
    <Group title="Display" testid="display">
      <div className="checks">
        <Check label="Architectural envelope" value={s.showEnvelope} onChange={(v) => s.set({ showEnvelope: v })} testid="show-envelope" />
        <Check label="Construction" value={s.showConstruction} onChange={(v) => s.set({ showConstruction: v })} testid="show-construction" />
        <Check label="Route (print/travel)" value={s.showRoute} onChange={(v) => s.set({ showRoute: v })} testid="show-route" />
        <Check label="Envelope vs construction" value={s.compare} onChange={(v) => s.set({ compare: v })} testid="show-compare" />
      </div>
    </Group>
  );
}

export function DesignPanel() {
  return (
    <div className="panel-scroll">
      <StatesGroup />
      <SnapGroup />
      <MaterialGroup />
      <DefaultsGroup />
      <DisplayGroup />
    </div>
  );
}
