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
