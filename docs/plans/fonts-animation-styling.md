# Plan: fonts, animation, advanced styling

Three gaps found while building the ACES canvas. Each part is one issue and one PR.

| Part | Issue | Status |
|---|---|---|
| 1. Fonts: no silent fallback | [#80](https://github.com/MehdiMamas/artifact-studio/issues/80) | merged ([#87](https://github.com/MehdiMamas/artifact-studio/pull/87)) |
| 2. Animation | [#81](https://github.com/MehdiMamas/artifact-studio/issues/81) | merged ([#91](https://github.com/MehdiMamas/artifact-studio/pull/91)) |
| 3. Advanced styling + states | [#82](https://github.com/MehdiMamas/artifact-studio/issues/82) | merged ([#93](https://github.com/MehdiMamas/artifact-studio/pull/93)) |

Checked this session on Playwright 1.65.1 / Chromium 159 with page JS off:
- `font-family:’Barlow Semi Condensed’` keeps the curly quotes as part of the name, so the browser silently uses Barlow.
- `document.getAnimations()` → `pause()` → `currentTime = t` seeks CSS animations.
- `CSS.forcePseudoState` forces `:hover`.

## 1. Fonts: no silent fallback

**Why it slipped through:** the render did flag it (D006), but `validate_artifact` only runs static checks, so the warning never appeared where you look.

- **V022 (static, error):** a non-ASCII quote (`‘ ’ “ ”` …) inside a `font-family`. The message names the frame, the line and the fixed value.
- **D017 "unresolved font" (render, error):** the declared first family differs from the font actually used. The message names the frame, the selector, and declared vs used.
- **`validate` waits for renders:** `validate_artifact` and `studio validate --render` include the font render errors, so a missing `@font-face` fails validation.
- **Font kit:** `artifact.json` can set `"fonts": "shared/fonts.css"`, and the renderer then links it into every frame. Per-frame `<link>` keeps working.
- **Tests:** a curly-quote frame and a missing-face frame both fail `validate_artifact`. A kit frame renders its font with no per-frame link.

## 2. Animation

- **Snapshot times:** a frame can carry `data-anim-times="0,300,1200"` (ms, max 8 values).
  - The renderer pauses every animation and seeks it to each time, then takes a screenshot.
  - The first time is the main PNG, so frames without the attribute render exactly as today.
- **Variants:** each extra time is stored as a variant (`t=300`). Compare and `compare_commits` / `get_frame_diff` diff variant by variant.
- **Viewer:**
  - **Play** swaps the PNG for a sandboxed live iframe: no scripts, same CSP.
  - **Pause** goes back to the PNG.
  - **Scrubber** steps through the declared times.
  - **Reduced motion** shows a `motion=reduce` variant rendered with `prefers-reduced-motion: reduce`.
- **Not doing:**
  - The Playwright clock: it only fakes JS timers, not CSS animations.
  - JS limited to Web Animations: CSP can't enforce an API allowlist. The default stays no JS.
  - Free-seek scrubber: it would need script inside the frame.
- **Test:** a keyframe fixture gives byte-identical PNGs at each declared time across runs.

## 3. Advanced styling

- **Gallery fixture, pixel-tested:** one frame each for container queries, `:has()`, `backdrop-filter`, masks, `clip-path`, `color-mix()`, `@layer`, nesting, view-transition names, and `prefers-color-scheme`.
  - View-transition names are static only: nothing can start a transition without JS.
- **States:** `data-states="hover:.btn,focus:#email,scheme:dark"`.
  - Each state is forced through CDP (`emulateMedia` for dark mode) and captured as a variant.
  - Same store, compare and viewer as part 2.
- **Docs:** a README table "What frames can use" (supported / static only / blocked), plus the same in the studio-blueprint skill.

## Done when

- Each issue has a merged PR with green tests.
- README and the skill are updated.
- `studio validate --render ~/studio-hub/aces` shows no font errors.
