import { useStore, lifecycle } from './store';
import type { WallSystem, SystemType } from '../model/types';
import { Num, Sel, Text, Group, Chip } from './widgets';
import { defaultSystem, newId, SYSTEM_LABEL } from '../model/defaults';
import { systemSpec } from '../construct/systems';
import { DisplayGroup } from './DesignPanel';
import { focusFinding } from './actions';

export function GenerateBar() {
  const s = useStore();
  const lc = lifecycle(s);
  const label = { none: 'Not generated', running: `Generating… ${Math.round(s.gen.progress * 100)}%`, current: 'Current', stale: 'Stale', error: 'Error' }[lc.construction];
  const kind = { none: 'info', running: 'run', current: 'ok', stale: 'warn', error: 'bad' }[lc.construction] as 'info' | 'run' | 'ok' | 'warn' | 'bad';
  return (
    <div className="genbar">
      <button className="primary" data-testid="generate" onClick={() => s.generate()} disabled={s.project.walls.length === 0}>
        {lc.construction === 'running' ? 'Restart generation' : 'Generate construction'}
      </button>
      <Chip kind={kind} testid="construction-status">{label}</Chip>
      {s.gen.result && lc.construction !== 'running' && <span className="small">{s.gen.result.layers.length} layers · {s.gen.result.ms} ms</span>}
      {s.gen.error && <pre className="error">{s.gen.error.slice(0, 400)}</pre>}
    </div>
  );
}

export function SystemsPanel() {
  const s = useStore();
  const { project: p, update } = s;
  const res = s.gen.result;
  const lc = lifecycle(s);
  const setSys = (id: string, fn: (x: WallSystem) => void) => update((d) => fn(d.systems.find((x) => x.id === id)!));
  return (
    <div className="panel-scroll" data-testid="systems-panel">
      <Group title="Generation">
        <GenerateBar />
        <div className="hint">Editing architecture never runs final generation; results are marked stale until you regenerate.</div>
      </Group>
      <DisplayGroup />
      <RoutingGroup />
      <Group title="Wall Systems" testid="systems-list">
        {p.systems.map((sys) => {
          const users = p.walls.filter((w) => w.systemId === sys.id);
          const spec = systemSpec(sys, 10, true, p.material, 1, p.assembly.scaleMode);
          return (
            <div className="section-card" key={sys.id} data-testid={`system-${sys.type}`}>
              <div className="row">
                <Text value={sys.name} onChange={(v) => setSys(sys.id, (x) => void (x.name = v))} />
                <span className="small">{SYSTEM_LABEL[sys.type]} · {users.length} wall{users.length === 1 ? '' : 's'}</span>
              </div>
              {sys.type === 'skin-web' && (
                <>
                  <Num label="Target web angle" value={sys.webAngle} min={15} max={80} step={5} unit="°" onChange={(v) => setSys(sys.id, (x) => void (x.webAngle = v))} testid="web-angle" />
                  <div className="small">Derived for a 10 in wall: node pitch {spec.pitch.toFixed(2)} in, web spacing {(spec.pitch * 2).toFixed(2)} in</div>
                </>
              )}
              {sys.type === 'parallel' && <Num label="Lanes" value={sys.pathCount} min={2} max={12} step={1} onChange={(v) => setSys(sys.id, (x) => void (x.pathCount = Math.round(v)))} testid="lanes" />}
              {(sys.type === 'interleaved' || sys.type === 'linked') && (
                <Num label={sys.type === 'interleaved' ? 'Strands' : 'Rows'} value={sys.pathCount} min={2} max={4} step={1} onChange={(v) => setSys(sys.id, (x) => void (x.pathCount = Math.round(v)))} testid={`${sys.type}-count`} />
              )}
              {(sys.type === 'interleaved' || sys.type === 'linked' || sys.type === 'chained') && (
                <>
                  <Num label={sys.type === 'chained' ? 'Loop pitch (0 = auto)' : 'Wavelength (0 = auto)'} value={sys.wavelength} min={0} step={1} unit="in" onChange={(v) => setSys(sys.id, (x) => void (x.wavelength = v))} />
                  <div className="small">Repeat for a 10 in wall: {spec.pitch.toFixed(2)} in</div>
                </>
              )}
              {(sys.type === 'interleaved' || sys.type === 'linked' || sys.type === 'chained') && (
                <Sel label="Ends" value={sys.endStyle} options={[['flat', 'Flat'], ['rounded', 'Rounded'], ['looped', 'Looped (ears)']]} onChange={(v) => setSys(sys.id, (x) => void (x.endStyle = v))} testid={`${sys.type}-ends`} />
              )}
              {(sys.type === 'hollow' || sys.type === 'skin-web' || sys.type === 'parallel') && (
                <Sel label="Ends" value={sys.endStyle === 'flat' ? 'flat' : 'rounded'} options={[['flat', 'Flat'], ['rounded', 'Rounded']]} onChange={(v) => setSys(sys.id, (x) => void (x.endStyle = v))} />
              )}
              <div className="btnrow">
                {spec.cells && (
                  <button onClick={() => setSys(sys.id, (x) => void (x.variation += 1))} data-testid={`try-again-${sys.type}`} title="Alternate valid solution with the same parameters">
                    Try again (variation {sys.variation})
                  </button>
                )}
                {s.sel.walls.length > 0 && sys.type !== 'thin' && (
                  <button
                    data-testid={`assign-${sys.type}`}
                    onClick={() =>
                      update((d) => {
                        for (const w of d.walls) if (s.sel.walls.includes(w.id) && w.kind === 'thick') w.systemId = sys.id;
                      })
                    }
                  >
                    Assign to {s.sel.walls.length} selected
                  </button>
                )}
              </div>
            </div>
          );
        })}
        <div className="btnrow">
          {(['skin-web', 'parallel', 'interleaved', 'linked', 'chained'] as SystemType[]).map((t) => (
            <button key={t} onClick={() => update((d) => void d.systems.push({ ...defaultSystem(t, newId('sys')), name: `${SYSTEM_LABEL[t]} ${d.systems.filter((x) => x.type === t).length + 1}` }))}>
              + {SYSTEM_LABEL[t]}
            </button>
          ))}
        </div>
      </Group>
      {res && (
        <Group title={`Final support (${res.findings.length})`} testid="final-support">
          {lc.construction !== 'current' && <div className="hint warn">Results are from a previous state of the design (stale).</div>}
          {(res.issues ?? []).map((x, i) => (
            <div key={`i${i}`} className="row finding" data-testid="arch-issue">✗ {x.message}</div>
          ))}
          {res.findings.length === 0 && <div className="ok-text" data-testid="final-ok">Every bead is supported within {p.material.maxOverhang} in.</div>}
          {res.findings.slice(0, 50).map((f, i) => (
            <div key={i} className="row finding" onClick={() => focusFinding(f.layer, f.x, f.y)} data-testid="finding">
              Layer {f.layer + 1} (z {f.z.toFixed(2)}): {f.message} at ({f.x.toFixed(1)}, {f.y.toFixed(1)})
            </div>
          ))}
          {res.notes.length > 0 && (
            <div className="hint">
              {res.notes.slice(0, 10).map((n, i) => (
                <div key={i}>• {n}</div>
              ))}
            </div>
          )}
        </Group>
      )}
    </div>
  );
}

function RoutingGroup() {
  const s = useStore();
  const r = s.project.routing;
  return (
    <Group title="Routing constraints" open={false} testid="routing">
      <div className="hint">Constraints on the route only — construction geometry is never edited by routing.</div>
      <Sel label="Loop direction" value={r.direction} options={[['auto', 'Automatic'], ['ccw', 'Counter-clockwise'], ['cw', 'Clockwise']]} onChange={(v) => s.update((d) => void (d.routing.direction = v))} testid="route-direction" />
      <label className="check">
        <input
          type="checkbox"
          data-testid="route-fixed-start"
          checked={!!r.start}
          onChange={(e) => s.update((d) => void (d.routing.start = e.target.checked ? { x: 0, y: 0 } : null))}
        />
        Start every layer near a fixed point
      </label>
      {r.start && (
        <div className="xy">
          <Num label="X" value={r.start.x} onChange={(v) => s.update((d) => void (d.routing.start = { ...d.routing.start!, x: v }))} />
          <Num label="Y" value={r.start.y} onChange={(v) => s.update((d) => void (d.routing.start = { ...d.routing.start!, y: v }))} />
        </div>
      )}
    </Group>
  );
}
