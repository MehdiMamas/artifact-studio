---
name: studio-blueprint
description: Use together with the design-guides:blueprint skill when the canvas goes to Artifact Studio instead of claude.ai (the member's personal rules in ~/.claude/CLAUDE.md say canvases go to Artifact Studio, or they ask to use Studio). Gives the Studio form of each blueprint step - the ~/studio-hub/<project> canvas, section pages, versions as commits and tags, the Studio link, the Studio gate (studio-check.mjs), tester and approval - to follow in place of the claude.ai step.
---

# Blueprint in Artifact Studio

Same content rules as `design-guides:blueprint` (sections, frames, flows, edge cases, design page, rebuild exam). Only the host changes: where a blueprint step says claude.ai, Design type, version pages, publish or `blueprint-check.mjs`, do the line below instead. Read the step's content rules in the blueprint skill; this skill replaces only the mechanics.

## 0. Host
- Read `~/.claude/CLAUDE.md`: a line saying canvases go to Artifact Studio means this skill applies. Never move anyone unasked.
- When a member asks to use Studio, set it up on their machine (repo MehdiMamas/artifact-studio, follow its README: build, run, hub at `~/studio-hub`), check it runs, then add that opt-in line to their personal rules.
- Studio is a localhost app (http://127.0.0.1:7420); the tailnet is not part of it. Give a tailnet link only when the owner asks to see it on a phone. Hosting it for everyone is a later goal, so do not promise outside readers a link.

## Canvas shape
- A small canvas is ONE page (Mehdi 2026-11-30: extra steps are extra steps): with 12 frames or fewer (a research note, a decision, a short plan) put every frame on one page, cover frame first, sections side by side; the gate fails a canvas of 12 frames or fewer split over several pages. Split into section pages only past 12 frames.
- Pages are sections, never versions: `cover`, `plan`, `flow`, `screens`, `architecture`, `design`, `decisions`, `research` (only what the kind needs: product, change or research), plus any other named section page the content needs (e.g. `competitors`, `risks`).
- Files: `artifact.json`, `pages/<page>/page.json`, `pages/<page>/frames/*.html`. The cover frame carries `data-status="in-progress|checked"` (+ `data-checked`).
- Every frame is live HTML and CSS with as little JS as possible, never an image of a screen (artifact-studio#42 item 3). Same `data-*` markup as the claude.ai form.
- A link to a frame of another page or file is `data-href`, a same-page link `<a href>`.
- A frame with a CSS animation (a loader, a transition) declares `data-anim-times="0,300,600"` on `<html>` (at most 8 ms values, 0 to 60000): Studio then stores one image per time and a reduced-motion one, and the viewer scrubs and plays them. Use pure CSS animation; a frame has no script unless it opts in with `"scripts": true` (on the frame or the artifact; add `"network": ["https://..."]` for the origins it may fetch), then it renders deterministically and Play runs it in a sandbox. Never repeat the animation as separate hand-copied frames.
- What frames can use: modern CSS (container queries, `:has()`, nesting, `@layer`, `color-mix()`, `mask`, `clip-path`, `backdrop-filter`) works; JavaScript, network requests and `<iframe>` are blocked; `view-transition-name` parses but has no effect. To show an interaction state or dark mode, declare `data-states="hover:.btn,focus-visible:#email,scheme:dark"` on `<html>` (at most 8; states `hover`, `focus`, `focus-visible`, `focus-within`, `active`, `visited`, or `scheme:dark|light`): Studio stores one more image per entry. Never repeat a frame as hand-copied hover or dark copies.

## Source (replaces blueprint step 1)
- The source is the canvas itself, `~/studio-hub/<project-slug>/` (a local git repo; `artifact.json` `id` = the slug, and `title` = the project name only, never a feature or topic: it matches the id ignoring case, spaces and dashes, e.g. `Artifact Studio` for `artifact-studio`; topics go on the cover and in commit messages; the gate fails otherwise). New: copy `template/studio/` (in this skill's folder) there. Nothing to pull back: owner edits arrive as Studio review comments and commits in the hub.
- Flow and edge-case frames: copy `template/studio/pages/flow/frames/flow-reset.html` and `edge-cases.html` (the whole template fails only on its `[FILL]` placeholders).

## As-is, To-be, issues (replaces steps 3 and 4 of the plan)
- To-be is the next version of the same canvas, not a new page: commits `<project> v2 wip: ...`, then `<project> v2: ...` and tag `<project>/v2`. As-is stays reachable as tag `<project>/v1`; no page is marked superseded, no `vN` page names, no cover links to old versions. History is `git log`, the tags and Studio's compare links.
- Each issue links the Studio link at the To-be tag SHA with the page of that change: `http://127.0.0.1:7420/local/a/<id>/c/<sha>?page=<page>` (from Studio's `get_link`).

## Build and finish (replaces publish)
- No publish. Write frames into the hub and commit as you build, `<project> vN wip: <what>`, at least every 10 minutes, with the cover `data-status="in-progress"` (progress, current work and blockers on the cover).
- To finish, in this order: set the cover `data-status="checked"` with `data-checked="YYYY-MM-DD"`; commit `<project> vN: <summary>`; get the Studio link for that commit (`get_link`) and post it on the issue; run the gate on that commit; only when it passes, tag `<project>/vN` on that same commit. The link needs the commit and the gate reads the `checked` cover, so neither can come after the tag.

## Gate (replaces blueprint step 5)
`node <this skill>/scripts/studio-check.mjs <canvas dir> --issue owner/repo#N --url <Studio link> --base <previous tag>` on the committed `checked` cover, before the tag.
- Content checks are the same as `blueprint-check.mjs` has for a Studio canvas; a dir without `artifact.json` fails.
- `--previous-ref` fails (use `--base`). `--base` fails when any page or frame of that tag is gone.
- It runs the Studio validator first: env `STUDIO_CLI`, else this repo's `dist/cli/index.js`, else `~/Projects/artifact-studio/dist/cli/index.js`.
- Fonts: put the `@font-face` rules in one CSS file and set `"fonts": "shared/fonts.css"` in `artifact.json` (linked into every frame). `validate_artifact` renders and fails on a font that did not load (D006) or fell back silently (D017), and on curly quotes in a font name (V022).
- Fix every failure; a skipped check is not a pass. Then `npx -y impeccable@4.8.2 detect --json <frame files>` (only `detect`) as advice.
- Example canvas: `scripts/fixtures/good-studio/`. Rules are in the header of `scripts/studio-check.mjs`.

## Studio MCP write tools
With the Studio MCP connected ([docs/agents.md](../../../../docs/agents.md) has the install for each agent) build through tools instead of hand edits: `create_frame` / `update_frame` (validated, stay inside the artifact), `commit_version` (`wip: true` makes `<project> vN wip: ...`; `wip: false` makes `<project> vN: ...` and tag `<project>/vN`), `add_review_comment` / `resolve_review_comment`.

## Tester, rebuild exam, approval
- Tester (step 6): give it the Studio link of the commit under test; replace "find an old version of a page" with "find how a page looked at the previous tag" (the compare view between that tag and this commit).
- Rebuild exam (step 7): freeze the run at the tag SHA; the taker reads only that frozen link `/c/<sha>`, through the Studio MCP `node <artifact-studio>/dist/cli/index.js mcp` or HTTP, never the working tree.
- Approval (step 8): link the Studio link at the tag SHA (`get_link`), not the working tree. The owner corrects with Studio review comments; you fix those frames in place on a new commit, gate with `--base <previous tag>`, and a reviewer re-checks only the frames the diff between the two commits shows changed (`compare_commits`, `get_frame_diff`), like CI. A fix is an edit of the pointed-out frames, not a remake.
