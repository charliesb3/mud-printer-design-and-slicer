# Progress log (survives context compaction)

Read docs/ARCHITECTURE.md, docs/DECISIONS.md, docs/MUDJOB_CONTRACT.md first.

## How to run
- `npm run dev` (Vite on :5177) · `npm test` (Vitest) · `npx playwright test` (E2E, starts Vite)
- Controller contract check: `<pi-interface>/.venv/bin/python scripts/controller_check.py <pi-interface> job.mudjob`
- Debug renders: `npx vite-node scripts/debugSystems.ts artifacts/tmp [systems]` + `node scripts/montage.mjs out.png 4 *.svg`

## Status
- [x] Requirements/acceptance/references read; controller input contract studied.
- [x] Scaffold (Vite/React/TS, Vitest, Playwright)
- [x] Geometry (host curves w/ authored corners, offsets), per-layer architecture (sections,
      transforms, openings plumb/follow + shapes, cuts, trims, junction realization, chains)
- [x] Wall Systems (lanes + persistent cell lattice), motifs (caps/corners/seams), splices
- [x] Final support, routing (trail decomposition, no retrace), pipeline, PrintPlan, lifts, timing
- [x] .mudjob export validated by the controller's own parser
- [x] UI: Designer (tools, snapping, handles, variants, inspector), Assembly, Systems, Simulation, Export
- [x] A1 E2E passes in browser
- [x] Engine-level acceptance suite A2–A22 (tests/unit/acceptance.test.ts) + persistence (A8/A9)
- [x] Visual scenario renders (scripts/debugScenarios.ts): A8 stacks, diamond openings, junctions, THIN excursions, end vocabulary
- [ ] UI E2E for A3, A4, A16, A17, A20, A21, A22 + UI visual checks
- [ ] Final audit

## Known issues / TODO
- 3D envelope view recomputes preliminary analysis on layer change (perf).
- Appearing/disappearing junction motifs (e.g. Variant removing a T-branch) are reported by final support, not solved (deferred class).

## Test state
- Vitest: geom, arch, persistence (A8/A9), acceptance (75 tests) — all passing.
- Playwright: a01_workflow passing.
