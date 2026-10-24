# Mud Printer Designer / Slicer

Browser application for designing building-scale mud-printed walls and planning
their print: **Designer → Assembly → Wall Systems → Print Simulation → Export**.

Product definition: `GREENFIELD_REQUIREMENTS.md`, `GREENFIELD_ACCEPTANCE.md`,
`references/`. Engineering records: `docs/ARCHITECTURE.md`,
`docs/DECISIONS.md`, `docs/MUDJOB_CONTRACT.md`, `docs/PROGRESS.md`.

## Install and run

Requires Node 20+ (tested with Node 24) and npm.

```sh
npm install
npm run dev            # http://localhost:5177
```

Production build: `npm run build` (output in `dist/`, served by `npm run preview`).

## Tests

```sh
npm test                         # Vitest: geometry, architecture, persistence through Z,
                                 # acceptance scenarios A2–A22, realistic house
npx playwright install chromium  # once
npx playwright test              # browser E2E (starts the dev server)
```

The house test also runs the independent controller's own job parser when
`../mudprintersoftware/pi-interface/.venv` exists:

```sh
<pi-interface>/.venv/bin/python scripts/controller_check.py <pi-interface> job.mudjob
```

## Using it

1. **Designer** — draw walls (Line chains, Path/Curve with drag handles,
   Rectangle, Circle, Ellipse), add Openings and Trims, edit numerically in the
   Inspector, inspect junctions (circle markers) and crossings (× markers;
   crossings connect only if you mark them), manage Base/Variants. Snapping
   (grid, endpoints, paths, junctions, 0°/45°) is optional.
2. **Assembly** — layer height, sections (state + transform per section),
   scaling mode, opening profiles (Diamond/Lens/Arch/headers) with validation,
   top cuts (Linear/Stepped/Curved; drag their markers in the top view), fast
   preliminary support, 3D and unrolled elevation.
3. **Wall Systems** — choose Hollow, Skin + Web, Parallel Walls, Interleaved
   Waves, Linked Waves, Chained Loop or THIN per wall; set parameters; *Try
   again* for alternate valid solutions; **Generate** (runs in a worker, with
   current / stale / in-progress status). Final bead-level support findings are
   listed and focus the view.
4. **Print Simulation** — the authoritative print plan: lifts, layers, print
   and travel, timing; play, scrub, speed; speed-only edits re-time without
   regenerating.
5. **Export** — `.mudjob` for the printer controller (see
   `docs/MUDJOB_CONTRACT.md`), plus an in-app fidelity check that re-reads the
   exported motion and compares it with the plan and the Simulation.

Save/Open use the editable `.muddesign` format (authoring intent only;
construction and plans are regenerated).
