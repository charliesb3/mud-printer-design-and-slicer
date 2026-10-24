# Product decisions resolved autonomously

Each entry: decision — rationale (source priority: requirements → acceptance → references → simplest coherent).

1. **Wall System shapes.** Interleaved Waves = K (2–4, default 2) smooth
   strands spanning the wall, phase 2π·i/K, crossing (Celtic plait, refs).
   Linked Waves = K rows of opposite-phase waves that *touch* (contact overlap)
   rather than cross, forming linked eyes. Chained Loop = one continuous coil
   of overlapping loops (prolate trochoid) — a running chain, never separate
   “8” glyphs; open walls return with the mirrored coil so the whole wall is
   one closed chain. — Requirements demand all three be visibly distinct.
2. **Junctions are derived from ends.** End-on-path / end-on-end contact is a
   junction; interior crossings never connect unless explicitly marked. —
   “junction is a relationship”; “crossing ≠ connection”.
3. **Junction identity** = canonical member key; settings persist across
   separation/rejoin. — A3 move-apart/back-together.
4. **Openings default Plumb**: jamb world positions fixed at the opening’s own
   sill and projected onto the transformed host per layer. Follow Wall is a
   persistent per-opening option.
5. **Top cuts live in design coordinates** (rotate/scale with the building) and
   only remove territory (so they never create unsupported material).
6. **Persistence model** for Preserve Physical: rigid carry + projection +
   bounded slip relaxation (≤ ½ Maximum Overhang per layer) toward nominal
   pitch, births/deaths at seams/ends. Scale Construction: full carry.
7. **No retrace in routing**; odd-degree components use travel between trails.
   — “exact retrace is not casual repair”.
8. **Export with hard failures** produces a *non-executable* `.mudjob` that
   lists unresolved findings (controller supports `executable:false`). —
   “report failure/unprintability”, never silently weaken.
9. **Travel motion** is `G1` at the travel feed and is listed in
   `travel_lines`; print is `G1` at print feed. — deterministic timing shared
   by Simulation and controller estimate; classification explicit.
10. **Layer membership** uses each layer's mid-height for openings and cuts.
11. **Defaults**: bead 1.0 in, layer height 0.5 in, contact overlap 0.15 in,
    parallel/return overlap 0.2 in, Maximum Overhang 0.35 in, print 600 in/min,
    travel 1200 in/min, lift Z 18 in, envelope 120×120, grid 12.
12. The repository folder `references:` was renamed to `references/` (the
    documents refer to `references/`).
13. **Evolving end motifs.** Jambs, cut ends and trims are *square*: strands /
    lanes follow the persistent lattice right up to the jamb line and a bar
    closes the jamb. A newly appearing bar grows from the material below by
    ≤ Maximum Overhang per layer (diagonal budget when the jamb also moves);
    until it closes the jamb is reported as "closing progressively" (note, not
    an error). This is what makes openings close (merge) and start (sill)
    supported. Static free ends keep the decorative vocabulary (flat /
    rounded / looped); free ends that move through Z (Preserve Physical with
    changing scale) are square so births never make a cap jump.
14. **Curvature-aware opening validation.** On curved hosts the outer face's
    jamb step is larger than the centreline step by (R + w/2)/R; preliminary
    validation includes it so it agrees with bead-level support.
15. **Preliminary vs final.** Preliminary (architecture-only) validity never
    suppresses final findings: e.g. an opening exactly at the overhang limit
    passes preliminary validation but the bead-level merge of a Hollow wall
    needs a closed jamb bar first and is reported.
16. **Coherence over continuity at equivalent corners.** A closed room in a
    2-strand Interleaved system can print as two interleaved loops (one travel)
    because making it a single circuit would need one odd corner. The stated
    priority order puts coherent equivalent situations above continuity.
17. **Layer start = previous layer's end** (least travel). Multi-layer seam
    optimization is deferred; a user routing start point overrides.
18. **Architectural validity is checked, reported and never drawn around**:
    walls curved tighter than their half-width (inner face folds), walls
    shorter than two beads, and junctions meeting at < 25° are reported in the
    Inspector, Assembly and generation results, and make the export
    non-executable. Construction there is kept local (no far-away face
    extensions); territory pieces too short for their system print a single
    outline loop.
19. **Natural lattice**: the first layout of any piece takes its repeats from
    the layout the whole span would have without openings/cuts/trims
    (symmetric per span; Linked uses odd counts with equal parity so equivalent
    ends and corners match). Pieces of one chain therefore merge seamlessly
    when an opening closes.
