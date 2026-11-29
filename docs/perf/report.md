# Performance at five sizes (M7, #7)

Spec: docs/blueprint/project/v1-Performance.dc.html. Last run 2026-11-29; each cell was measured on the commit shown in brackets in its note (commits seen: 5552760, 0e7724c, d3dd690).

**Machine:** AMD Ryzen 9 7900X 12-Core Processor (24 threads), 31 GB RAM, win32 10.0.26300, Node 24.18.0, Chromium 159.0.8154.6 (headless, Playwright). Stubbed renders for rows 1-5, 9, 11; real renderer for 6-8.

Each cell is the measured value; pass or MISS is against the spec limit for that size.

| # | Row | Spec target | 10 | 100 | 500 | 1000 | 5000 frames |
|---|---|---|---|---|---|---|---|
| 1 | Canvas usable after navigation (p95 of 20 runs, 4x CPU, 20 Mbit/s) | <1 s, <1.5 s, <2 s, <2.5 s, <4 s | 589 ms pass | 609 ms pass | 681 ms pass | 787 ms pass | 1596 ms pass |
| 2 | Snapshot response, gzip | <5, <25, <110, <220, <1,100 kB | 1.33 kB pass | 9.25 kB pass | 44 kB pass | 88 kB pass | 438 kB pass |
| 3 | Pan and zoom frame rate, median | 60, 60, >=55, >=50, >=30 | 60 fps pass | 60 fps pass | 60 fps pass | 60 fps pass | 60 fps pass |
| 4 | DOM elements in the canvas layer, max at any zoom | <=300 | 8.00 elements pass | 82 elements pass | 94 elements pass | 100 elements pass | 94 elements pass |
| 5 | Browser memory after the tour | <300 (10 to 500), <400, <600 MB | 4.19 MB (heap only, not measured as specified) | 3.99 MB (heap only, not measured as specified) | 4.65 MB (heap only, not measured as specified) | 5.11 MB (heap only, not measured as specified) | 6.65 MB (heap only, not measured as specified) |
| 6 | Cold render of the whole page, 2 workers | <15 s, <2 min, <8 min, <15 min, <75 min | 1.82 s pass | 16 s pass | 78 s pass | 156 s pass | 853 s pass |
| 7 | First visible frames after opening an unrendered commit (30-frame viewport set) | <10 s | 1.30 s pass | 5.06 s pass | 5.31 s pass | 5.68 s pass | 5.40 s pass |
| 8 | Push to viewable, 20 changed frames (p95 of 5) | <60 s | 1.76 s (render leg only) | 3.48 s (render leg only) | 3.65 s (render leg only) | 3.89 s (render leg only) | 5.19 s (render leg only) |
| 9 | Compare of two rendered commits, uncached, 10% changed | <0.3 s, <1 s, <2 s, <3 s, <10 s | 0.37 s MISS | 0.58 s pass | 1.25 s pass | 2.06 s pass | 9.11 s pass |
| 10 | Divider drag at 1440x900 at 2x: Layout events + late frames | 0 | 0.00 count (one run, applies to every size) | 0.00 count (one run, applies to every size) | 0.00 count (one run, applies to every size) | 0.00 count (one run, applies to every size) | 0.00 count (one run, applies to every size) |
| 11 | Search while typing, Server-Timing p95 | <100 ms (to 1,000), <300 ms | 0.40 ms pass | 1.30 ms pass | 3.90 ms pass | 8.90 ms pass | 109 ms pass |

## Notes per measurement

- **1. Canvas usable after navigation (p95 of 20 runs, 4x CPU, 20 Mbit/s).** 10: median 561 ms, max 597 ms [5552760]; 100: median 580 ms, max 614 ms [5552760]; 500: median 646 ms, max 697 ms [5552760]; 1000: median 757 ms, max 789 ms [5552760]; 5000: median 1560 ms, max 1601 ms [5552760].
- **2. Snapshot response, gzip.** 10: 4 kB raw, all frames rendered [5552760]; 100: 32 kB raw, all frames rendered [5552760]; 500: 157 kB raw, all frames rendered [5552760]; 1000: 315 kB raw, all frames rendered [5552760]; 5000: 1582 kB raw, all frames rendered [5552760].
- **3. Pan and zoom frame rate, median.** 10: 0 of 1111 frames over 33 ms, p95 16.7 ms [5552760]; 100: 0 of 744 frames over 33 ms, p95 16.7 ms [5552760]; 500: 7 of 764 frames over 33 ms, p95 16.7 ms [5552760]; 1000: 1 of 623 frames over 33 ms, p95 16.7 ms [5552760]; 5000: 0 of 656 frames over 33 ms, p95 16.7 ms [5552760].
- **5. Browser memory after the tour.** 10: JS heap only (measureUserAgentSpecificMemory unavailable) after a 60 s tour [5552760]; 100: JS heap only (measureUserAgentSpecificMemory unavailable) after a 60 s tour [5552760]; 500: JS heap only (measureUserAgentSpecificMemory unavailable) after a 60 s tour [5552760]; 1000: JS heap only (measureUserAgentSpecificMemory unavailable) after a 60 s tour [5552760]; 5000: JS heap only (measureUserAgentSpecificMemory unavailable) after a 60 s tour [5552760].
- **6. Cold render of the whole page, 2 workers.** 10: 10 frames, real renderer [0e7724c]; 100: 100 frames, real renderer [0e7724c]; 500: 500 frames, real renderer [0e7724c]; 1000: 1000 frames, real renderer [0e7724c]; 5000: 5000 frames, real renderer [0e7724c].
- **7. First visible frames after opening an unrendered commit (30-frame viewport set).** 10: 5 frames at viewport priority while the rest is queued [0e7724c]; 100: 30 frames at viewport priority while the rest is queued [0e7724c]; 500: 30 frames at viewport priority while the rest is queued [0e7724c]; 1000: 30 frames at viewport priority while the rest is queued [0e7724c]; 5000: 30 frames at viewport priority while the rest is queued [0e7724c].
- **8. Push to viewable, 20 changed frames (p95 of 5).** 10: render leg only: the webhook-to-plan leg and auto-render on push are not built, see report [0e7724c]; 100: render leg only: the webhook-to-plan leg and auto-render on push are not built, see report [0e7724c]; 500: render leg only: the webhook-to-plan leg and auto-render on push are not built, see report [0e7724c]; 1000: render leg only: the webhook-to-plan leg and auto-render on push are not built, see report [0e7724c]; 5000: render leg only: the webhook-to-plan leg and auto-render on push are not built, see report [0e7724c].
- **9. Compare of two rendered commits, uncached, 10% changed.** 10: median of 3 runs, min 0.36 s, max 0.37 s (in run order: 0.37, 0.37, 0.36 s); status complete, summary {"added":0,"removed":0,"modified":1,"resized":0,"moved":0,"sourceOnly":0,"failed [d3dd690]; 100: median of 3 runs, min 0.56 s, max 0.62 s (in run order: 0.62, 0.56, 0.58 s); status complete, summary {"added":0,"removed":0,"modified":10,"resized":0,"moved":0,"sourceOnly":0,"faile [d3dd690]; 500: median of 3 runs, min 1.24 s, max 1.28 s (in run order: 1.28, 1.25, 1.24 s); status complete, summary {"added":0,"removed":0,"modified":50,"resized":0,"moved":0,"sourceOnly":0,"faile [d3dd690]; 1000: median of 3 runs, min 2.04 s, max 2.08 s (in run order: 2.04, 2.06, 2.08 s); status complete, summary {"added":0,"removed":0,"modified":100,"resized":0,"moved":0,"sourceOnly":0,"fail [d3dd690]; 5000: median of 3 runs, min 9.05 s, max 9.53 s (in run order: 9.53, 9.11, 9.05 s); status complete, summary {"added":0,"removed":0,"modified":500,"resized":0,"moved":0,"sourceOnly":0,"fail [d3dd690].
- **10. Divider drag at 1440x900 at 2x: Layout events + late frames.** 10: Layout events 0, frames over 17.5 ms 0; scripts/e3.ts, independent of frame count [0e7724c]; 100: Layout events 0, frames over 17.5 ms 0; scripts/e3.ts, independent of frame count [0e7724c]; 500: Layout events 0, frames over 17.5 ms 0; scripts/e3.ts, independent of frame count [0e7724c]; 1000: Layout events 0, frames over 17.5 ms 0; scripts/e3.ts, independent of frame count [0e7724c]; 5000: Layout events 0, frames over 17.5 ms 0; scripts/e3.ts, independent of frame count [0e7724c].
- **11. Search while typing, Server-Timing p95.** 10: 45 queries, max 0.4 ms [5552760]; 100: 45 queries, max 1.6 ms [5552760]; 500: 45 queries, max 5.5 ms [5552760]; 1000: 45 queries, max 11.0 ms [5552760]; 5000: 45 queries, max 123.8 ms [5552760].

## Caveats

- Every number above was measured; none is extrapolated. A row marked `not run` was not measured and is unverified.
- Row 5 is the JS heap only (CDP `Runtime.getHeapUsage`); `measureUserAgentSpecificMemory` is not available in headless Chromium, so DOM and image memory are unverified.
- Row 10 is one run of `scripts/e3.ts` (a drag does not depend on the frame count); the same value is shown under every size.
- Row 8 is the render leg only, and at 10 frames only 10 frames change (the spec asks for 20); auto-render on push and the webhook-to-plan leg are not built yet, so the full push-to-viewable path is unverified.
- Row 9 is the median of the runs listed in its note (min and max shown), each on a fresh server, data folder and worker pool, with its own stub PNGs (a tag unique per size and run in one corner pixel, so no pixel pair repeats across runs or sizes and the pair cache never answers); all runs share one node process, so the first is the coldest (JIT, sharp, page cache); it grows linearly (about 3 ms per frame): checkout and plan for both sides, then the 10% of frames that changed are diffed. `validate()` keeps realpath and stat results for the length of one run (plan at 1,000 frames 950 ms to 385 ms) and pixel diffs run in a pool of worker threads (cores minus one, at most 8). It is a MISS at 10 frames (0.37 s against 0.3 s); the spec is unchanged.
- Lint was not run: the repo has no biome config or lint script.

## Re-run

```
npm ci && npm run build
npm run perf                     # all rows, all five sizes (hours: rows 6 and 7 render for real)
npm run perf -- --sizes 10,100 --rows 1,2,3
npm run perf:smoke               # 10 frames, rows 1-5, 9, 11, a few seconds
npm run perf -- --report         # rewrite this file from docs/perf/results.json
```

