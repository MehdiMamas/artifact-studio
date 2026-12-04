# Claude artifacts vs Artifact Studio: the gap

Checked 2026-12-03. Claude artifacts: the Artifact tool spec in this session, plus its live type list (7 types). Studio: this repo at `83eefec`.

✅ = has it · ⚠️ = partly · ❌ = missing

| Capability | Claude artifact | Studio | Gap |
|---|---|---|---|
| **Making content** | | | |
| Ready-made types (Slides, Docs, Sheets, Data dashboard, Design, Design System, Whiteboard) | ✅ 7 types | ❌ frames only (HTML/SVG/PlantUML) | **big** |
| Design systems (tokens, components, default per user) | ✅ | ⚠️ font kit coming (#80), no tokens/components | big |
| Edit in the page (Docs, Sheets, Whiteboard: live cursors, co-editing) | ✅ | ❌ read-only viewer; edits are git commits | **big** |
| **Running the page** | | | |
| JavaScript in the page | ✅ | ❌ `script-src 'none'` on purpose | by design |
| Animation | ✅ (live page) | ⚠️ coming (#81): play + snapshot times | closing |
| Hover/focus states | ✅ (live page) | ⚠️ coming (#82): forced-state captures | closing |
| Runtime capabilities: live data, ask Claude, storage, uploads, downloads, camera/mic/location, viewer identity | ✅ `window.claude.*` | ❌ | big (needs JS) |
| Database per page (ArtifactData) | ✅ | ❌ | big (needs JS) |
| **Exporting** | | | |
| Export to .pptx / PDF / .docx / .xlsx / Markdown / Google Docs | ✅ per type | ❌ PNG per frame only | **medium** |
| **Sharing** | | | |
| Share link / publish to web | ✅ | ⚠️ Studio link on your machine/tailnet; Docker self-host with GitHub sign-in | medium |
| Shared-with-me list, edit access for others | ✅ | ⚠️ GitHub repo access decides it | small |
| Pin to sidebar, gallery cards | ✅ | ⚠️ canvas list, no pins | small |
| Upload assets (images, fonts, video) | ✅ asset store, up to 15 MB | ✅ files in the git repo | — |
| **Studio's lead (Claude artifacts don't have these)** | | | |
| Versions | ⚠️ publish history | ✅ git commits + tags per version | Studio ahead |
| Compare two versions (pixel + source diff, frame classes) | ❌ | ✅ `compare_commits`, compare view | Studio ahead |
| Review comments pinned to a frame, stale when it changes, approve/request changes | ⚠️ comments, no pinning or approval | ✅ | Studio ahead |
| Validation + render diagnostics (V/D codes) | ❌ | ✅ | Studio ahead |
| Inspect elements (DOM path, style, a11y, source line) | ❌ | ✅ `inspect_elements` | Studio ahead |
| Many-frame canvas, zoom, arrows between frames | ⚠️ Design/Whiteboard types | ✅ | Studio ahead |
| Runs offline, nothing uploaded | ❌ cloud only | ✅ | Studio ahead |
| Costs | your Claude plan | free, your machine | — |

## The gap, in one line each

1. **No ready-made types.** Studio has no slides, docs, sheets, dashboard or whiteboard; everything is a hand-built frame.
2. **No interactivity.** No JS, so no live data, forms, storage or ask-Claude. This is deliberate (safe, deterministic renders). #81 and #82 cover animation and states without JS.
3. **No in-page editing or co-editing.** Every change is a git commit.
4. **No document exports.** Only PNGs, no .pptx, PDF or .docx.
5. **No design-system type.** Only the coming font kit.

Studio leads on versioned review: diffs, pinned review comments, validation, inspect, offline.

## Worth closing (cheapest first)

- **PDF export** of a page or canvas. Playwright `page.pdf()` is already installed, so no new dependency.
- **Design tokens.** Grow the #80 font kit into a shared `tokens.css` (colours, spacing).
- **Slides mode.** Page through frames full-screen in the viewer; export to PDF with the item above.
- **Not worth chasing:** in-page JS, the runtime capabilities, and co-editing. They break the no-JS, git-is-truth design. Use a Claude artifact for those and keep Studio for review.
