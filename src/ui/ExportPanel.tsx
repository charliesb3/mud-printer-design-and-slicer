import { useMemo, useState } from 'react';
import { useStore, lifecycle } from './store';
import { Group, Chip } from './widgets';
import { exportMudJob, serializeMudJob } from '../plan/mudjob';
import { compareMotion, jobMotion, planMotion, simulationMotion, FidelityReport } from '../plan/fidelity';
import { envelopeFit } from '../arch/fit';
import { download } from './files';

export function ExportPanel() {
  const s = useStore();
  const { project: p, plan, timing, gen } = s;
  const lc = lifecycle(s);
  const fit = useMemo(() => envelopeFit(p), [p]);
  const [report, setReport] = useState<{ sim: FidelityReport; job: FidelityReport } | null>(null);
  const ready = plan && timing && gen.result && lc.plan === 'current' && lc.construction === 'current';
  const job = useMemo(() => (ready ? exportMudJob(p, plan!, timing!, gen.result!.findings, gen.result!.notes.filter((n) => n.startsWith('Layer')), gen.result!.issues ?? []) : null), [ready, p, plan, timing, gen.result]);
  return (
    <div className="panel-scroll" data-testid="export-panel">
      <Group title="Export print job (.mudjob)">
        {!ready && <div className="hint warn">Generate construction and plan the print first (both must be current).</div>}
        {job && (
          <>
            <div className="row">
              <Chip kind={job.executable ? 'ok' : 'bad'} testid="job-executable">{job.executable ? 'Executable' : 'Not executable'}</Chip>
              <span className="small">{job.lifts.length} lift(s) · {job.lifts.reduce((a, l) => a + l.gcode.length, 0)} lines</span>
            </div>
            {job.unresolved.map((u) => (
              <div className="hint warn" key={u.id}>
                {u.summary}
              </div>
            ))}
            <div className="kv">
              <div>XY bounds</div>
              <b>
                {job.xy_bounds.min_x.toFixed(1)}, {job.xy_bounds.min_y.toFixed(1)} → {job.xy_bounds.max_x.toFixed(1)}, {job.xy_bounds.max_y.toFixed(1)}
              </b>
              <div>Feeds</div>
              <b>{job.machine.feeds_in_min.print} / {job.machine.feeds_in_min.travel} in/min</b>
            </div>
            <button className="primary" data-testid="export-mudjob" onClick={() => download(`${p.name || 'building'}.mudjob`, serializeMudJob(job), 'application/json')}>
              Export .mudjob
            </button>
            <button
              data-testid="fidelity"
              onClick={() => {
                const a = planMotion(plan!);
                setReport({ sim: compareMotion(a, simulationMotion(plan!, timing!)), job: compareMotion(a, jobMotion(job)) });
              }}
            >
              Verify Simulation / export fidelity
            </button>
            {report && (
              <div className="kv" data-testid="fidelity-report">
                <div>Simulation vs plan</div>
                <b className={report.sim.ok ? 'ok-text' : 'bad-text'}>{report.sim.ok ? '✓ identical' : `✗ ${report.sim.firstProblem}`} ({report.sim.planPoints} pts, max Δ {report.sim.maxDeviation.toExponential(1)})</b>
                <div>Export vs plan</div>
                <b className={report.job.ok ? 'ok-text' : 'bad-text'}>{report.job.ok ? '✓ identical' : `✗ ${report.job.firstProblem}`} ({report.job.jobPoints} pts, max Δ {report.job.maxDeviation.toExponential(1)})</b>
              </div>
            )}
          </>
        )}
      </Group>
      <Group title="Machine envelope preflight">
        <div data-testid="fit-detail" className={fit.fits ? 'ok-text' : 'bad-text'}>
          {fit.empty ? 'No walls yet.' : fit.fits ? `Fits the ${p.machine.envelopeX}×${p.machine.envelopeY} in envelope.` : `Outside the envelope: ${Object.entries(fit.over).filter(([, v]) => v > 1e-6).map(([k, v]) => `${k} ${v.toFixed(2)} in`).join(', ')}. Geometry is not clipped or moved.`}
        </div>
        <div className="hint">XY work coordinates are design coordinates relative to the print origin the operator establishes. The controller re-checks fit with its own machine profile.</div>
      </Group>
    </div>
  );
}
