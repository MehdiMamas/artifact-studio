# Rendering

## What exists
- Each frame (HTML, Markdown, PlantUML) rendered once per render key (content hash) in the pinned Chromium (Playwright 1.65.1) with JS off and network blocked: `src/core/render/` (`render.ts`, `render-child.ts`, `plantuml.ts`, `cache.ts`, `keys.ts`).
- Image levels per frame, DOM snapshot for the inspector (`snapshot.ts`), diagnostics D-codes (`diagnose.ts`), link rows (`links.ts`).
- Fonts (D006, D017, V022), animation (`data-anim-times`, D018), forced states (`data-states`, D019), opt-in scripts (`"scripts": true`, D020, sandboxed Play).
- `src/core/child-env.ts`: the clean environment the render child runs with.

## How a user reaches it
`studio render <path> --out <dir>`, `validate --render`, the viewer (frames appear as they finish), MCP `get_frame_screenshot` / `get_diagnostics`.

## How to test it
- Targeted: `npx vitest run test/render.test.ts test/render-child.test.ts test/fonts.test.ts test/animation.test.ts test/styling.test.ts test/cache.test.ts` (names under `test/`). Needs Chromium and Java (PlantUML).
- By hand: `node dist/cli/index.js render test/fixtures/styling-gallery --out $OUT/r --json`; every gallery frame shows a green swatch when its feature works. Look at a PNG.
- Determinism: the same frame must give the same PNG (`scripts/determinism.ts`, run by `.github/workflows/determinism.yml`).

## What usually breaks
- Chromium missing: the error names `npx playwright@1.65.1 install chromium`. Playwright wants a matching build number; several in `ms-playwright` is normal.
- No Java: PlantUML frames fail, HTML frames still render.
- The render key must change when anything that affects pixels changes (fonts file, scripts flag); a stale cache looks like "my change does nothing".
- Typographic quotes in `font-family` silently fall back (V022).
