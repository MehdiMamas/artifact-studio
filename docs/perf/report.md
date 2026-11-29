# Performance at five sizes (M7, #7)

Spec: docs/blueprint/project/v1-Performance.dc.html. Measured 2026-11-29 on commit 37da67a.

**Machine:** AMD Ryzen 9 7900X 12-Core Processor (24 threads), 31 GB RAM, win32 10.0.26300, Node 24.18.0, Chromium 159.0.8154.6 (headless, Playwright). Stubbed renders for rows 1-5, 9, 11; real renderer for 6-8.

Each cell is the measured value; pass or MISS is against the spec limit for that size.

| # | Row | Spec target | 10 | 100 | 500 | 1000 | 5000 frames |
|---|---|---|---|---|---|---|---|
| 1 | Canvas usable after navigation (p95 of 20 runs, 4x CPU, 20 Mbit/s) | <1 s, <1.5 s, <2 s, <2.5 s, <4 s | 581 ms pass | 584 ms pass | 617 ms pass | 731 ms pass | 1574 ms pass |
| 2 | Snapshot response, gzip | <5, <25, <110, <220, <1,100 kB | 1.33 kB pass | 9.25 kB pass | 44 kB pass | 88 kB pass | 438 kB pass |
| 3 | Pan and zoom frame rate, median | 60, 60, >=55, >=50, >=30 | 60 fps pass | 60 fps pass | 60 fps pass | 60 fps pass | 60 fps pass |
| 4 | DOM elements in the canvas layer, max at any zoom | <=300 | 8.00 elements pass | 82 elements pass | 94 elements pass | 100 elements pass | 94 elements pass |
| 5 | Browser memory after the tour | <300 (10 to 500), <400, <600 MB | 3.99 MB pass | 4.39 MB pass | 4.79 MB pass | 4.90 MB pass | 5.92 MB pass |
| 6 | Cold render of the whole page, 2 workers | <15 s, <2 min, <8 min, <15 min, <75 min | 1.94 s pass | 16 s pass | 74 s pass | 163 s pass | 823 s pass |
| 7 | First visible frames after opening an unrendered commit (30-frame viewport set) | <10 s | 1.20 s pass | 5.21 s pass | 5.21 s pass | 5.38 s pass | 5.49 s pass |
| 8 | Push to viewable, 20 changed frames (p95 of 5) | <60 s | 1.82 s pass | 3.43 s pass | 3.63 s pass | 3.98 s pass | 7.37 s pass |
| 9 | Compare of two rendered commits, uncached, 10% changed | <0.3 s, <1 s, <2 s, <3 s, <10 s | 0.53 s MISS | 0.84 s pass | 2.01 s MISS | 2.99 s pass | 14 s MISS |
| 10 | Divider drag at 1440x900 at 2x: Layout events + late frames | 0 | 0.00 count pass | 0.00 count pass | 0.00 count pass | 0.00 count pass | 0.00 count pass |
| 11 | Search while typing, Server-Timing p95 | <100 ms (to 1,000), <300 ms | 0.40 ms pass | 1.00 ms pass | 3.90 ms pass | 8.30 ms pass | 115 ms pass |

## Notes per measurement

- **1. Canvas usable after navigation (p95 of 20 runs, 4x CPU, 20 Mbit/s).** 10: median 530 ms, max 582 ms; 100: median 518 ms, max 597 ms; 500: median 596 ms, max 629 ms; 1000: median 683 ms, max 797 ms; 5000: median 1449 ms, max 1629 ms.
- **2. Snapshot response, gzip.** 10: 4 kB raw, all frames rendered; 100: 32 kB raw, all frames rendered; 500: 157 kB raw, all frames rendered; 1000: 315 kB raw, all frames rendered; 5000: 1582 kB raw, all frames rendered.
- **3. Pan and zoom frame rate, median.** 10: 0 of 1111 frames over 33 ms, p95 16.7 ms; 100: 0 of 744 frames over 33 ms, p95 16.7 ms; 500: 7 of 765 frames over 33 ms, p95 16.7 ms; 1000: 1 of 622 frames over 33 ms, p95 16.7 ms; 5000: 0 of 654 frames over 33 ms, p95 16.7 ms.
- **5. Browser memory after the tour.** 10: JS heap only (measureUserAgentSpecificMemory unavailable) after a 60 s tour; 100: JS heap only (measureUserAgentSpecificMemory unavailable) after a 60 s tour; 500: JS heap only (measureUserAgentSpecificMemory unavailable) after a 60 s tour; 1000: JS heap only (measureUserAgentSpecificMemory unavailable) after a 60 s tour; 5000: JS heap only (measureUserAgentSpecificMemory unavailable) after a 60 s tour.
- **6. Cold render of the whole page, 2 workers.** 10: 10 frames, real renderer; 100: 100 frames, real renderer; 500: 500 frames, real renderer; 1000: 1000 frames, real renderer; 5000: 5000 frames, real renderer.
- **7. First visible frames after opening an unrendered commit (30-frame viewport set).** 10: 5 frames at viewport priority while the rest is queued; 100: 30 frames at viewport priority while the rest is queued; 500: 30 frames at viewport priority while the rest is queued; 1000: 30 frames at viewport priority while the rest is queued; 5000: 30 frames at viewport priority while the rest is queued.
- **8. Push to viewable, 20 changed frames (p95 of 5).** 10: render leg only: the webhook-to-plan leg and auto-render on push are not built, see report; 100: render leg only: the webhook-to-plan leg and auto-render on push are not built, see report; 500: render leg only: the webhook-to-plan leg and auto-render on push are not built, see report; 1000: render leg only: the webhook-to-plan leg and auto-render on push are not built, see report; 5000: render leg only: the webhook-to-plan leg and auto-render on push are not built, see report.
- **9. Compare of two rendered commits, uncached, 10% changed.** 10: status complete, summary {"added":0,"removed":0,"modified":1,"resized":0,"moved":0,"sourceOnly":0,"failed; 100: status complete, summary {"added":0,"removed":0,"modified":10,"resized":0,"moved":0,"sourceOnly":0,"faile; 500: status complete, summary {"added":0,"removed":0,"modified":50,"resized":0,"moved":0,"sourceOnly":0,"faile; 1000: status complete, summary {"added":0,"removed":0,"modified":100,"resized":0,"moved":0,"sourceOnly":0,"fail; 5000: status complete, summary {"added":0,"removed":0,"modified":500,"resized":0,"moved":0,"sourceOnly":0,"fail.
- **10. Divider drag at 1440x900 at 2x: Layout events + late frames.** 10: Layout events 0, frames over 17.5 ms 0; scripts/e3.ts, independent of frame count; 100: Layout events 0, frames over 17.5 ms 0; scripts/e3.ts, independent of frame count; 500: Layout events 0, frames over 17.5 ms 0; scripts/e3.ts, independent of frame count; 1000: Layout events 0, frames over 17.5 ms 0; scripts/e3.ts, independent of frame count; 5000: Layout events 0, frames over 17.5 ms 0; scripts/e3.ts, independent of frame count.
- **11. Search while typing, Server-Timing p95.** 10: 45 queries, max 0.4 ms; 100: 45 queries, max 1.0 ms; 500: 45 queries, max 4.1 ms; 1000: 45 queries, max 9.4 ms; 5000: 45 queries, max 126.3 ms.

## Caveats

- Every number above was measured; none is extrapolated. A row marked `not run` was not measured and is unverified.
- Row 5 is the JS heap only (CDP `Runtime.getHeapUsage`); `measureUserAgentSpecificMemory` is not available in headless Chromium, so DOM and image memory are unverified.
- Row 8 is the render leg only; auto-render on push and the webhook-to-plan leg are not built yet, so the full push-to-viewable path is unverified.
- Row 9 grows linearly (about 3 ms per frame): checkout and plan are done for both sides, then 10% of frames are diffed. Fixes made: `validate()` keeps realpath and stat results for the length of one run (plan at 1,000 frames 950 ms to 385 ms), and pixel diffs run 8 at a time (5,000 frames 17.2 s to 13.2 s; no change at 1,000). It still misses at 10 frames (git spawn cost) and at 5,000 frames, and sits on the limit at 500; these are reported as misses, the spec is unchanged.
- Lint was not run: the repo has no biome config or lint script.
- Row 9 run-to-run noise is about 10% (three runs at 500 frames: 1.80, 1.85 and 2.01 s).

## Re-run

```
npm ci && npm run build
npm run perf                     # all rows, all five sizes (hours: rows 6 and 7 render for real)
npm run perf -- --sizes 10,100 --rows 1,2,3
npm run perf:smoke               # 10 frames, rows 1-5, 9, 11, a few seconds
npm run perf -- --report         # rewrite this file from docs/perf/results.json
```

