import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import { execFileSync } from 'node:child_process';
import { house } from '../../scripts/houseProject';
import { generate } from '../../src/engine/pipeline';
import { buildPlan, timePlan } from '../../src/plan/plan';
import { exportMudJob, serializeMudJob } from '../../src/plan/mudjob';
import { compareMotion, jobMotion, planMotion, simulationMotion } from '../../src/plan/fidelity';
import { serializeProject, parseProject } from '../../src/model/schema';
import { constructionHash } from '../../src/engine/hash';

const CTRL = '/Users/charliebritton/projects/mudprintersoftware/pi-interface';

describe('realistic house (A17/A18/A19/A20)', () => {
  const p = house();
  const g = generate(p);
  const plan = buildPlan(p, g);
  const timing = timePlan(plan, p.machine.printSpeed, p.machine.travelSpeed, 't');
  const job = exportMudJob(p, plan, timing, g.findings);

  it('generates a printable building (no support findings)', () => {
    expect(g.findings).toEqual([]);
    expect(plan.lifts.length).toBe(3);
    expect(job.executable).toBe(true);
  });
  it('Simulation and export reproduce the authoritative plan exactly', () => {
    const a = planMotion(plan);
    const sim = compareMotion(a, simulationMotion(plan, timing));
    const exp = compareMotion(a, jobMotion(job));
    expect(sim.ok, sim.firstProblem ?? '').toBe(true);
    expect(exp.ok, exp.firstProblem ?? '').toBe(true);
    expect(exp.maxDeviation).toBeLessThanOrEqual(0.5e-4 + 1e-9);
  });
  it('the independent controller accepts the job (its own parser and preflight)', () => {
    if (!fs.existsSync(`${CTRL}/.venv/bin/python`)) return;
    fs.mkdirSync('artifacts/tmp', { recursive: true });
    fs.writeFileSync('artifacts/tmp/house-test.mudjob', serializeMudJob(job));
    const out = JSON.parse(execFileSync(`${CTRL}/.venv/bin/python`, ['scripts/controller_check.py', CTRL, 'artifacts/tmp/house-test.mudjob']).toString().trim());
    expect(out.accepted).toBe(true);
    expect(out.executable).toBe(true);
    expect(out.lifts).toBe(3);
    expect(out.classified).toBe(true);
    expect(out.adjustable).toBe(true);
    expect(Math.abs(out.print_in - plan.totals.print)).toBeLessThan(1);
    expect(Math.abs(out.total_s - timing.total)).toBeLessThan(2);
    // declared bounds agree with the controller's own reading of the G-code
    expect(out.notes ?? []).toEqual([]);
  });
  it('save/open round-trips authoring intent and regenerates identically', () => {
    const q = parseProject(serializeProject(p));
    expect(q).toEqual(p);
    expect(constructionHash(q)).toBe(g.hash);
  });
});
