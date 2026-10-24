import { useEffect } from 'react';
import { useStore, lifecycle } from './store';
import { useSim } from './simStore';
import { Num, Group, Chip, fmtTime, Sel } from './widgets';
import { positionAt } from '../plan/sim';
import { buildPlan, timePlan } from '../plan/plan';
import { timingHash } from '../engine/hash';
import { GenerateBar } from './SystemsPanel';

export function SimulationPanel() {
  const s = useStore();
  const sim = useSim();
  const { project: p, plan, timing, update } = s;
  const lc = lifecycle(s);

  useEffect(() => {
    if (!sim.playing) return;
    let raf = 0;
    let last = performance.now();
    const tick = (now: number) => {
      const dt = (now - last) / 1000;
      last = now;
      const st = useSim.getState();
      const tm = useStore.getState().timing;
      if (!tm) return;
      const t = Math.min(tm.total, st.t + dt * st.rate);
      st.set({ t, playing: t < tm.total });
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [sim.playing]);

  const replan = () => {
    const g = s.gen.result;
    if (!g) return;
    const pl = buildPlan(p, g);
    s.set({ plan: pl, timing: timePlan(pl, p.machine.printSpeed, p.machine.travelSpeed, timingHash(p)) });
  };

  const st = plan && timing ? positionAt(plan, timing, sim.t) : null;
  const mv = st && plan ? plan.moves[st.move] : null;
  const lift = st && plan ? plan.lifts[st.lift] : null;
  const remaining = timing ? timing.total - (st?.t ?? 0) : 0;
  const nTravel = plan ? plan.moves.filter((m) => m.kind === 'travel').length : 0;
  return (
    <div className="panel-scroll" data-testid="sim-panel">
      <Group title="Print plan">
        <div className="row">
          <Chip kind={lc.plan === 'current' ? 'ok' : lc.plan === 'stale' ? 'warn' : 'info'} testid="plan-status">
            Plan: {lc.plan === 'current' ? 'current' : lc.plan === 'stale' ? 'stale' : 'none'}
          </Chip>
          <Chip kind={lc.construction === 'current' ? 'ok' : lc.construction === 'stale' ? 'warn' : 'info'}>Construction: {lc.construction}</Chip>
        </div>
        {lc.construction !== 'current' && <GenerateBar />}
        {lc.construction === 'current' && lc.plan !== 'current' && (
          <button className="primary" onClick={replan} data-testid="replan">Re-plan from current construction</button>
        )}
        {plan && lc.plan === 'stale' && <div className="hint warn">Upstream changes made this plan stale; it still shows the previous plan.</div>}
      </Group>
      <Group title="Machine timing">
        <Num label="Print speed" value={p.machine.printSpeed} min={1} step={10} unit="in/min" onChange={(v) => update((d) => void (d.machine.printSpeed = v))} testid="print-speed" />
        <Num label="Travel speed" value={p.machine.travelSpeed} min={1} step={10} unit="in/min" onChange={(v) => update((d) => void (d.machine.travelSpeed = v))} testid="travel-speed" />
        <Num label="Z travel per lift" value={p.machine.liftZ} min={1} step={1} unit="in" onChange={(v) => update((d) => void (d.machine.liftZ = v))} testid="lift-z" />
        <div className="hint">Speed changes re-time the plan without regenerating geometry or order.</div>
      </Group>
      {plan && timing && (
        <>
          <Group title="Playback" testid="playback">
            <div className="btnrow">
              <button className="primary" data-testid="play" onClick={() => sim.set({ playing: !sim.playing, t: sim.t >= timing.total ? 0 : sim.t })}>
                {sim.playing ? 'Pause' : 'Play'}
              </button>
              <button data-testid="restart" onClick={() => sim.set({ t: 0, playing: false })}>Restart</button>
              <Sel
                value={String(sim.rate)}
                options={[['1', '1×'], ['10', '10×'], ['60', '60×'], ['300', '300×'], ['1200', '1200×']]}
                onChange={(v) => sim.set({ rate: Number(v) })}
                testid="sim-rate"
              />
              <Sel value={sim.view} options={[['3d', '3D'], ['top', 'Top']]} onChange={(v) => sim.set({ view: v })} testid="sim-view" />
            </div>
            <input
              data-testid="scrub"
              className="scrub"
              type="range"
              min={0}
              max={timing.total}
              step={timing.total / 2000 || 1}
              value={sim.t}
              onChange={(e) => sim.set({ t: Number(e.target.value), playing: false })}
            />
            <div className="kv" data-testid="sim-context">
              <div>Progress</div>
              <b>{timing.total ? ((100 * (st?.t ?? 0)) / timing.total).toFixed(1) : 0}%</b>
              <div>Elapsed / remaining</div>
              <b>{fmtTime(st?.t ?? 0)} / {fmtTime(remaining)}</b>
              <div>Lift</div>
              <b>{lift ? `${lift.index + 1} of ${plan.lifts.length} (Z ${lift.zBottom}–${lift.zTop} in)` : '—'}</b>
              <div>Layer</div>
              <b>{st ? `${st.layer + 1} of ${plan.layers.length} (top z ${plan.layers[st.layer].zTop.toFixed(2)})` : '—'}</b>
              <div>Move</div>
              <b>{st ? `${st.move + 1} of ${plan.moves.length} · ${st.kind}` : '—'}</b>
              <div>Next event</div>
              <b data-testid="next-event">
                {st && st.lift + 1 < plan.lifts.length
                  ? `Frame reposition before lift ${st.lift + 2} in ${fmtTime(timing.t[plan.lifts[st.lift].lastMove] - st.t)}`
                  : 'End of job'}
              </b>
              <div>Wall / system</div>
              <b>{mv && mv.kind === 'print' ? `${mv.wallIds.map((id) => p.walls.find((w) => w.id === id)?.name).join(', ')} · ${mv.systemIds.map((id) => p.systems.find((x) => x.id === id)?.name).join(', ')}` : '—'}</b>
            </div>
          </Group>
          <Group title="Totals">
            <div className="kv" data-testid="sim-totals">
              <div>Total time</div>
              <b data-testid="total-time">{fmtTime(timing.total)}</b>
              <div>Print length</div>
              <b data-testid="print-length">{plan.totals.print.toFixed(1)} in</b>
              <div>Travel length</div>
              <b>{plan.totals.travel.toFixed(1)} in ({nTravel} travels)</b>
              <div>Layers / lifts</div>
              <b>{plan.layers.length} / {plan.lifts.length}</b>
            </div>
            <table className="lifts" data-testid="lift-table">
              <thead>
                <tr><th>Lift</th><th>Layers</th><th>Z (in)</th><th>Time</th></tr>
              </thead>
              <tbody>
                {plan.lifts.map((l, i) => (
                  <tr key={i} className={st?.lift === i ? 'cur' : ''} data-testid={`lift-row-${i}`}>
                    <td title={i > 0 ? `Manual frame reposition: raise the frame ${l.zBottom - plan.lifts[i - 1].zBottom} in before this lift` : 'Starts on the build platform'}>
                      {i + 1}
                      {i > 0 ? ` ↥ +${l.zBottom - plan.lifts[i - 1].zBottom}` : ''}
                    </td>
                    <td>{l.firstLayer + 1}–{l.lastLayer + 1}</td>
                    <td>{l.zBottom}–{l.zTop}</td>
                    <td>{fmtTime(timing.perLift[i])}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            <div className="hint">↥ = manual frame reposition before the lift. Lifts finish in order and never return lower.</div>
          </Group>
        </>
      )}
    </div>
  );
}
