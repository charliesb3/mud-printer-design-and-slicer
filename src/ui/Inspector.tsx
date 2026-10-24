import { useStore } from './store';
import { BASE } from '../model/types';
import type { Wall, Shape, Opening, Project } from '../model/types';
import { Num, Sel, Text, Group, Check } from './widgets';
import { rotateSelection, selectConnected, duplicateSelection, deleteSelection, toggleCrossing, moveSelection } from './actions';
import { stateTopology, globalCurves } from '../arch/layer';
import { validateOpening } from '../arch/openingCheck';
import { stateName } from '../arch/states';
import { SYSTEM_LABEL } from '../model/defaults';
import { crossingKey } from '../arch/topology';
import { curvatureIssue, junctionIssues } from '../arch/validity';

export function Inspector() {
  const s = useStore();
  const { sel, project } = s;
  if (sel.opening) {
    const o = project.openings.find((x) => x.id === sel.opening);
    if (o) return <OpeningInspector o={o} />;
  }
  if (sel.junction) return <JunctionInspector k={sel.junction} />;
  if (sel.crossing) return <CrossingInspector k={sel.crossing} />;
  if (sel.trim) {
    const t = project.trims.find((x) => x.id === sel.trim);
    if (t)
      return (
        <Group title="Trim">
          <div className="hint">Non-destructive removal of part of {project.walls.find((w) => w.id === t.wallId)?.name} in {t.stateId ? stateName(project, t.stateId) : 'all states'}.</div>
          <button className="danger" onClick={() => deleteSelection()}>Delete trim</button>
        </Group>
      );
  }
  const walls = project.walls.filter((w) => sel.walls.includes(w.id));
  if (walls.length === 0)
    return (
      <div className="panel-scroll">
        <Group title="Inspector">
          <div className="hint">
            Select a wall, opening, junction (circle marker) or crossing (× marker). Draw with the tools above; snapping can be toggled. Shift-click to multi-select; drag on empty space to box-select.
          </div>
        </Group>
        <TrimList />
      </div>
    );
  return <WallInspector walls={walls} />;
}

function TrimList() {
  const project = useStore((s) => s.project);
  const active = useStore((s) => s.activeState);
  const select = useStore((s) => s.select);
  const trims = project.trims.filter((t) => t.stateId === null || t.stateId === active);
  if (!trims.length) return null;
  return (
    <Group title={`Trims (${trims.length})`} open={false}>
      {trims.map((t) => (
        <div className="row" key={t.id}>
          <span>{project.walls.find((w) => w.id === t.wallId)?.name}: {t.s0.toFixed(1)}–{t.s1.toFixed(1)} in</span>
          <button onClick={() => select({ trim: t.id })}>Select</button>
        </div>
      ))}
    </Group>
  );
}

function WallInspector({ walls }: { walls: Wall[] }) {
  const s = useStore();
  const { project, update } = s;
  const ids = walls.map((w) => w.id);
  const w0 = walls[0];
  const all = <K extends keyof Wall>(k: K, v: Wall[K]) =>
    update((d) => {
      for (const w of d.walls) if (ids.includes(w.id)) (w as Wall)[k] = v;
    });
  const same = <K extends keyof Wall>(k: K) => walls.every((w) => w[k] === w0[k]);
  const sysOptions = project.systems.map((x) => [x.id, `${x.name}`] as [string, string]);
  const setKind = (k: Wall['kind']) =>
    update((d) => {
      for (const w of d.walls) {
        if (!ids.includes(w.id)) continue;
        w.kind = k;
        if (k === 'thin') w.systemId = d.systems.find((x) => x.type === 'thin')?.id ?? w.systemId;
        else if (d.systems.find((x) => x.id === w.systemId)?.type === 'thin') w.systemId = d.defaultSystemId;
      }
    });
  return (
    <div className="panel-scroll" data-testid="wall-inspector">
      <Group title={walls.length === 1 ? w0.name : `${walls.length} walls`}>
        {walls.length === 1 && <Text label="Name" value={w0.name} onChange={(v) => all('name', v)} testid="wall-name" />}
        {walls.length === 1 && <div className="hint">Belongs to: {w0.origin === BASE ? 'Base (inherited by Variants)' : stateName(project, w0.origin)} · id {w0.id.slice(-6)}</div>}
        <div className="seg" data-testid="wall-kind">
          <button className={same('kind') && w0.kind === 'thick' ? 'on' : ''} onClick={() => setKind('thick')} data-testid="kind-thick">THICK</button>
          <button className={same('kind') && w0.kind === 'thin' ? 'on' : ''} onClick={() => setKind('thin')} data-testid="kind-thin">THIN</button>
        </div>
        {walls.every((w) => w.kind === 'thick') && (
          <>
            <Num label="Thickness" value={w0.thickness} min={1} step={0.5} unit="in" onChange={(v) => all('thickness', v)} testid="wall-thickness" />
            <Sel label="Alignment" value={w0.alignment} options={[['center', 'Centered'], ['left', 'Left of path'], ['right', 'Right of path']]} onChange={(v) => all('alignment', v)} testid="wall-alignment" />
            <Sel label="Wall System" value={same('systemId') ? w0.systemId : ''} options={[...(same('systemId') ? [] : [['', '(mixed)'] as [string, string]]), ...sysOptions.filter(([id]) => project.systems.find((x) => x.id === id)?.type !== 'thin')]} onChange={(v) => v && all('systemId', v)} testid="wall-system" />
          </>
        )}
        {walls.every((w) => w.kind === 'thin') && (
          <div className="derived">
            THIN: {w0.shape.type === 'path' && !w0.shape.closed ? `open — prints out-and-back, ${(2 * project.material.beadWidth - project.material.parallelOverlap).toFixed(2)} in wide` : `closed — single bead, ${project.material.beadWidth.toFixed(2)} in wide`}
          </div>
        )}
        <Sel label="Corners" value={w0.cornerStyle} options={[['miter', 'Mitered'], ['round', 'Rounded']]} onChange={(v) => all('cornerStyle', v)} testid="wall-corners" />
        <Sel label="Free ends" value={w0.endShape ?? 'square'} options={[['square', 'Square'], ['round', 'Rounded']]} onChange={(v) => all('endShape', v)} testid="wall-ends" />
        <div className="btnrow">
          <button onClick={() => rotateSelection(-15)}>⟲ 15°</button>
          <button onClick={() => rotateSelection(15)}>⟳ 15°</button>
          <button onClick={() => rotateSelection(90)}>⟳ 90°</button>
          <button onClick={() => duplicateSelection()} data-testid="duplicate">Duplicate</button>
          <button onClick={() => selectConnected()} data-testid="select-connected">Select connected</button>
          <button className="danger" onClick={() => deleteSelection()} data-testid="delete">
            {s.activeState !== BASE && walls.some((w) => w.origin === BASE) ? 'Remove from variant' : 'Delete'}
          </button>
        </div>
        <MoveBy />
      </Group>
      {walls.map((w) => curvatureIssue(project, w)).filter(Boolean).map((x) => (
        <div className="validation bad" key={x!.wallId} data-testid="wall-issue">
          ✗ {x!.message}
        </div>
      ))}
      {walls.length === 1 && <GeometryEditor w={w0} />}
      {walls.length === 1 && <WallOpenings w={w0} />}
    </div>
  );
}

function MoveBy() {
  return (
    <div className="btnrow small">
      <span className="lbl">Nudge</span>
      <button onClick={() => moveSelection(-1, 0)}>←</button>
      <button onClick={() => moveSelection(1, 0)}>→</button>
      <button onClick={() => moveSelection(0, 1)}>↑</button>
      <button onClick={() => moveSelection(0, -1)}>↓</button>
    </div>
  );
}

function GeometryEditor({ w }: { w: Wall }) {
  const update = useStore((s) => s.update);
  const setShape = (fn: (sh: Shape) => Shape) =>
    update((d) => {
      const ww = d.walls.find((x) => x.id === w.id)!;
      ww.shape = fn(JSON.parse(JSON.stringify(ww.shape)));
    });
  const sh = w.shape;
  const c = globalCurves.get(w);
  return (
    <Group title={`Geometry — ${sh.type === 'path' ? (sh.nodes.length === 2 && !sh.closed ? 'line' : sh.closed ? 'closed path' : 'path') : sh.type}`} testid="geometry">
      <div className="hint">Length {c.length.toFixed(2)} in · {c.corners.length} corner{c.corners.length === 1 ? '' : 's'}{c.closed ? ' · closed' : ''}</div>
      {sh.type === 'path' && (
        <>
          {sh.nodes.map((n, i) => (
            <div className="xy" key={i}>
              <span className="lbl">P{i + 1}</span>
              <Num value={n.x} step={1} onChange={(v) => setShape((x) => ((x as any).nodes[i].x = v, x))} testid={`node-${i}-x`} />
              <Num value={n.y} step={1} onChange={(v) => setShape((x) => ((x as any).nodes[i].y = v, x))} testid={`node-${i}-y`} />
            </div>
          ))}
          <Check label="Closed" value={sh.closed} onChange={(v) => setShape((x) => ({ ...(x as any), closed: v }))} />
        </>
      )}
      {sh.type === 'rect' && (
        <>
          <div className="xy"><span className="lbl">Center</span><Num value={sh.cx} onChange={(v) => setShape((x) => ({ ...(x as any), cx: v }))} /><Num value={sh.cy} onChange={(v) => setShape((x) => ({ ...(x as any), cy: v }))} /></div>
          <div className="xy"><span className="lbl">Size</span><Num value={sh.w} min={0.5} onChange={(v) => setShape((x) => ({ ...(x as any), w: v }))} testid="rect-w" /><Num value={sh.h} min={0.5} onChange={(v) => setShape((x) => ({ ...(x as any), h: v }))} testid="rect-h" /></div>
          <Num label="Rotation" value={sh.rot} unit="°" onChange={(v) => setShape((x) => ({ ...(x as any), rot: v }))} />
        </>
      )}
      {sh.type === 'circle' && (
        <>
          <div className="xy"><span className="lbl">Center</span><Num value={sh.cx} onChange={(v) => setShape((x) => ({ ...(x as any), cx: v }))} /><Num value={sh.cy} onChange={(v) => setShape((x) => ({ ...(x as any), cy: v }))} /></div>
          <Num label="Radius" value={sh.r} min={0.5} onChange={(v) => setShape((x) => ({ ...(x as any), r: v }))} testid="circle-r" />
        </>
      )}
      {sh.type === 'ellipse' && (
        <>
          <div className="xy"><span className="lbl">Center</span><Num value={sh.cx} onChange={(v) => setShape((x) => ({ ...(x as any), cx: v }))} /><Num value={sh.cy} onChange={(v) => setShape((x) => ({ ...(x as any), cy: v }))} /></div>
          <div className="xy"><span className="lbl">Radii</span><Num value={sh.rx} min={0.5} onChange={(v) => setShape((x) => ({ ...(x as any), rx: v }))} /><Num value={sh.ry} min={0.5} onChange={(v) => setShape((x) => ({ ...(x as any), ry: v }))} /></div>
          <Num label="Rotation" value={sh.rot} unit="°" onChange={(v) => setShape((x) => ({ ...(x as any), rot: v }))} />
        </>
      )}
    </Group>
  );
}

function WallOpenings({ w }: { w: Wall }) {
  const project = useStore((s) => s.project);
  const select = useStore((s) => s.select);
  const ops = project.openings.filter((o) => o.hostId === w.id);
  if (!ops.length) return null;
  return (
    <Group title={`Openings (${ops.length})`}>
      {ops.map((o) => (
        <div className="row" key={o.id}>
          <span>{o.shape} {o.width}×{o.height} at {o.s.toFixed(1)} · {o.stateId ? stateName(project, o.stateId) : 'all states'}</span>
          <button onClick={() => select({ opening: o.id })}>Edit</button>
        </div>
      ))}
    </Group>
  );
}

export function OpeningInspector({ o }: { o: Opening }) {
  const s = useStore();
  const { project, update } = s;
  const host = project.walls.find((w) => w.id === o.hostId);
  const set = <K extends keyof Opening>(k: K, v: Opening[K]) =>
    update((d) => {
      const x = d.openings.find((q) => q.id === o.id);
      if (x) (x as Opening)[k] = v;
    });
  const chk = validateOpening(project, o);
  const L = host ? globalCurves.get(host).length : 0;
  return (
    <div className="panel-scroll" data-testid="opening-inspector">
      <Group title="Opening">
        <div className="hint">Removes the complete wall construction of {host?.name} (measured along the host).</div>
        <Num label="Position (along host)" value={o.s} min={0} max={L} step={1} unit="in" onChange={(v) => set('s', v)} testid="op-s" />
        <Num label="Width" value={o.width} min={1} step={1} unit="in" onChange={(v) => set('width', v)} testid="op-width" />
        <Num label="Sill height" value={o.sill} min={0} step={0.5} unit="in" onChange={(v) => set('sill', v)} testid="op-sill" />
        <Num label="Height" value={o.height} min={1} step={0.5} unit="in" onChange={(v) => set('height', v)} testid="op-height" />
        <Sel label="Profile" value={o.shape} options={[['rect', 'Rectangular'], ['diamond', 'Diamond'], ['lens', 'Lens'], ['arch', 'Arch (rounded)']]} onChange={(v) => set('shape', v)} testid="op-shape" />
        <Check label="Explicit header (lintel)" value={o.header} onChange={(v) => set('header', v)} testid="op-header" />
        <Sel label="Through height" value={o.transform} options={[['plumb', 'Vertical / Plumb'], ['follow', 'Follow wall']]} onChange={(v) => set('transform', v)} testid="op-transform" />
        <Sel
          label="Applies to"
          value={o.stateId ?? '*'}
          options={[['*', 'All states'], ...[{ id: BASE, name: 'Base only' }, ...project.variants].map((v) => [v.id, v.id === BASE ? 'Base only' : v.name] as [string, string])]}
          onChange={(v) => set('stateId', v === '*' ? null : v)}
          testid="op-state"
        />
        <div className={`validation ${chk.valid ? 'ok' : 'bad'}`} data-testid="op-validation">
          {chk.valid ? '✓ ' : '✗ '}
          {chk.hint}
        </div>
        <button className="danger" onClick={() => deleteSelection()}>Delete opening</button>
      </Group>
    </div>
  );
}

function JunctionInspector({ k }: { k: string }) {
  const s = useStore();
  const { project, update } = s;
  const topo = stateTopology(project, s.activeState);
  const j = topo.junctions.find((x) => x.key === k);
  const setting = project.junctions[k];
  const walls = j?.members.map((m) => project.walls.find((w) => w.id === m.wallId)) ?? [];
  const systems = new Set(walls.map((w) => w?.systemId));
  return (
    <div className="panel-scroll" data-testid="junction-inspector">
      <Group title="Junction">
        {!j && <div className="hint">This junction does not exist in the active state.</div>}
        {j && (
          <>
            <div className="hint">A relationship among walls (persists while they meet).</div>
            {j.members.map((m) => {
              const w = project.walls.find((x) => x.id === m.wallId);
              return (
                <div className="row" key={m.wallId + m.role}>
                  <span>
                    {w?.name} — {m.role === 'through' ? 'host (passes through)' : `${m.role} end`} · {project.systems.find((x) => x.id === w?.systemId)?.name}
                  </span>
                </div>
              );
            })}
            <div className="hint">
              {j.members.some((m) => m.role === 'through') ? 'T: the ending wall butts into the host face; its construction splices into the host.' : j.members.length === 2 ? (systems.size === 1 ? 'Same system: the walls act as one construction domain.' : 'Different systems: each keeps its character; faces connect locally.') : 'Multi-way junction.'}
            </div>
            {junctionIssues(project)
              .filter((x) => j.members.some((m) => m.wallId === x.wallId))
              .map((x, i) => (
                <div className="validation bad" key={i}>✗ {x.message}</div>
              ))}
            <Sel
              label="Treatment"
              value={setting?.treatment ?? 'miter'}
              options={[['miter', 'Mitered'], ['round', 'Rounded']]}
              onChange={(v) => update((d) => void (d.junctions[k] = { treatment: v }))}
              testid="junction-treatment"
            />
          </>
        )}
      </Group>
    </div>
  );
}

function CrossingInspector({ k }: { k: string }) {
  const s = useStore();
  const { project } = s;
  const [a, b] = k.split('|');
  const connected = project.connectedCrossings.includes(crossingKey(a, b));
  const wa = project.walls.find((w) => w.id === a);
  const wb = project.walls.find((w) => w.id === b);
  return (
    <div className="panel-scroll" data-testid="crossing-inspector">
      <Group title="Crossing">
        <div className="hint">
          {wa?.name} and {wb?.name} cross geometrically. A crossing is not a connection unless you make it one: connected crossings let the constructions interweave and the route switch there.
        </div>
        <Check label="Intentionally connected" value={connected} onChange={() => toggleCrossing(a, b)} testid="crossing-connected" />
      </Group>
    </div>
  );
}

export function systemsUsed(p: Project): string[] {
  return [...new Set(p.walls.map((w) => SYSTEM_LABEL[p.systems.find((s) => s.id === w.systemId)?.type ?? 'hollow']))];
}
