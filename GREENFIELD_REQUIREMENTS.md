# Mud Printer Designer/Slicer --- Greenfield Requirements

## Purpose

Build a browser-based design and print-planning application for a
building-scale mud printer. It must let the user design architectural
walls, describe their change through physical height, choose complete
mud-construction strategies, verify printability, inspect the ordered
print, and export a job for the independent printer controller.

Conceptual workflow: **Designer → Assembly → Wall Systems → Print
Simulation → Export**. These are product stages, not mandated code
modules. Primary units are inches. Default XY printer envelope is 120 ×
120 in with a 12 in major grid; the envelope is reference/preflight
context, never destructive clipping.

## Core priorities

Preserve architectural intent; satisfy physical support and printable
topology; preserve deposited-construction ancestry through height; keep
changes local; produce coherent/legible geometry; favor continuous
printing with little travel; keep authoring simple/responsive; make
results inspectable; report impossible situations rather than silently
redesigning them.

## Designer

Author walls from editable 2D paths. Support connected/free paths and
lines, rectangles, circles, ellipses, and smooth S-capable curves.
Preserve meaningful primitive identity where useful.

Support select/multi-select, move, handles/control points, numeric
editing, rotate, duplicate, delete, undo/redo, and
select-connected-network.

Snapping is optional: grid, endpoints, paths, junctions, orthogonal and
45°. Free placement remains possible. Deleted/trimmed/absent geometry
must never create ghost snaps.

Show reference geometry and optional architectural wall envelopes.
Generated Wall System paths are not Designer authoring geometry.

## Walls

A wall is a persistent architectural object with stable identity,
editable reference geometry, THICK or THIN state, thickness when THICK,
authoring alignment/reference, architectural corner/free-end behavior,
and selected Wall System.

THICK has explicit architectural finished width. THIN has no arbitrary
thickness; realized width follows material/construction. Open THIN
normally prints out-and-back; closed THIN may print single-bead. THIN is
explicit in the UI.

Centered is the default alignment for new thick walls. Alignment locates
territory relative to the authored path; it does not decide which
physical face another wall may connect to.

Persistent properties belong to the wall. A one-wall override must not
become a sticky default for unrelated walls. Support compatible batch
edits.

## Base and Variants

Support Base plus named Variants. Variants are registered layout states,
not copies of inherited walls. A Variant may remove inherited walls, add
new walls, and change state-specific openings/trims/conditions. An
inherited wall remains one wall across states; persistent properties do
not silently fork.

## Architectural topology

A junction is a relationship among walls, not merely an XY point. Let
users inspect meaningful junctions and control architectural treatment
such as miter/rounded behavior.

Through Assembly transformation, walls may stop meeting or begin
meeting; junctions may disappear/appear. Never stretch walls or invent
connectors merely to preserve an old intersection.

Geometric crossing and topological connection are distinct. Paths may
cross without connecting; constructions may intentionally interweave.
Routing must not infer connectivity solely from coordinate intersection.

Smooth curves are not sequences of corners; a circle has zero corners
regardless of radius.

## Openings and trims

An opening is an architectural absence through the **complete wall
construction**, not merely a skin. It belongs to a host wall. Support
position/width/edit/delete on straight and curved hosts. On curves,
measure along the host, use local jamb cross-sections, and preserve
smooth curvature rather than substituting a chord.

Trims/removals are non-destructive to authoring intent and leave no
invisible snap/interaction geometry.

## Material/process

Maintain one shared project material/process state. Required settings:
**Bead Width, Contact Overlap, Parallel/Return Overlap, Maximum
Overhang**. Show useful derived consequences such as THIN out-and-back
width. Maximum Overhang is a hard physical limit, not a target
displacement.

## Assembly

Building intent is expressed in physical Z. Use one global Layer Height;
changing it re-samples the same intent.

Support ordered physical-height sections selecting Base/Variant states,
with add/remove/reorder/rename/edit.

Support transformation through height including X/Y shift, scale, and
rotation where compatible.

Support: - **Scale Construction** --- architecture and construction
dimensions scale together. - **Preserve Physical Dimensions** ---
architecture scales while physical construction dimensions remain
physical.

Default: Scale Construction.

Multiple independent transform centers are desired future capability but
unresolved and not required initially. Do not fake them with hidden
distortion.

Default opening transform behavior: **Vertical / Plumb**. If Follow Wall
is offered, make it explicit/persistent.

Show total height, layer count, selected layer/Z, and useful
3D/top/elevation inspection.

## Assembly profiles

Profiles modify architecture through height, not routes directly.

Support self-supporting Diamond, Lens, and Arch/rounded openings.
Validate against Layer Height, host geometry, and Maximum Overhang with
understandable hints; use the same host-based semantics on
straight/curved walls.

Support Linear, Stepped, and Curved top cuts; selected target walls;
editable plan position/direction; multiple coexisting cuts.

Allow explicit headers. Preliminary Assembly analysis may suggest
headers, but final need can depend on generated construction.

## Wall Systems

A Wall System is the complete physical strategy by which wall territory
is deposited. Do **not** assume universal "outer skins + infill."

Required vocabulary: - **Hollow:** appropriate bounding construction
without designed internal web. - **Skin + Web:** skins connected by
designed webs; primary web control is Target Web Angle, with derived
pitch/spacing as useful. - **Parallel Walls:** multiple parallel lanes;
meaningful lane/path count. - **Interleaved Waves:** multiple smooth
interwoven wave paths forming the complete wall; adjustable path count
where meaningful; intentional interweaving; coherent
corners/ends/junctions. - **Linked Waves:** linked/interlocking wave
paths with meaningful path/pattern controls. - **Chained Loop:** one
continuous chain/figure-eight-like running construction, not unrelated
individual "8" symbols. - **THIN:** closed single-bead/open out-and-back
behavior remains its own construction.

Expose physically meaningful parameters. Keep parameters separate from
**variations**, which are alternate valid solutions to the same
parameters. Where useful, provide Try Again/Regenerate Variation without
changing parameters.

## Construction quality and transitions

Route closure alone is not correctness. Prefer, among physically valid
solutions: deposited-construction persistence; locality; recognizable
pattern ancestry; simple flowing geometry; coherent equivalent
situations; continuity; then nominal pattern targets.

Avoid arbitrary knots, bow ties, boxes, congestion, long arbitrary
returns, abrupt motif changes, unnecessary exact retrace, and
inconsistent strategies on equivalent branches.

Genuine corners receive deliberate treatment; smooth curvature continues
smoothly. Provide clean construction-specific ends. For
woven/interleaved systems, intended vocabulary includes flat, rounded,
and looped/two-ear endings where appropriate.

Same-system connected walls should be able to act as one construction
domain where source-shape boundaries have no physical meaning. Different
systems preserve character away from the junction and resolve locally.
Local parallel-lane transitions are allowed.

If no physically valid difficult-junction solution exists, report it
rather than globally reorganizing unrelated construction.

A THIN out-and-back meeting a full construction remains an excursion.
Its intended host may divert into the excursion, return, and continue;
incidental crossings do not change connectivity.

## Construction through Z --- foundational rule

A printed wall is **one physical construction growing upward**, not
independently optimized 2D patterns.

For layer N+1, begin from valid deposited construction on layer N. If
construction remains valid and no architectural transition has reached
it, it stays where it is. Do not globally re-phase, redistribute,
equalize spacing, fit a new integer repeat count, slide pattern, or
regenerate from nominal parameters.

Moving wall ends, corners, junctions, opening jambs, cuts, and other
topology boundaries consume construction locally when moving inward and
expose/grow new supported construction locally when moving outward.
Remote construction stays unchanged until reached.

N→N−1 happens by local death of the reached repeat; survivors do not
redistribute. Both ends consume independently. Expansion preserves
existing construction and creates new supported construction only in
exposed territory.

Physical ancestry outranks software segmentation. Internal
ids/runs/source changes do not make surviving deposited construction
"new." Transition motifs themselves evolve through Z.

Closed repeating construction must not globally rotate/re-index merely
because circumference changes; repeat birth/death is localized at a
stable transition/seam.

Rigid host translation/rotation carries its construction, subject to
Maximum Overhang. Do not leave construction behind in world coordinates
to manufacture support.

Target angle, wavelength, pitch, phase, symmetry, etc. guide new
construction/local choices. Once construction exists, valid ancestry
outranks exact nominal parameters. Deliberate parameter changes
establish new targets to transition toward physically.

## Hard physical validity

Every generated construction simultaneously satisfies: 1. **Support:**
new/changed material is supported below within Maximum Overhang, except
an explicitly valid header/bridge mechanism. 2. **Required topology:**
required walls, connections, voids, and construction paths remain
complete/printable.

Neither may be sacrificed. If no local solution satisfies both, report
failure/unprintability. Never silently weaken Maximum Overhang or alter
architecture to make a pattern pass.

## Support analysis

Provide fast preliminary architectural/envelope support during Assembly
and authoritative bead-level support after construction generation.
Final findings remain visible even if preliminary support passed and
should focus relevant layers/locations. Final header need may depend on
generated construction.

## Generation

Architectural editing should not require expensive final generation
after every gesture. Provide explicit generation with clear
stale/current/in-progress state. After generation, support layer
inspection in top/3D views and envelope-vs-construction comparison.
Upstream changes invalidate affected downstream results; stale results
are clearly marked.

## Routing

Routing traverses valid generated construction. Priorities: maximize
continuous printing; minimize travel moves/distance; minimize exact
retrace; prefer smooth legible traversal.

Construction generators should favor topology that naturally supports
continuity. Do not repair bad construction with ugly geometry merely to
close a route. Simple continuous geometry remains simple. Disconnected
geometry uses travel rather than false printable connections. Geometric
crossing does not imply route switching.

Start/direction/component-order controls, if exposed, are routing
constraints, not destructive geometry edits.

## Print Simulation

Create one authoritative ordered representation of the intended print.
Its internal name/data structure is an implementation choice. It
supports inspection of layers, print runs, travels, lifts/frame
reposition events, source wall/Wall System identity, distances, and
timing.

Simulation visualizes this exact representation. Provide play/pause,
restart, timeline scrub, playback speed, current layer/lift/run context,
top/3D views, print-vs-travel distinction, total/remaining/per-lift
time, print/travel lengths, and progress.

Display-only simplification may help huge plans but cannot alter
authoritative motion or destroy important geometry in inspection views.
Speed-only changes should update timing without changing geometry/order.
Upstream changes make the plan stale.

## Lifts

The current machine has limited vertical travel, nominally around **18
in**. Buildings print in vertical lifts separated by manual frame
repositioning.

Group whole layers into ordered lifts; finish a lift before the next;
never return to a lower completed lift; represent frame reposition
explicitly; expose layer/Z range per lift. Exact scheduling algorithm is
an implementation choice.

## Save/Open

Provide a versioned editable `.muddesign` storing authoring intent:
walls/identities, states, relationships, openings/trims, material, Wall
Systems, Assembly, profiles/headers, and editable decisions. Generated
construction/support/routing/print planning may be regenerated.

The new `.muddesign` schema is greenfield. **Old Designer `.muddesign`
compatibility is not required initially.**

## Export/controller boundary

Designer/Slicer and printer controller are independent applications.
Export one whole-building `.mudjob`.

Do not inherit old Designer exporter architecture/schema merely because
it existed. Only actual machine/controller needs constrain export.

Current external/physical requirements: - lengths communicated in
inches; - print-job motion is XY through GRBL; - Z/layer/lift
information remains available to operator/controller, but current jobs
do not command coordinated Z motion; - pump/extrusion commands are not
part of the current job; - lift order/frame-reposition boundaries are
communicated; - print motion and non-print travel are distinguishable; -
XY work coordinates correspond to design coordinates relative to
operator-established print origin; - exported job is self-contained
enough for the independent controller to execute without the Designer.

The exact new `.mudjob` schema is **not specified**. Before finalizing
it, determine the current controller's true external input needs and
define the smallest clean contract satisfying them. Compatibility with
incidental fields of the old Designer export is not a product goal.

## UI principles

Use progressive disclosure. Simple wall design stays simple. Give visual
priority to design/3D canvases. Clearly distinguish source geometry,
architectural envelope, generated construction, print/travel, selection,
openings, junctions, printer envelope, and support findings.

Interactive authoring remains responsive; expensive downstream work
should not unnecessarily block ordinary edits.

## Deliberately not specified

The greenfield implementer chooses clean solutions for
language/framework (beyond browser-based product), class/module
structure, internal geometry/graph representation, routing algorithm,
persistence JSON, authoritative print-plan structure/name, `.mudjob`
schema beyond controller needs, caching, concurrency, API structure,
ids/lineage implementation, construction-ancestry representation,
local-transition solver, exact styling, and test framework.

**Do not reconstruct these choices from the previous Designer/Slicer.**

## Deferred / not initially required

Fully correct multiple-transform-center construction; sophisticated
look-ahead/back-propagation; perfect motifs for every complex
appearing/disappearing junction; coordinated automatic Z; pump control;
old `.muddesign` compatibility; richer morphing/easing; advanced
multi-layer seam optimization.

Avoid gratuitously blocking these, but do not build speculative
frameworks solely for them.

## Completion

Completion requires automated core tests, end-to-end browser testing,
visual inspection of geometry-heavy behavior, verification that
Simulation and export derive from the same authoritative print
representation, and clear reporting of unsupported cases. Code existing
or tests passing alone is not completion.
