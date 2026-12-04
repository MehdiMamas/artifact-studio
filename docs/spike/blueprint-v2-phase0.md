# Blueprint v2 phase 0 spike (#101)

Plan: [docs/plans/blueprint-v2.md](../plans/blueprint-v2.md). Code: `spikes/blueprint-v2/` (own `package.json`, nothing added to the root).

**Result:** one scenario file drives the Storybook wall, the Play panel and the Playwright tests. Recording traffic into scenarios works roughly. **Diagram pick: PlantUML (C4-PlantUML).**

## What was built

A React 19 + Vite 8 todo page that calls `/api/todos` with `fetch`. One file, `todos.scenarios.json`, holds 9 scenarios: ideal, empty, loading (never answers), partial (2 of 40, one untitled), server-error (500), offline, slow (2 s), bad-input (422), save-fails (POST 500). Each has label, trigger, fake reply (status, body, delay or never), Given/When/Then, and the text the page must show.

| Generated from the file | By | Output |
|---|---|---|
| Storybook stories (the wall) | `scripts/gen-stories.mjs` + msw-storybook-addon | `dist/wall` |
| Play panel (app on MSW, a button per scenario) | `src/main.tsx` reads the same file | `dist/play` |
| Playwright tests, one screenshot per scenario | `tests/scenarios.spec.ts` loops over the file | `shots/` |

Versions (checked in `node_modules`): msw 3.0.8, msw-storybook-addon 3.0.3, storybook 11.0.2, vite 8.4.1, @playwright/test 1.65.2, mermaid 12.4.1, mermaid-cli 12.2.0.

## Commands

```
cd spikes/blueprint-v2 && npm install
npm run build:play     # dist/play
npm run build:wall     # gen + storybook build -> dist/wall
npm test               # playwright, 2 web servers (4173 play, 4174 wall)
npm run record         # demo server + recorder -> recorded.scenarios.json
npm run diagrams       # PlantUML + Mermaid renders -> dist/diagrams
```

## Numbers (this Mac, warm cache)

- Storybook build about 0.7 s warm, Play build about 0.3 s.
- Playwright: 19 passed, about 9.2 s. That is 9 Play tests, 9 wall-story tests and 1 wall-grid test; 19 screenshots (one per scenario in each, plus the grid).
- Recorder: 5 scenarios from one session (ideal, loading, offline, server-error, bad-input) plus injected faults.

## Change one scenario, change everything

Edited one scenario in `todos.scenarios.json` (label, text, status). After `npm run gen`: the story name, the Play button label and the Playwright test title all changed with it, and the test failed or passed with the new expected text. The file was then restored. No story, button or test was edited by hand.

## The wall needs an iframe grid (finding)

The Storybook Docs page stacks stories in one page. MSW uses one service worker per page, so handlers leaked between stories (`shots/wall-docs.png` shows loading and error handlers answering other stories). Fix used: a generated `wall.html` that puts each story in its own iframe (`iframe.html?id=todos--<id>`). The test asserts each iframe shows its own text. Kept the generated grid in `staticDirs`, so it ships in `dist/wall`.

## Recording

`scripts/record.mjs` opens the app against a tiny real server through Playwright `page.route` with `route.fetch()` pass-through, saves each reply as a scenario, and injects faults (500, offline, never) for the failure ones. Missing: no Given/When/Then text (only a trigger), no human labels, no dedupe or merge with an existing file, request bodies and headers are not matched, ordering of calls is not kept, only `fetch` (no WebSocket or SSE), no auth or cookie scrubbing.

## PlantUML vs Mermaid

Same C4 container diagram and "Save a todo, server fails" sequence, both offline (PlantUML jar in SANDBOX profile with the stdlib `!include <C4/C4_Container>`; mermaid-cli with headless Chrome).

| | PlantUML | Mermaid |
|---|---|---|
| C4 container, time / size | 3310 ms / 16 KB | 4629 ms / 388 KB |
| Sequence, time / size | 2371 ms / 7.6 KB | 1398 ms / 194 KB |
| Click-through links, C4 | 5 | 0 (`$link` is parsed but not emitted) |
| Click-through links, sequence | 5 | 2 (participant links only, as popup menu) |
| C4 support | stdlib, proper stereotypes, system boundary, icons | `C4Container` is experimental; boxes not laid out well, label overlaps arrow |
| Needs | Java + jar (already pinned for Studio) | Node + Chrome (puppeteer, `--no-sandbox` here) |
| Agent familiarity | good | very good |

Renders: [PlantUML C4](blueprint-v2-phase0/diagram-c4.png), [Mermaid C4](blueprint-v2-phase0/diagram-c4-mmd.png), [PlantUML sequence](blueprint-v2-phase0/diagram-seq.png), [Mermaid sequence](blueprint-v2-phase0/diagram-seq-mmd.png).

**Pick PlantUML.** Reasons: the only one with working per-box links in C4 (5 vs 0), which the plan needs; cleaner C4 render with no label-on-arrow overlap; files are 12 to 25 times smaller; no browser needed and Studio already ships the jar and sandbox flags (`src/core/render/plantuml.ts`). Mermaid is faster for the sequence and agents know it better; revisit only if links in sequence popups become enough.

## Screenshots

[Wall grid](blueprint-v2-phase0/wall.png), [Docs leak](blueprint-v2-phase0/wall-docs.png), [ideal](blueprint-v2-phase0/ideal.png), [save-fails](blueprint-v2-phase0/save-fails.png), [offline](blueprint-v2-phase0/offline.png), [recorded ideal](blueprint-v2-phase0/recorded-rec-ideal.png).

## To publish as a Studio app once #100 phase 1 lands

- `spikes/blueprint-v2/dist/wall` (Storybook static plus `wall.html`) and `dist/play` (Vite build). Both use relative paths (`base: "./"`, service worker url `./mockServiceWorker.js`).
- Entry points: `wall.html` for the wall, `index.html` for Play.
- Unverified: whether Studio's sandboxed frame (opaque origin, `scripts: true`, schema `page.v1.json`) lets a service worker register. If not, the wall needs an in-page fetch mock instead of MSW's worker (gap 1). Not tried in a Studio script frame.

## Native iOS gap

MSW, Storybook and Playwright are web only. A native iOS screen cannot be driven by this scenario file. Options to test later: a local stub server the app points at, or launch-argument fixtures read by the app, with the same JSON as source and screenshots from the simulator. Not attempted here.

## Gaps

1. Service worker inside a Studio sandboxed frame is unverified; may need a non-worker mock.
2. Docs page leaks handlers between stories; the wall needs the generated iframe grid.
3. Storybook 11 with TypeScript 7 warns and shows no args table.
4. The recorder lacks Given/When/Then, labels, dedupe, request matching, auth scrubbing, non-fetch traffic.
5. Mermaid C4 emits no links; if Mermaid were chosen, boxes would not click through.
6. Native iOS is out of reach of this stack.
7. `src/generated/` and `wall/wall.html` are generated and git-ignored; CI must run `npm run gen` first.
8. Playwright screenshots are not compared against a baseline (no visual diff yet).
9. Only one page ("Todos") was tried; many pages need a naming rule for scenario ids.
10. Timings are warm-cache on one machine; cold install not measured.

## uicheck

Play (`/`): clean. Wall (`/wall.html`): 6 `request-failed` lines at phone and desktop size (500, offline, 422). These are the mocked failure scenarios on purpose, not defects.
