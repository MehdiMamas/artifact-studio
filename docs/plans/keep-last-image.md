# Keep the last good image while a frame redraws

Status: **approved 2026-12-04** ("Yes, build it"). Follows [smooth-zoom.md](smooth-zoom.md) ("never blank").

## What Mehdi saw

ACES › All pages, 2026-12-04 09:58: the Screens section was a wall of grey boxes ("Rendering 1 of 649 frames"). Two causes stacked:

1. `~/Library/Caches/ms-playwright` was deleted, so every render failed (`Chromium is not installed`, log `~/Library/Logs/artifact-studio.log`). Fixed by reinstalling.
2. A commit changed `aces/shared/night.css`, a dependency of ~650 frames, so they all became `queued`.

In both cases the old images were still in the store (12,787 ok renders), but the viewer drew nothing: `renderState` in `src/server/app.ts:330` only returns a `png` when the render is **fresh**; any queued or failed frame comes back with no image, and `Canvas.tsx` paints it grey.

## The fix

Stale-while-revalidate, the same rule HTTP caches use: show the last good copy while the new one is made.

1. **Server:** `RenderInfo` for a `queued` or `failed` frame carries `prev: { png, key, variants? }`, the newest `ok` render of the same frame (same artifact, page and frame id), found:
   - first in this tree's `snapshot_frames` row (its old `renderKey`, when that render is still `ok`);
   - else the newest `ok` render for that frame id in any earlier tree of the repo.
   One indexed query per page, not per frame. No `prev` when the frame has never rendered.
2. **Viewer:** a frame with `prev` draws that image through the same level picker and load queue as a fresh one (no new loader), with a small "updating" marker (and "render failed" on a failed frame). Grey only when there is no image at all. When the new render lands, it swaps in through the existing decode-before-swap path.
3. **Not shown as current:** compare, review approval, exports, MCP `get_frame_screenshot` and diagnostics keep using fresh renders only; `prev` is drawing-only.

## Rejected

- **Keep the old render "fresh" until the new one finishes** (server lies about status): breaks review staleness and compare.
- **Client-only memory of the last image:** fixes a tab already open, not a reload or a new commit (today's case).

## Checks

- Server test: change a shared CSS dep → frames are `queued` with `prev` equal to the old `png`; a frame never rendered has no `prev`; a failed render keeps `prev`.
- e12-style Playwright check: seed canvas, change a shared dep, reload; no frame is grey while it has an earlier render.
- Live: change a shared file in a scratch copy of a canvas and watch the 7420 viewer keep its images.
