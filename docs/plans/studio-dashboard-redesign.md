# Studio home: a dense project grid with logos, and a way back from every app

_Created: 2026-12-04_

## Goal
The hub home at `http://127.0.0.1:7420/` (`MyCanvases`, `src/web/canvases.tsx`) is a 560 px column of name-only rows. Make it use the whole screen, show a logo per project and the facts that matter at a glance, and give every published app (e.g. `blueprint-v2-wall`) a way back to Studio.

## Scope
- Home layout: full-width responsive card grid (default) plus a compact list view, one toggle, choice kept in `localStorage`.
- A logo per canvas, found by a fixed lookup order (below), with a generated monogram fallback.
- Per card: logo, title, `owner/repo`, newest release tag, last commit time, status (in progress / checked), open comments, sync state (ahead / behind / diverged / queued / rejected), Private/Public, pinned, not on this laptop. Actions stay: Open, Sync, Pin, People, Re-link.
- Sort: recent (default) or name. Search and Mine/Shared tabs stay.
- Apps (Storybook / scenario walls such as `blueprint-v2-wall`) move off the home: each canvas view lists its own apps with an Open button; the home no longer has an Apps section.
- "Studio" back link on every app page opened at its own host (`<app>--<canvas>.apps.localhost`), returning to that app's canvas view.
- Phone width (390 px): one column, same content.

## Out of scope
- The in-Studio wall from Blueprint v2 phase 2 (#116, the canvas header's "Wall" button, `src/web/wall.tsx`): not touched; the project-view Apps list sits beside it.
- Guessing the product repo of a canvas (canvases do not record it); a canvas that wants a product logo copies it in or names it in `icon`.
- Fetching logos of canvases not cloned on this laptop from GitHub (they get the monogram until opened).
- Stats panels, charts, folders/groups of projects.

## Research (fetched 2026-12-04)
- Cards suit glanceable, consistent summaries; lists suit scanning, sorting and comparing; card dashboards test poorly when card content is not consistent ([NN/g card vs list](https://www.nngroup.com/videos/card-view-vs-list-view/), [Baymard](https://baymard.com/blog/cards-dashboard-layout), [PatternFly card view](https://patternfly.org/patterns/card-view/design-guidelines)). Every canvas card has the same fields, so cards fit; the list view stays for scanning many.
- Vercel's project dashboard has the same shape: grid/list toggle saved per user, each card with the project's avatar taken from its favicon, a framework icon when none, and a user-set avatar overriding both; cards show last commit info ([list view changelog](https://vercel.com/changelog/view-projects-grouped-by-git-repository-with-list-view), [project avatars](https://vercel.com/changelog/project-avatars)).
- `Sec-Fetch-Dest` is `document` for a top-level navigation and `iframe` inside a frame, supported in all major browsers since March 2023 ([MDN](https://developer.mozilla.org/en-US/docs/Web/HTTP/Headers/Sec-Fetch-Dest)). This lets the server add the back link only when the app is the whole tab, never inside the wall's tiles.

## Approach

### Logo lookup order (first hit wins)
1. `icon` in the canvas's `artifact.json` (new optional field): an emoji, or a path inside the canvas to an `.svg`/`.png`/`.ico`/`.webp` (the user-set avatar, like Vercel's override).
2. A logo file in the canvas, first of: `logo.*`, `shared/img/logo.*`, `assets/logo.*`, `favicon.*`, `shared/img/favicon.*` (svg, png, ico, webp).
3. The first app's icon: `apps/<app>/app.json` `icon` (emoji) or `apps/<app>/favicon.svg`.
4. Monogram: one or two initials of the title on a colour picked from a hash of the canvas id (fixed palette from `tokens.css`, contrast checked), so a project keeps its colour.

Served by a new read-only route `GET /api/canvases/:folder/logo` (image bytes with its content type, `nosniff`, path kept inside the canvas, max 512 KB, SVG served with `Content-Security-Policy: sandbox` so it cannot run script); the row carries `logo: {kind: "emoji"|"file"|"none", value}` so the page never probes.

### Facts
- `newestTag` and `lastCommit` exist already on `CanvasRow`.
- Status, from the version convention (`<project> vN wip: ...` then `<project> vN: ...` and tag `<project>/vN`): HEAD carries a release tag → "Checked vN"; HEAD subject matches `/ v\d+(\.\d+)? wip:/` → "In progress vN"; otherwise nothing shown. One `git log -1 --format=%s%x00%D` per local canvas, cached with the existing 2-minute fetch.
- Page and app counts only if already known to the server without extra reads; otherwise skipped.

### Layout
- `.home` loses `max-width: 560px`; grid `repeat(auto-fill, minmax(280px, 1fr))`, 12 px gap, cards ~120 px tall: 40 px logo left, title and `owner/repo` beside it, a row of small chips under (tag, status, time, comments, sync), actions bottom right. Problems (remote missing, diverged, rejected) as a red chip on the card, never hidden.
- List view: one 44 px row per canvas with the same fields in columns.
- Header row: title, search, sort, grid/list toggle, New canvas; Space settings and invitations move under it unchanged.
- Uses existing tokens (`tokens.css`) only; no new dependency.

### Back to Studio from apps
In `src/server/apps.ts`, when the served file is HTML and `Sec-Fetch-Dest` is `document` (or the header is absent), insert before `</body>` a small fixed link "← Studio" (bottom-left, high z-index, inline styles, no script) to `http://127.0.0.1:<port>/?artifact=<canvas>` (the canvas the app belongs to; the canvas header's logo then goes to the home). Inside the wall's tile iframes (`Sec-Fetch-Dest: iframe`) nothing changes. Escape hatch: `app.json` `"studioLink": false`.

### Apps in the project view, not on the home
- Today `Apps` (`src/web/canvases.tsx:95`) lists every app of every canvas on the hub home (`canvases.tsx:287`) and the local-mode home (`App.tsx:698`). Both are removed.
- In the canvas view header, next to the "Wall" button (#116), an "Apps (n)" button opens a short list of this canvas's apps: icon, title, Open (new tab, the app's own origin, as today). Hidden when the canvas has none.
- How an app is tied to its project: by where it is stored. An app already lives at `<canvas>/apps/<app>/` and `GET /api/apps` already returns its `canvas`; the list filters on it (`/api/apps?canvas=<id>`). No new field.
- Rejected: a `project` id in `app.json`. It repeats what the folder already says and can drift (an app copied to another canvas would still point at the old one).
- The back link on an app goes to `?artifact=<canvas>`, so "← Studio" returns to the project the app came from.

### ACES: the first real project wall
- The screens are already HTML: ACES As-is v1.4 (`~/studio-hub/aces`, tag `aces/v1.4`, commit aa49d061) has 315 frames in `pages/screens/frames/`, one per screen, state and size (e.g. `director-devices-empty-desktop.html`). The Flutter apps are not needed: the replicas are plain HTML, CSS and JS.
- A small generator script in this repo reads a canvas's `pages/*/frames/*.html` and writes:
  - `blueprint/scenarios/<screen>.scenarios.json`: one per screen, one scenario per state and size, which is the format the wall from #116 (`src/server/wall.ts`) already reads.
  - A Storybook build made by the existing `blueprint/` pipeline (`scripts/gen.mjs` plus its Storybook config, the same one `blueprint-v2-wall` came from), published at `apps/wall/`, the app id the wall looks for (`WALL_APP`). It has one story `<screen>--<scenario>` per frame, and each story shows the frame's HTML unchanged.
- The scenario files follow `schema/scenarios.v1.json`. The commit goes on a branch of the ACES canvas (`wall-from-v1.4`, starting at `aces/v1.4`), because another session is editing that canvas's main; it is merged as `aces v1.5 wip: wall from the v1.4 screens`. The frames themselves are not changed.
- Result: ACES's project view shows "Wall" (#116) with every screen as a tile, plus "Apps (1)" with Open for the Storybook. "← Studio" returns to ACES.
- Rejected: hand-writing 315 stories (drifts from the frames), and rebuilding the Flutter apps for Storybook (not needed, per the owner).

### Rejected
- Studio top bar wrapping every app in an iframe: double scrollbars, breaks apps that use the full window, and the app origin's CSP already limits framing.
- A script injected into apps: needs `window.top` checks and runs in the app's origin; a static link needs neither.
- Reading logos from the product repo in `~/Projects/<slug>`: the canvas does not know its repo, and the mapping would be a guess that differs per machine.
- A new UI library or icon service: tokens and CSS grid cover it.

## Phases and proof
1. **Server: logo + status on rows, logo route.** Unit tests: each lookup step picks the right source, path escape refused, SVG headers set, status from wip subject / tag at HEAD / neither. Fails before, passes after.
2. **Home grid + list view.** Component/e2e test (existing Playwright): grid shows a card per canvas with logo or monogram, toggle switches and survives reload, sort works, actions still work. Screenshots before/after at 1440 px and 390 px, light and dark.
3. **Apps in the project view + back link.** Test: home shows no Apps section; canvas view lists only that canvas's apps, Open goes to the app URL; `/api/apps?canvas=` filters. Back link test: HTML with `Sec-Fetch-Dest: document` gets the link, `iframe` does not, non-HTML untouched, `studioLink: false` honoured. Screenshot of `blueprint-v2-wall` with the link.
4. **ACES wall.** Test: the generator turns a fixture canvas of 3 frames into 3 scenarios and 3 stories (fails before, passes after). On ACES, the scenario count equals the frame count (315), the wall shows no grey "missing" tiles, and a screenshot of the ACES wall and of one story is taken at 1440 px.
5. **Review.** Fresh reviewer on the diff; `uicheck` at phone and desktop; CI green before merge.

## Edge cases
- Canvas not on this laptop: monogram, "not on this laptop" chip, Open clones.
- Logo file over 512 KB, broken, or missing after a pull: falls to the next step, finally the monogram.
- Emoji `icon` vs path `icon`: a value with a `.` and `/` or an image extension is a path; anything else is shown as text (first grapheme).
- No tags yet: no tag chip. No commits: no time chip.
- Very long names: title clamps to two lines, full name in `title` tooltip.
- 50+ canvases: grid stays one render; no virtualization needed at this size (53 today).
- App served on `localhost` vs `127.0.0.1`: link uses the port of the request and `127.0.0.1`, which the server always accepts.
- Local mode home (`Projects`, a single repo served) gets the same card component for its canvas list.
- A frame name that does not split into screen, state and size: it still gets a story, under screen "other", and the generator lists it.
- Canvas with no apps: no Apps button. App whose `app.json` is broken: listed by folder name, Open still works or shows the server's error page.
