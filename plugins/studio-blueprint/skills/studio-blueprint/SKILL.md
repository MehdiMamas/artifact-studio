---
name: studio-blueprint
description: Make a plan, design, research or product blueprint as a complete Artifact Studio canvas (every section as frames side by side, a playable flow with edge cases, diagrams, Desktop and Phone screens, a components page, a design spec with reasons, decisions with rejected options, the plan), then gate it with studio-check.mjs. Use before any change bigger than a small fix, and whenever making or updating a blueprint, plan, design or product canvas in ~/studio-hub. Works on its own.
---

# Blueprint in Artifact Studio

A canvas is a local git repo at `~/studio-hub/<project-slug>/`. Frames are live HTML. Hard rules are here; long how-tos load from `references/` when their step runs. The gate (`scripts/studio-check.mjs`) enforces most of them.

## 1. Host and source
- Studio is set up when the owner's personal rules say canvases go to Studio, or they ask for it. To set it up: repo MehdiMamas/artifact-studio, follow its README (build, run, hub at `~/studio-hub`). Never move anyone unasked. Studio is on the owner's tailnet: promise no outside link.
- New canvas: copy `template/studio/` (this skill's folder) to `~/studio-hub/<slug>/`. `artifact.json` `id` = slug, `title` = project name only (matches the id ignoring case, spaces, dashes; topics go on the cover). Existing canvas: edit in place; owner edits arrive as review comments and commits.
- Shape: `artifact.json`, `pages/<page>/page.json`, `pages/<page>/frames/*.html`. Every frame is live HTML and CSS, never an image of a screen. Same-page link `<a href>`, other page `data-href`. Markup the gate reads: `references/markup.md`.
- 12 frames or fewer = ONE page, cover first; split into section pages only past 12. Pages are sections, never versions.

## 2. Plan the sections
- Pick the profile on the cover (`data-profile` product|change|research) and the sections it needs: `references/sections.md`. Only `architecture`, `screens`, `design`, `deploy` may be N/A, with the reason on every frame of it and on the cover.
- Concise, precise, to the point; details welcome, no filler; a visual (diagram, screen, chart, swatch) wherever it shows the thing better than words.

## 3. Content from the real source
- From the code, the running app, the issue and facts fetched this session, never memory. Write stories, edge cases and decisions with these templates, fetched live: pm-skills at 3456e5e (`skills/deliver-user-stories`, `deliver-edge-cases`, `develop-adr`, `develop-design-rationale` SKILL.md, under https://raw.githubusercontent.com/product-on-purpose/pm-skills/3456e5e309f38ac2a66943f20d4aaf8031268dfb/).
- Existing product: v1 As-is first, rebuilt from the running app (real DOM and computed CSS, every state, pixel-diffed under 1% against a screenshot; what could not be matched is labelled). Review by the owner, then To-be as the next version of the same canvas, then one issue per change linking its To-be page.
- Flows: one workflow per diagram frame, a state frame per entity with a status, an edge-case table (every case linked from the flow that causes it). Diagrams: `references/diagrams.md`; UML types: `references/uml.md`.

## 4. Screens (hard rules; details `references/screens.md`)
- Every screen is its own static frame (`data-screen`, one state), only app UI, no explanation text. Every real button is a link to the frame of the state it leads to; every screen is reachable and links on or is a marked dead end.
- Every app screen exists as Desktop 1920x920 and Phone 414x896 (CSS px viewports, sources in the reference). A frame is exactly one viewport; long screens scroll inside it. Any other device only at its exact published viewport, source cited on the design page.
- Frame title `Journey / Screen / State / Device`; no pixels in names.
- Screens page: journeys stacked vertically, a header frame per journey.
- Components page with every variant state (default, hover, focus, pressed, disabled, error, loading); screens reuse them.
- Design page: tokens in primitive, semantic, component layers named as in code; layout grid and 4/8pt spacing, grid toggleable on screens; palette read from the product's code (`data-palette-source`), contrast text 4.5, UI 3.
- Numbered annotation pins in an overlay frame beside each screen, few and meaningful. A logic layer per journey (entry/exit, permissions, business rules, responsive). Real-content stress states (long names, missing image, half-filled, many items, zero items).
- Diagram and scenario frames: one width per page, free heights, on a grid with fixed gaps.

## 5. Build and finish
- No publish. Commit as you build, `<project> vN wip: <what>`, at least every 10 minutes, cover `data-status="in-progress"` with progress and blockers.
- To-be is the next version of the same canvas: commits `<project> v2 wip: ...` then `<project> v2: ...`, tag `<project>/v2`; As-is stays at tag `<project>/v1`. No vN pages, no superseded marks. Dates: every frame root has `data-created`, `data-updated`, `data-status`; edit in place only while in progress or when the owner rejects something; a frame never disappears (`--base` fails).
- Finish in order: cover `data-status="checked"` with `data-checked`; commit `<project> vN: <summary>`; get the Studio link (`get_link`) and post it on the issue; run the gate on that commit; only when it passes, tag.

## 6. Gate
`node <this skill>/scripts/studio-check.mjs <canvas dir> --issue owner/repo#N --url <Studio link> --base <previous tag>` on the committed checked cover, before the tag. It runs the Studio validator first (env `STUDIO_CLI`, else `dist/cli/index.js`). Fix every failure; a skipped check is not a pass. Then `npx -y impeccable@4.8.2 detect --json <frame files>` as advice. Example: `scripts/fixtures/good-studio/`; rules in the script header.

## 7. Tester
A `tester` gets the Studio link of the commit and the tasks only: play the happy and an error path to the end, from an edge screen find the flow that causes it, find why a colour is used, find which endpoint runs on an action, find how a page looked at the previous tag (compare view), check Phone and Desktop. Fix what it reports; send a new one until clean.

## 8. Rebuild exam
Universal, before anyone rebuilds from the canvas: `references/rebuild-exam.md`. Pass = zero wrong facts, zero decision gaps.

## 9. Approval
Link the Studio link at the tag SHA on the issue and ask the owner. Corrections come as Studio review comments; fix those frames in place on a new commit, gate with `--base <previous tag>`, and a reviewer re-checks only frames the diff shows changed (`compare_commits`, `get_frame_diff`). A fix is not a remake.
