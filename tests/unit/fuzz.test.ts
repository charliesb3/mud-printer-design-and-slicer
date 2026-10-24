import { describe, it, expect } from 'vitest';
import { randomProject } from '../../scripts/fuzzProject';
import { generate } from '../../src/engine/pipeline';
import { buildPlan, timePlan } from '../../src/plan/plan';
import { exportMudJob } from '../../src/plan/mudjob';
import { compareMotion, jobMotion, planMotion } from '../../src/plan/fidelity';
import { worstEscape, lengths } from './quality';

describe('randomized difficult combinations (robustness)', () => {
  const N = Number(process.env.FUZZ_N ?? 40);
  for (let seed = 1; seed <= N; seed++) {
    it(`seed ${seed}`, () => {
      const p = randomProject(seed * 7919);
      const g = generate(p);
      for (const L of g.layers) for (const b of L.beads) for (const q of b.pts) expect(Number.isFinite(q.x) && Number.isFinite(q.y)).toBe(true);
      // construction stays inside its architecture (allow tiny numerical slack)
      expect(worstEscape(p, g.layers.filter((_, i) => i % 4 === 0)).d).toBeLessThan(0.3);
      // routing covers exactly the construction (no retrace, no omission beyond simplification)
      for (const L of g.layers.filter((_, i) => i % 5 === 0)) {
        const ln = lengths(L);
        if (ln.beads > 0) expect(Math.abs(ln.beads - ln.printed) / ln.beads).toBeLessThan(2e-3);
      }
      const plan = buildPlan(p, g);
      const t = timePlan(plan, 600, 1200, 'x');
      const job = exportMudJob(p, plan, t, []);
      const cmp = compareMotion(planMotion(plan), jobMotion(job));
      expect(cmp.ok, cmp.firstProblem ?? '').toBe(true);
    });
  }
});
