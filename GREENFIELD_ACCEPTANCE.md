# Mud Printer Designer/Slicer --- Greenfield Acceptance Scenarios

These scenarios are the product-level definition of done. Add
lower-level automated tests as needed. Geometry-heavy scenarios require
visual inspection.

## A1 --- Straight-wall full workflow

Create one 60 in THICK wall at 10 in width; assemble a 24 in tall
building; choose Hollow; generate; plan; simulate; export; save/open.
The workflow stays simple, geometry is correct, Simulation matches the
authoritative print representation, and the reopened project regenerates
the same intent.

## A2 --- Connected room and corners

Create a rectangular connected room, compare mitered/rounded
architectural corners, and generate one Wall System across it. The room
behaves as a connected network; equivalent corners are coherent; no
arbitrary knots, boxes, or bow ties appear.

## A3 --- Junction vs crossing

Create a host wall plus an ending branch and a separate geometric
crossing not intended to connect. Move the T apart and back together.
Junction existence follows actual architecture; crossing does not imply
connectivity; no artificial connector preserves a lost junction.

## A4 --- Base/Variant identity

Create Base, then a Variant that adds an opening, removes an inherited
wall, and adds a new wall. Change an inherited wall's thickness while
the Variant is active. The inherited wall remains one wall across
states; state-specific changes stay state-specific; persistent
properties do not fork.

## A5 --- Curves and curved openings

Create a circle and S-curve, add openings, and generate. Curves remain
smooth; the circle has no corners; opening width/position follow the
host; jambs follow local cross-sections; no chord replaces the curve.

## A6 --- Self-supporting opening

Create a Diamond/Lens/Arch opening through a tall wall. Inspect
consecutive layers and vary Maximum Overhang until the opening changes
between valid/invalid. Invalid geometry is reported rather than silently
weakened. Repeat on a curved wall.

## A7 --- Top cuts

Apply Linear, Stepped, and Curved top cuts to selected walls;
move/rotate them; combine two cuts. Unselected architecture stays
unchanged, profile shape is visually correct, and generated construction
adapts locally at the moving cut.

## A8 --- Critical cross-Z persistence

Create a long wall with repeating construction and gradually shorten it
from one end, then both ends, then expand it.

The pattern must not globally re-phase/rescale. Shrinking consumes
repeats locally; survivors remain registered. Both ends consume
independently. Expansion preserves existing construction and grows only
into exposed territory. Maximum Overhang remains hard. Transition motifs
themselves evolve coherently.

## A9 --- Rigid motion vs changing territory

Translate/rotate a host with repeating construction through Z, then
compare with a wall whose relative length changes. Rigid motion carries
construction subject to support. Relative length change does not
stretch/compress surviving pattern merely to fit.

## A10 --- Required Wall System vocabulary

Generate representative Hollow, Skin + Web, Parallel, Interleaved Waves,
Linked Waves, Chained Loop, and THIN constructions.

Each is visibly distinct and matches its intended character.
Interleaved/Linked are smooth waves, Chained Loop is one continuous
chain-like construction, relevant path-count controls work, and no
system receives automatic conventional skins unless its own definition
calls for them.

## A11 --- Corners, ends, and woven motifs

Exercise a genuine corner, smooth turn, free end, and junction in
woven/interleaved construction. Corners have deliberate motifs; smooth
curves remain smooth; ends are clean; equivalent branches are coherent;
available flat/rounded/looped termination vocabulary reads correctly. No
route-closing repair knots/boxes/bow ties.

## A12 --- THIN excursion

Run an open THIN wall into Hollow/Skin+Web and a generated system such
as Interleaved/Chained Loop. Arrange an incidental crossing. THIN
remains an out-and-back excursion; the intended host returns to itself;
incidental crossings do not switch connectivity; unrelated host
construction remains unchanged.

## A13 --- Same-system and mixed-system junctions

Join two differently shaped walls assigned the same system, then create
a junction between different systems. Same-system walls can behave as
one construction domain. Mixed systems retain character away from the
local transition. If a difficult transformed junction cannot be solved
physically, it is reported rather than globally reorganized.

## A14 --- Support hierarchy

Create supported, overhanging, and header-like cases. Assembly provides
useful preliminary support; generated construction provides
authoritative bead-level support. Preliminary success never suppresses
final findings. Header need may change with actual construction.

## A15 --- Routing quality

Test a trivial continuous wall, disconnected components, web/wave
construction, junctions, intentional crossings, and non-connected
crossings. Trivial geometry stays trivial; disconnected pieces travel
rather than falsely connect; connected construction favors continuity;
exact retrace is not casual repair; crossings do not cause unintended
switching.

## A16 --- Generation lifecycle

Generate a multi-wall project, change construction, regenerate, then
change only timing/speed information. Stale/current/in-progress state is
clear. Successful results are inspectable. Upstream edits invalidate
appropriate downstream work. Timing-only edits do not unnecessarily
regenerate construction.

## A17 --- Simulation

Use a nontrivial multi-wall, multi-system, multi-lift building. Plan and
inspect/play/scrub it. Print/travel are distinct; current
hierarchy/context and timing/distance/progress are understandable.
Speed-only edits re-time without changing geometry/order. Upstream
geometry makes the plan stale.

## A18 --- Lifts

Create a building taller than nominal machine Z travel. Planning
produces ordered whole-layer lifts with explicit manual frame-reposition
events and never returns to a lower completed lift.

## A19 --- Simulation/export fidelity

For a realistic complex project, independently compare authoritative
ordered motion, stationary Simulation, and exported machine motion. They
agree within explicit numeric formatting tolerance: no
skipped/rounded/reordered corners, print/travel classification agrees,
and lift/layer boundaries agree. Display LOD is display-only.

## A20 --- Save/Open

Build a substantial project containing Base/Variant, straight/curved
walls, THICK/THIN, junctions, openings, mixed Wall Systems, Assembly
sections/transforms, profiles, and material settings. Save, New Project,
Open. Authoring intent and identities return; derived state may require
regeneration but is never falsely current; the reopened project can
simulate/export.

## A21 --- Snap reliability

Draw/snaps, trim part of a wall, delete another, then undo/redo. Removed
geometry immediately stops attracting snaps; valid geometry still snaps;
undo/redo restores/removes both geometry and interaction behavior
coherently.

## A22 --- Machine envelope

Place a building inside the 120 × 120 in envelope, then move part
outside. Fit/preflight status changes clearly. Geometry is never
silently clipped/moved.

## Completion gate

All scenarios must either pass or be explicitly identified as an
intentionally deferred case already permitted by
`GREENFIELD_REQUIREMENTS.md`. A deferred limitation may not be disguised
as successful geometry.

The implementation must also report: - automated tests run and
results; - scenarios visually verified; - unsupported/deferred cases; -
how to launch the application; - the clean external `.mudjob` contract
chosen after checking the controller's actual needs.
