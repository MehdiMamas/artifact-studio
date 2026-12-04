# Viewer: canvas, frame list, inspector

## What exists
React app in `src/web/` (`App.tsx` shell and routing by query string, `Canvas.tsx` zoom/pan canvas, `levels.ts` image levels, `stack.ts` page stacking, `arrows.ts` link arrows, `inspect.tsx` + `inspect-lib.ts` element inspector, `anim.tsx` time slider and Play). Served from `dist/web` by `src/server/app.ts`; live updates over server events (`src/server/events.ts`, test `web-events.test.ts`).

## How a user reaches it
`/?artifact=<id>&page=<id>` on the serve port. Select a frame to open the inspector; arrows connect linked frames; "Play" runs animation or script frames (working tree only, loopback only).

## How to test it
- Pure logic: `npx vitest run test/levels.test.ts test/stack.test.ts test/arrows.test.ts test/inspect-lib.test.ts test/inspect.test.ts test/viewer.test.ts`.
- By hand: serve the fixture, `node scripts/shot.ts "http://127.0.0.1:<port>/?artifact=fixture&page=p1" $OUT/a.png`, and again at `390 844`; then drive with Playwright (click a frame, zoom with the wheel, `Escape`). Check the console-errors list from `shot.ts` is empty.
- `scripts/screens.ts` regenerates reference screenshots in `docs/screens/` with stubbed renders.

## What usually breaks
- A stale `dist/web`: rebuild before looking.
- Frames still rendering show a loading state; wait for them rather than sleeping.
- Mobile width: the viewer is built desktop-first; check overflow at 390 px.
- Image level selection: the canvas keeps the old image until the better one decodes; flicker means `levels.ts` broke.
