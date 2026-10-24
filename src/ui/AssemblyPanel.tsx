import { useMemo, useDeferredValue } from 'react';
import { useStore } from './store';
import { BASE } from '../model/types';
import type { TopCut, Section } from '../model/types';
import { Num, Sel, Text, Group, Check } from './widgets';
import { defaultSection, makeTopCut, newId } from '../model/defaults';
import { totalHeight, layerCount, globalCurves } from '../arch/layer';
import { preliminary } from '../engine/pipeline';
import { stateName } from '../arch/states';
import { liftRanges } from '../plan/plan';
import { focusFinding } from './actions';

export function AssemblyPanel() {
  const s = useStore();
  const { project: p, update } = s;
  const a = p.assembly;
  const N = layerCount(p);
  const H = totalHeight(p);
  const deferred = useDeferredValue(p);
  const pre = useMemo(() => preliminary(deferred), [deferred]);
  const stateOpts = [[BASE, 'Base'] as [string, string], ...p.variants.map((v) => [v.id, v.name] as [string, string])];
  const setSec = (id: string, fn: (x: Section) => void) => update((d) => fn(d.assembly.sections.find((x) => x.id === id)!));
  const lifts = liftRanges(N, a.layerHeight, p.machine.liftZ);
  return (
    <div className="panel-scroll" data-testid="assembly-panel">
      <Group title="Building height">
        <Num label="Layer height" value={a.layerHeight} min={0.05} step={0.05} unit="in" onChange={(v) => update((d) => void (d.assembly.layerHeight = v))} testid="layer-height" />
        <div className="derived">
          <div>Total height: <b data-testid="total-height">{H.toFixed(2)} in</b></div>
          <div>Layers: <b data-testid="layer-count">{N}</b></div>
          <div>Lifts at {p.machine.liftZ} in Z travel: <b>{lifts.length}</b></div>
        </div>
      </Group>
      <Group title="Sections (bottom → top)" testid="sections">
        {a.sections.map((sec, i) => (
          <div className="section-card" key={sec.id} data-testid={`section-${i}`}>
            <div className="row">
              <Text value={sec.name} onChange={(v) => setSec(sec.id, (x) => void (x.name = v))} />
              <button disabled={i === 0} onClick={() => update((d) => void d.assembly.sections.splice(i - 1, 0, d.assembly.sections.splice(i, 1)[0]))} title="Move down">↓</button>
              <button disabled={i === a.sections.length - 1} onClick={() => update((d) => void d.assembly.sections.splice(i + 1, 0, d.assembly.sections.splice(i, 1)[0]))} title="Move up">↑</button>
              <button className="danger" disabled={a.sections.length === 1} onClick={() => update((d) => void d.assembly.sections.splice(i, 1))}>✕</button>
            </div>
            <Num label="Height" value={sec.height} min={a.layerHeight} step={1} unit="in" onChange={(v) => setSec(sec.id, (x) => void (x.height = v))} testid={`section-${i}-height`} />
            <Sel label="Layout state" value={sec.stateId} options={stateOpts} onChange={(v) => setSec(sec.id, (x) => void (x.stateId = v))} testid={`section-${i}-state`} />
            <div className="lbl small">Transform reached at the top of this section (from the previous section's end):</div>
            <div className="xy">
              <Num label="Shift X" value={sec.end.dx} step={0.5} unit="in" onChange={(v) => setSec(sec.id, (x) => void (x.end.dx = v))} testid={`section-${i}-dx`} />
              <Num label="Shift Y" value={sec.end.dy} step={0.5} unit="in" onChange={(v) => setSec(sec.id, (x) => void (x.end.dy = v))} testid={`section-${i}-dy`} />
            </div>
            <div className="xy">
              <Num label="Rotate" value={sec.end.rot} step={1} unit="°" onChange={(v) => setSec(sec.id, (x) => void (x.end.rot = v))} testid={`section-${i}-rot`} />
              <Num label="Scale" value={sec.end.scale} min={0.1} step={0.01} onChange={(v) => setSec(sec.id, (x) => void (x.end.scale = v))} testid={`section-${i}-scale`} />
            </div>
          </div>
        ))}
        <button
          data-testid="add-section"
          onClick={() =>
            update((d) => {
              const last = d.assembly.sections[d.assembly.sections.length - 1];
              const sec = defaultSection(12, last?.stateId ?? BASE, `Section ${d.assembly.sections.length + 1}`);
              if (last) sec.end = { ...last.end };
              d.assembly.sections.push(sec);
            })
          }
        >
          + Add section
        </button>
      </Group>
      <Group title="Transform behaviour">
        <Sel
          label="Scaling"
          value={a.scaleMode}
          options={[['scale-construction', 'Scale Construction (default)'], ['preserve-physical', 'Preserve Physical Dimensions']]}
          onChange={(v) => update((d) => void (d.assembly.scaleMode = v))}
          testid="scale-mode"
        />
        <div className="xy">
          <Num label="Center X" value={a.center.x} onChange={(v) => update((d) => void (d.assembly.center.x = v))} />
          <Num label="Center Y" value={a.center.y} onChange={(v) => update((d) => void (d.assembly.center.y = v))} />
        </div>
        <button
          onClick={() => {
            let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
            for (const w of p.walls)
              for (const q of globalCurves.get(w).pts) {
                minX = Math.min(minX, q.x); minY = Math.min(minY, q.y); maxX = Math.max(maxX, q.x); maxY = Math.max(maxY, q.y);
              }
            if (Number.isFinite(minX)) update((d) => void (d.assembly.center = { x: (minX + maxX) / 2, y: (minY + maxY) / 2 }));
          }}
        >
          Center on building
        </button>
        <div className="hint">One transform center. Multiple independent centers are deferred (not faked).</div>
      </Group>
      <TopCutsGroup />
      <Group title={`Openings & profiles (${p.openings.length})`} testid="openings">
        {p.openings.length === 0 && <div className="hint">Add openings with the Opening tool in Design.</div>}
        {p.openings.map((o) => {
          const v = pre.openings.find((x) => x.id === o.id);
          const host = p.walls.find((w) => w.id === o.hostId);
          return (
            <div key={o.id} className={`opening-row ${v?.valid ? 'ok' : 'bad'}`}>
              <div className="row">
                <b>{host?.name}</b>
                <span>{o.shape} {o.width}×{o.height} @ {o.sill}</span>
                <button onClick={() => s.select({ opening: o.id })}>Edit</button>
              </div>
              <Sel value={o.shape} options={[['rect', 'Rectangular'], ['diamond', 'Diamond'], ['lens', 'Lens'], ['arch', 'Arch']]} onChange={(val) => update((d) => void (d.openings.find((x) => x.id === o.id)!.shape = val))} />
              <Check label="Header" value={o.header} onChange={(val) => update((d) => void (d.openings.find((x) => x.id === o.id)!.header = val))} />
              <div className="small">{v?.valid ? '✓' : '✗'} {v?.hint}{o.stateId ? ` · ${stateName(p, o.stateId)} only` : ''}</div>
            </div>
          );
        })}
      </Group>
      <Group title={`Preliminary support (${pre.findings.length})`} testid="prelim">
        <div className="hint">Fast architectural check of the envelope. Final, bead-level support comes from generated construction and is authoritative.</div>
        {pre.issues.map((x, i) => (
          <div className="row finding" key={`iss${i}`} data-testid="prelim-issue">✗ {x.message}</div>
        ))}
        {pre.findings.length === 0 && <div className="ok-text" data-testid="prelim-ok">No envelope overhang beyond {p.material.maxOverhang} in.</div>}
        {pre.findings.slice(0, 30).map((f, i) => (
          <div className="row finding" key={i} onClick={() => focusFinding(f.layer, f.at.x, f.at.y)}>
            Layer {f.layer + 1} (z {f.z.toFixed(2)}): envelope overhang {f.overhang.toFixed(2)} in at ({f.at.x.toFixed(1)}, {f.at.y.toFixed(1)})
          </div>
        ))}
        {pre.openings.filter((o) => o.needsHeader).length > 0 && (
          <div className="hint warn">Suggested headers: {pre.openings.filter((o) => o.needsHeader).length} rectangular opening(s). Final need depends on generated construction.</div>
        )}
      </Group>
    </div>
  );
}

function TopCutsGroup() {
  const s = useStore();
  const { project: p, update } = s;
  const add = (kind: TopCut['kind']) => {
    const ids = s.sel.walls.length ? s.sel.walls : p.walls.map((w) => w.id);
    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    for (const w of p.walls.filter((x) => ids.includes(x.id)))
      for (const q of globalCurves.get(w).pts) {
        minX = Math.min(minX, q.x); maxX = Math.max(maxX, q.x); minY = Math.min(minY, q.y); maxY = Math.max(maxY, q.y);
      }
    const H = totalHeight(p);
    const c = makeTopCut(kind, ids, {
      id: newId('cut'),
      x: kind === 'linear' ? minX : (minX + maxX) / 2,
      y: (minY + maxY) / 2,
      z0: kind === 'linear' ? H * 0.5 : H,
      slope: kind === 'linear' ? (H * 0.5) / Math.max(1, maxX - minX) : 0.2,
      stepLength: Math.max(6, (maxX - minX) / 4),
      stepHeight: H / 6,
      radius: Math.max(6, (maxX - minX) / 2),
      angle: kind === 'stepped' ? 0 : 0,
    });
    if (kind === 'stepped') c.x = minX;
    if (kind === 'stepped') c.z0 = H * 0.5;
    update((d) => void d.topCuts.push(c));
    s.set({ sel: { ...s.sel, cut: c.id } });
  };
  const setCut = (id: string, fn: (c: TopCut) => void) => update((d) => fn(d.topCuts.find((x) => x.id === id)!));
  return (
    <Group title={`Top cuts (${p.topCuts.length})`} testid="topcuts">
      <div className="hint">Applies to the selected walls ({s.sel.walls.length || 'all'}). Cuts only remove material, so construction adapts locally at the moving cut.</div>
      <div className="btnrow">
        <button onClick={() => add('linear')} data-testid="add-cut-linear">+ Linear</button>
        <button onClick={() => add('stepped')} data-testid="add-cut-stepped">+ Stepped</button>
        <button onClick={() => add('curved')} data-testid="add-cut-curved">+ Curved</button>
      </div>
      {p.topCuts.map((c) => (
        <div className="section-card" key={c.id}>
          <div className="row">
            <Text value={c.name} onChange={(v) => setCut(c.id, (x) => void (x.name = v))} />
            <button className="danger" onClick={() => update((d) => void (d.topCuts = d.topCuts.filter((x) => x.id !== c.id)))}>✕</button>
          </div>
          <div className="small">Targets: {c.wallIds.map((id) => p.walls.find((w) => w.id === id)?.name).join(', ')}</div>
          {s.sel.walls.length > 0 && (
            <button onClick={() => setCut(c.id, (x) => void (x.wallIds = [...s.sel.walls]))}>Target selected walls</button>
          )}
          <div className="xy">
            <Num label="X" value={c.x} step={1} onChange={(v) => setCut(c.id, (x) => void (x.x = v))} />
            <Num label="Y" value={c.y} step={1} onChange={(v) => setCut(c.id, (x) => void (x.y = v))} />
          </div>
          <div className="xy">
            <Num label="Direction" value={c.angle} step={5} unit="°" onChange={(v) => setCut(c.id, (x) => void (x.angle = v))} testid={`cut-angle`} />
            <Num label="Height at X,Y" value={c.z0} step={0.5} unit="in" onChange={(v) => setCut(c.id, (x) => void (x.z0 = v))} />
          </div>
          {c.kind === 'linear' && <Num label="Rise per inch" value={c.slope} step={0.05} onChange={(v) => setCut(c.id, (x) => void (x.slope = v))} />}
          {c.kind === 'stepped' && (
            <div className="xy">
              <Num label="Step length" value={c.stepLength} min={0.5} step={1} unit="in" onChange={(v) => setCut(c.id, (x) => void (x.stepLength = v))} />
              <Num label="Step height" value={c.stepHeight} step={0.5} unit="in" onChange={(v) => setCut(c.id, (x) => void (x.stepHeight = v))} />
            </div>
          )}
          {c.kind === 'curved' && <Num label="Radius" value={c.radius} min={1} step={1} unit="in" onChange={(v) => setCut(c.id, (x) => void (x.radius = v))} />}
        </div>
      ))}
    </Group>
  );
}
