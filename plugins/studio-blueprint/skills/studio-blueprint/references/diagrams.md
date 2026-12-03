# Diagram style (read when drawing a diagram frame)

Owner's model (2026-11-24, "these are way better and structured than this"): the A2E canvas's STRUCTURE (lanes, numbered steps, failure paths, note cards, sitemap), never its colours ("i didnt mean for u to copy the color scheme too"). Plain grey boxes with a few nodes, no lanes, no legend and no evidence are refused.
- **Colours and type**: every frame uses the canvas palette (see Visual direction). The templates carry no colours of their own: they use `var(--bg)`, `var(--accent)`, `var(--error)`, `var(--dg-bg)` and the rest, set once per frame in `:root` from the token table. Failure paths use the palette's error colour.
- **Flow frame** (`data-diagram="flow"`, a panel in the palette's darkest surface): a short paragraph under the title; swimlanes, one per actor or system (`data-lane="User"`); cards with numbered steps (`data-node` plus `data-n="1"`), decisions as diamonds; red diamonds and boxes for failure paths (`data-edge`), each red branch labelled; a colour legend (`data-legend`); a row of note cards under the diagram (`data-card="why|never-assumed|to-verify"`), with file:line where known and TO VERIFY for anything not seen running.
- **Timeline frame**: where time matters (away and back, retries, schedules), a time axis with what happens at each mark and the red moment it fails.
- **Edge-case frame**: a table, one row per case (`data-case="1"`) with a tag (area and severity), what happens, an evidence cell (`data-evidence`: real log lines, counts, file:line, or "not captured yet"; never invented) and the fix or current behaviour.
- **Start here**: the cover's sitemap links every screen frame.
- Copy `template/studio/pages/flow/frames/flow-reset.html` and `edge-cases.html`.


## Frame grid (new rule)
- One width per page for diagram and scenario frames (pick 1280 or 1240, stay on it); heights are free.
- Frames sit on a grid: x and y are multiples of the gap, the gap between neighbours is fixed (80px), rows align on the top edge.
