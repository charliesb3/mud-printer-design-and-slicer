# Progress log (survives context compaction)

Read docs/ARCHITECTURE.md, docs/DECISIONS.md, docs/MUDJOB_CONTRACT.md first.

## How to run
- `npm install` then `npm run dev` (Vite on :5177) · `npm test` (Vitest) · `npx playwright test` (E2E, starts Vite)
- Controller contract check: `<pi-interface>/.venv/bin/python scripts/controller_check.py <pi-interface> job.mudjob`
- Debug renders: `npx vite-node scripts/debugSystems.ts artifacts/tmp [systems]`, `npx vite-node scripts/debugScenarios.ts artifacts/tmp [names]`,
  then `node scripts/montage.mjs out.png 4 *.svg` or `node scripts/svg2png.mjs *.svg`
- Realistic house: `npx vite-node scripts/houseCheck.ts [transitions]` (perf, findings, fidelity; writes artifacts/tmp/house.mudjob)

## Status
- [x] Engine: geometry, architecture per layer, Wall Systems with persistent lattice + natural lattice,
      evolving motifs (square jamb bars, progressive closure, moving ends, webs, coils), splices, routing,
      support (final + fast preliminary), PrintPlan, lifts, timing, .mudjob (controller-validated), Save/Open
- [x] UI: Designer (tools, snapping, handles, variants, inspector incl. end shape), Assembly (sections,
      transforms, profiles, cuts, preliminary support, 3D + elevation), Wall Systems (params, variations,
      generation lifecycle, routing constraints, findings with focus), Simulation, Export (+fidelity check)
- [x] Acceptance: engine suite (tests/unit/acceptance.test.ts, persistence.test.ts, house.test.ts),
      browser E2E (tests/e2e/*.spec.ts) incl. responsiveness on the realistic house
- [x] Final audit against both documents (gaps fixed: trim interaction geometry, opening/cut dragging,
      architectural validity reporting, outline fallback, shallow junctions, Linked symmetry, bounds); README

## Known limitations (deferred class, reported not solved)
- Junctions that disappear/appear mid-height (Variant removing a junctioned wall, a cut consuming a
  corner/T end): the construction change is reported by final support (job becomes non-executable).
- Equivalent-corner coherence is kept over continuity: a 2-strand Interleaved room prints as 2 loops.

## Test state
- Vitest: 135 tests passing (geom, arch, persistence, acceptance, house, 40-seed randomized robustness;
  `FUZZ_N=200 npm test` also passes).
- Playwright: 11 tests passing (a01 workflow, designer ×3, ui_scenarios ×6, perf).
