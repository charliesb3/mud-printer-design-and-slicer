# Architecture — Mud Printer Designer/Slicer (greenfield)

Product definition: `GREENFIELD_REQUIREMENTS.md`, `GREENFIELD_ACCEPTANCE.md`,
`references/` (Celtic-plait visual vocabulary: 2-strand interleave, flat /
rounded / looped-ear ends, cross junction).

## Stack

- TypeScript, React 18 (panels), Canvas2D (plan editor), three.js (3D),
  zustand + immer (store, undo/redo snapshots), polygon-clipping (envelope
  booleans for display / preliminary support).
- Engine is pure TS with no DOM dependency → runs in a Web Worker for
  generation and in Vitest/Node for tests.
- Vitest (unit + acceptance automation), Playwright (browser E2E +
  screenshots). Controller-contract check runs the independent controller's
  own Python parser against exported `.mudjob` files.

## Module layout

```
src/
  model/        project types, defaults, ids, schema (de)serialization
  geom/         vectors, Bézier/arc sampling, host curves (arc-length
                param + authored corner flags), offsets, projection, polygons
  arch/         architecture per layer: states, junction topology, openings,
                profiles (opening shapes, top cuts), territories, envelope,
                preliminary support
  construct/    Wall Systems: lanes, strands, cells (persistent lattice),
                zones/motifs, splices; final bead-level support
  route/        routing graph, trail decomposition, ordering
  plan/         authoritative PrintPlan (lifts, layers, runs, timing),
                .mudjob export, controller contract
  engine/       pipeline orchestration, hashing/staleness, worker entry
  ui/           React app, canvases, panels, tools
```

## Core representations

### Walls
Persistent `Wall {id, shape, kind THICK|THIN, thickness, alignment, cornerStyle,
endStyle, systemId, origin}`. `shape` keeps primitive identity: `path`
(nodes with optional cubic handles + per-node smooth flag), `rect`, `circle`,
`ellipse`. A shape is evaluated into a **HostCurve**: dense arc-length
parameterized polyline with exact tangents and an explicit list of authored
corners (tangent discontinuities at non-smooth nodes, rect corners). A circle
has zero corners at any radius; sampling density never creates corners.

### States (Base / Variants)
Walls have an `origin` state. Base walls exist in every state unless a
Variant lists them in `removed`. Variant-origin walls exist only in that
Variant. Openings/trims carry a `stateId` scope (`null` = every state the
host exists in). Wall properties are never copied per state → no forking.

### Junctions (topology ≠ crossing)
Derived from architecture: an **end** of a wall lying on another wall's
reference path (T) or on other ends (L / Y / multi-way) is a junction.
Interior–interior crossings are *not* junctions; a user may explicitly mark a
specific crossing as connected (persisted relationship). Junction identity is a
canonical key of its members (`wallId:start|end|through`) so treatment
settings survive moving the T apart and back. Per layer, a junction is
realized only if every member's territory actually reaches it; otherwise the
ends become free ends — no connectors are invented.

### Assembly
Global layer height; ordered sections `{name, height, stateId, end transform}`
(start transform = previous section's end; first starts at identity). One
global transform center (multiple centers deferred). Transform = translate ∘
rotate ∘ scale about the center. Scale modes: **Scale Construction**
(default; construction carried by the full transform) and **Preserve
Physical Dimensions** (thickness/pitch physical; construction carried by the
rigid part then projected onto the scaled host).

Openings: `{hostId, s (ref arc length center), width, sill, height, shape
rect|diamond|lens|arch, header, transform plumb|follow, stateId}`.
Plumb (default): jamb world points fixed (projected onto host per layer).
Top cuts: Linear / Stepped / Curved, defined in design (reference) plan
coordinates on target walls; effective top = min over cuts.

### Construction (Wall Systems) — persistence through Z
Per layer, per wall: **territory** = intervals along the host (arc length),
minus openings / trims / cuts, with boundary types (free end, jamb, cut end,
junction end). Same-system degree-2 joins form **chains** (one construction
domain across source walls).

Two generator families:
1. **Lane systems** (Hollow, Parallel, THIN, skins of Skin+Web): offset lanes of
   the host with miter/round joins; caps at boundaries. Deterministic from
   architecture → locality is inherent.
2. **Cell systems** (Skin+Web web, Interleaved Waves, Linked Waves, Chained
   Loop): a persistent lattice of **cells** `{id, wallId, u, phase j}`. The
   pattern phase φ(s) is interpolated from cell anchors (φ(s_j)=π·j) so strand
   geometry is fully determined by surviving cells.

Layer N+1 begins from layer N's cells:
- carry: Scale Construction → reference coordinate `u` unchanged; Preserve
  Physical → rigid carry + local projection onto the new host, then bounded
  spacing relaxation (slip ≤ ½·Maximum Overhang per layer, deadband) toward
  nominal pitch registered at the stable point opposite the seam, so length
  change is absorbed at seams/ends rather than by stretching survivors;
- death: a cell whose footprint is reached by a boundary zone dies (local);
- birth: only in exposed territory adjacent to a boundary, continuing the
  neighbour's phase (j±1) at nominal pitch.
- never re-fit counts, re-phase, or regenerate from nominal parameters after
  the first layer of a span. First layer: symmetric fit (closed smooth loops
  use an even integer count for strand closure).

**Zones/motifs**: every span boundary (free end, jamb, corner, seam, junction
end) owns a zone between the boundary and the nearest cell. Its motif connects
strand terminals (cap: flat / rounded / looped-ear; corner/seam: in→out
connectors; junction: splice into host face). Zone length varies with the
residual, so motifs evolve through Z.

**Junction construction**: T → branch terminates at the host face; its two
face terminals splice into the host's face path (host face sub-path between
them removed) → one continuous outline / excursion (THIN out-and-back stays an
excursion). L/Y between different systems or thicknesses → arms clipped at
bisectors, adjacent face terminals connected pairwise (local lane transition),
inner terminals capped. Intentional crossings add graph nodes at bead
intersections; incidental crossings add none.

### Support
- Preliminary (Assembly): envelope N+1 vs envelope N (+ opening jamb steps,
  header needs), fast.
- Final (authoritative): every bead sample's two edge points vs layer-N bead
  centerlines (grid index): overhang = max(0, dist − b/2) must be ≤ Maximum
  Overhang, except header-supported regions. Findings keep layer/XY/wall.

### Routing
Graph from construction polylines; nodes only at explicit connections.
Per node pair edge-ends by straightest continuation; walk trails; merge trails
at shared nodes (re-pairing) until each component has max(1, odd/2) trails.
No retrace. Components ordered nearest-neighbour; seams kept near the previous
layer's start. Disconnected → travel.

### PrintPlan (authoritative)
Ordered lifts → layers → runs (`print`/`travel`, polyline points, wall/system
ids). Timing derived from speeds (re-time only on speed change). Simulation
reads exactly this object; `.mudjob` is serialized from it; a fidelity test
re-parses the export and compares point-by-point.

### Lifts
Whole layers grouped greedily so each lift's height ≤ machine Z travel (18 in
default); explicit `reposition` events between lifts; strictly ascending.

### Staleness
Stage hashes: architecture (walls/states/openings/assembly/profiles/material),
construction (+ systems), plan (+ routing prefs), timing (+ speeds).
Generation runs in a worker with explicit current/stale/in-progress state.
