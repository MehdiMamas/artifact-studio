# Smooth zoom: no re-render storm, never blank

Status: **planned, waiting for Mehdi's yes.** Issue: see the link in the issue that points here.

## What Mehdi sees

> "every zoom in, or zoom out it keeps re-rendering them or something. and sometime it gets stuck if i zoom in too fast or something everything is blank."

## What actually happens (measured 2026-12-04, 7420 viewer, ACES › Screens, 723 frames)

One second of zoom in / out with the toolbar buttons (14% ↔ 17%) sent **208 image requests, 117 of them server resizes** (`/img/…?w=<px>`): 5 distinct widths × ~23 frames on screen. Resizes took up to **354 ms** each.

Root causes, in code:

1. **A new exact-width image per zoom level.** `src/web/Canvas.tsx:166`: once the zoom is still for 100 ms, every frame in the DOM asks for `widthUrl(…, Math.round(f.w * z * dpr))`, an image exactly its on-screen width. Every distinct zoom stop is a new URL, so every frame is fetched again. The 8% `bucket()` in `src/web/api.ts:100` exists but is unused here.
2. **Each of those is a Lanczos resize + PNG encode on the server.** `src/server/app.ts:764-778`: `sharp` resizes the 2x PNG on request. sharp runs on libuv's thread pool, which is **4 threads by default and shared with file reads** ([sharp performance](https://sharp.pixelplumbing.com/performance), [libuv thread pool](https://docs.libuv.org/en/v1.x/threadpool.html)). 100+ queued resizes of ~300 ms each is ~8 s of backlog, and plain `?size=1x|2x|thumb` reads wait behind it.
3. **Nothing is ever cancelled.** Prefetches are `new Image()` (`Canvas.tsx:171`), which can't be aborted. A fast zoom through 10 levels leaves every level's requests in flight; the browser also caps ~6 connections per host on HTTP/1.1, so the image the current zoom needs is queued behind stale ones.
4. **A frame can show an image that isn't loaded yet → blank.** A frame newly entering the DOM (no `was` entry) gets `background-image: url(new)` straight away (`Canvas.tsx:180-182`); with the backlog above that URL takes seconds, so the frame is an empty box. Zooming in fast brings many frames into the DOM at once, so "everything is blank" until the queue drains. This is the "stuck".
5. **Swaps happen on `onload`, not after decode,** so even a loaded image can flash on a big frame ([MDN `decode()`](https://developer.mozilla.org/docs/Web/API/HTMLImageElement/decode)).

## The fix (recommended)

The standard answer for zoomable image viewers is a **fixed resolution pyramid**: each image exists at a few levels, each half the size of the next, made once; the viewer shows the best level it already has and loads the next one in the background, never re-encoding on zoom ([Deep Zoom format](https://msdn.microsoft.com/fr-fr/library/cc645077), used by [OpenSeadragon](https://openseadragon.github.io)). Our frames are small enough that a level is one image, not tiles.

1. **Make the levels at render time, not on zoom.** The renderer already stores `thumb`, `1x` and `2x`. Add `0.5x` (and `0.25x` for frames wider than 1600 px) in the same render step, stored in the content store like the others. No new dependency: the render step already produces 1x from 2x.
2. **Pick a level, never a pixel width.** The viewer picks the smallest stored level at least as wide as the frame's device-pixel width. Zooming between 14% and 17% stays on the same level, so **no request at all**. Remove the exact-width `?w=` path from the canvas.
3. **Never show what isn't ready.** A frame keeps the image it has (or the thumbnail, which the 2D canvas already loaded) until the new level has loaded **and** `img.decode()` resolved, then swaps. A newly mounted frame starts from the best level already in the browser's cache. A frame is grey only when it has never had any image.
4. **Load only what the current zoom needs, newest first.** One small queue in the viewer: at most 4 image loads at a time, frames nearest the centre first; when the zoom moves on, queued loads for old levels are dropped (fetch with `AbortController` → object URL, so in-flight ones are cancelled too).
5. **Server keeps resizing off the hot path.** The `?w=` endpoint stays only for exports and the inspector (or is removed if nothing else uses it); if kept, it caches results on disk in the content store and runs at most 2 resizes at once so it can never starve plain image reads.

What this costs: one extra stored image per frame (~25% of the 2x size), and images are a little softer between levels (the browser downscales a level by at most 2x, with its high-quality filter). If that softness shows, step 6 below fixes it without bringing the storm back.

6. **Optional, only if Mehdi sees softness:** after the zoom has been still for 400 ms, the one **selected** frame (not all of them) gets an exact-width image through the same queue.

## Rejected options

- **Debounce longer and keep exact widths.** Fewer storms, but every stop still re-fetches every frame and the server backlog still blocks reads. Treats the symptom.
- **Raise `UV_THREADPOOL_SIZE`.** More CPU burned on work nobody will see; the requests are still stale.
- **Tiles (full Deep Zoom / OpenSeadragon).** Built for gigapixel images; our frames are at most a few thousand px. A tile layer would replace the canvas's DOM-and-2D-canvas design for no gain.
- **Render frames as SVG/HTML live at every zoom.** That is what a "re-render" would really be: far heavier than images.

## Checks (what done means)

- A Playwright test on a seeded 500-frame canvas: zoom in and out fast for 2 s, then assert (a) no DOM frame has a `background-image` that isn't loaded for more than 150 ms, (b) zero `?w=` requests, (c) image requests ≤ frames on screen × levels crossed.
- The same measurement as above on the live 7420 viewer, before and after (before: 117 resizes / 208 requests per second of zoom).
- Existing tests, tsc, biome; build in a scratch worktree, then restart the 7420 viewer.
- Mehdi's own daily check: zoom fast on ACES and claude-sync-data "All pages"; nothing goes blank.

## Steps

1. Render step stores `0.5x` / `0.25x`; DB column + migration; `/img` accepts the new sizes. Tests.
2. Viewer: level picker, decode-before-swap, the load queue with cancel. Remove `?w=` from the canvas.
3. Server: `?w=` disk cache + concurrency cap (or removal if unused).
4. Playwright zoom test; before/after numbers on the issue.

One PR, branch `smooth-zoom`.
