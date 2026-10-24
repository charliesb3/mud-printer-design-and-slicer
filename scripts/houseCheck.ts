import fs from 'node:fs';
import { house } from './houseProject';
import { generate } from '../src/engine/pipeline';
import { buildPlan, timePlan } from '../src/plan/plan';
import { exportMudJob, serializeMudJob } from '../src/plan/mudjob';
import { compareMotion, jobMotion, planMotion, simulationMotion } from '../src/plan/fidelity';
import { timingHash } from '../src/engine/hash';
import { serializeProject } from '../src/model/schema';
const p = house(process.argv[2] === 'transitions');
fs.writeFileSync('artifacts/tmp/house.muddesign', serializeProject(p));
const t0 = Date.now();
const g = generate(p);
const t1 = Date.now();
const plan = buildPlan(p, g);
const timing = timePlan(plan, p.machine.printSpeed, p.machine.travelSpeed, timingHash(p));
const t2 = Date.now();
const job = exportMudJob(p, plan, timing, g.findings, g.notes.filter((n) => n.startsWith('Layer')));
const text = serializeMudJob(job);
fs.writeFileSync(`artifacts/tmp/house${process.argv[2] === 'transitions' ? '-transitions' : ''}.mudjob`, text);
const t3 = Date.now();
const a = planMotion(plan);
const sim = compareMotion(a, simulationMotion(plan, timing));
const exp = compareMotion(a, jobMotion(job));
console.log(JSON.stringify({
  layers: g.layers.length, genMs: t1 - t0, planMs: t2 - t1, exportMs: t3 - t2,
  findings: g.findings.length, notes: g.notes, lifts: plan.lifts.length, moves: plan.moves.length,
  print: Math.round(plan.totals.print), travel: Math.round(plan.totals.travel), hours: (timing.total / 3600).toFixed(2),
  gcodeLines: job.lifts.reduce((n, l) => n + l.gcode.length, 0), bytes: text.length, executable: job.executable,
  simFidelity: sim.ok, exportFidelity: exp.ok, maxDev: exp.maxDeviation, points: a.length,
}, null, 1));
if (g.findings.length) console.log(g.findings.slice(0, 10).map((f) => `L${f.layer} ${f.x.toFixed(1)},${f.y.toFixed(1)} ${f.overhang.toFixed(2)} ${f.wallIds.map((id) => p.walls.find((w) => w.id === id)?.name)}`).join('\n'));
