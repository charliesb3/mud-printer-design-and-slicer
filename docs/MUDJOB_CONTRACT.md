# `.mudjob` external contract (Designer/Slicer → printer controller)

## How it was established

Only the independent controller's ingestion code was inspected
(`mudprintersoftware/pi-interface/app/jobs/current_job.py`, `layout.py`,
`preflight.py`, `motion.py`, `app/grbl/parser.py`), to learn what it actually
requires. The previous Designer and its exporter were **not** inspected.
`scripts/controller_check.py` runs the controller's own parser
(`load_job_from_file`) and preflight on our exports; the automated suite and
acceptance runs use it as the contract oracle.

## Controller requirements found

| Requirement | Source behaviour |
|---|---|
| JSON object, `format: "mudprinter-job"`, `version: 1` | rejected otherwise |
| `executable` boolean; `unresolved: [{id, summary}]`; executable ⇔ no unresolved | rejected otherwise |
| `lifts`: non-empty, ordered, `index` = position | rejected otherwise |
| executable lift: `gcode: string[]` with sendable lines | rejected otherwise |
| each lift sets units (G20/G21) **and** distance mode (G90/G91) before XY motion | operator may jog/re-zero between lifts |
| no `Z` words (Z is not a GRBL axis), no G10/G92 (controller owns work coordinates), no M0/M1/M2/M30, no `$`, no `%` | rejected otherwise |
| `reposition_before` object required on every lift after the first, forbidden on the first | frame reposition is explicit |
| non-executable jobs carry no `gcode` | rejected otherwise |
| optional `travel_lines` (indices into `gcode`) | print vs travel classification |
| optional `layer_marks` `{line, layer, z, z_in_lift}`; with `reentry_marks: true` each mark must start units + distance mode then a travel line with an explicit `F` | enables operator lift-boundary adjustment |
| optional display metadata: `name`, `units`, `xy_bounds`, `lift_plan {target_lift_height, max_z_travel, layer_height}`, per-lift `layers {first,last,count}`, `z_bottom`, `z_top`, `print_length`, `travel_length`, `description`, `machine.feeds_in_min {print, travel}` | display / preflight only |

## The contract we emit (smallest clean one)

```jsonc
{
  "format": "mudprinter-job", "version": 1,
  "name": "…", "units": "in",
  "executable": true, "unresolved": [],
  "reentry_marks": true,
  "xy_bounds": {"min_x":…, "min_y":…, "max_x":…, "max_y":…},
  "lift_plan": {"target_lift_height": 18, "max_z_travel": 18, "layer_height": 0.5},
  "machine": {"feeds_in_min": {"print": 600, "travel": 1200}},
  "lifts": [{
    "index": 0, "description": "Layers 1–36",
    "layers": {"first": 0, "last": 35, "count": 36},
    "z_bottom": 0, "z_top": 18, "print_length": …, "travel_length": …,
    // "reposition_before": {"rise": 18, "z_bottom": 18, "instruction": "…"}  (lifts ≥ 1)
    "gcode": ["(Lift 1 …)", "G20", "G90", "G1 X… Y… F1200.0000", "G1 X… Y… F600.0000", "G1 X… Y…", …],
    "layer_marks": [{"line": 1, "layer": 0, "z": 0.5, "z_in_lift": 0.5}, …],
    "travel_lines": [3, …]
  }]
}
```

- Inches; XY work coordinates = design coordinates relative to the
  operator-established print origin (design (0,0)).
- Motion is XY `G1` only, 4 decimals. Print and travel are both `G1`, with
  different feeds; travel is identified by `travel_lines` (the authoritative
  classification). No arcs: curves are already polylines in the PrintPlan, so
  no corner is rounded, skipped or reordered on export.
- Every layer starts with `G20`/`G90` and a travel line with `F` to its first
  print point (a controller re-entry point), marked in `layer_marks`.
- Z/layer/lift information is metadata only; no Z motion and no pump commands.
- `xy_bounds` are the bounds of the commanded motion targets (exactly what the
  G-code visits), so the controller's outline and its own reading agree.
- Unprintable plans (final support findings, unsolved junction splices,
  architectural validity problems such as a wall curved tighter than its
  half-width or a junction shallower than 25°) export as `executable: false`
  with `unresolved` entries and no G-code. The controller displays these but
  never runs them.
- Everything is serialized from the single authoritative `PrintPlan`, which is
  also what Simulation plays.
