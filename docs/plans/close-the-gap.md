# Plan: close the gap with Claude artifacts, for every agent, with invites

Goal: everything a Claude artifact can do, Studio does too, keeping what Studio already does better (git versions, diffs, pinned reviews, validation, offline). Gap table: [../gap-claude-artifacts.md](../gap-claude-artifacts.md).

## What JavaScript in pages gives us

- **Interactive frames.** Working prototypes (tabs, forms, menus), calculators, games, "playable flow" frames that actually click through, charts that hover.
- **Live data.** Dashboards that fetch, plus storage per viewer or shared: polls, checklists, trackers.
- **Ask Claude from a page,** for example a "rewrite this" button.
- **Every type below** (Slides, Docs, Sheets, Whiteboard) is a JS app. Without JS, none of them can exist.

**The risk:** frame JS runs code from whoever wrote the canvas, and today's renders are deterministic only because there is no JS.

**My take:** do it, as an opt-in with two hard rules.

1. **Isolation.** JS frames run in `<iframe sandbox="allow-scripts">` (never with `allow-same-origin`), served from a separate origin such as `frames.<host>`, never the app's origin. They talk to Studio only through `postMessage`. This is the standard usercontent-domain pattern ([web.dev](https://web.dev/articles/sandboxed-iframes), [Google security blog](https://security.googleblog.com/2023/04/securely-hosting-user-data-in-modern.html)).
2. **Determinism.** The snapshot renders with Playwright's clock installed and paused. It fakes `Date`, timers and `requestAnimationFrame` ([playwright.dev/docs/clock](https://playwright.dev/docs/clock)), so the PNG is stable and diffs still work.

Frames with no opt-in stay exactly as today: no JS, same CSP, same renderKey.

## Phases

Each phase is its own issue, and each issue is one PR or more.

| # | Phase | What ships | Builds on |
|---|---|---|---|
| 0 | Done | fonts [#80](https://github.com/MehdiMamas/artifact-studio/issues/80), animation [#81](https://github.com/MehdiMamas/artifact-studio/issues/81), states [#82](https://github.com/MehdiMamas/artifact-studio/issues/82) | — |
| 1 | **JS frames** ([#92](https://github.com/MehdiMamas/artifact-studio/issues/92), merged [#94](https://github.com/MehdiMamas/artifact-studio/pull/94)) | `"scripts": true` per frame or artifact. Sandboxed iframe on a separate origin. Paused-clock snapshots. Validation: no network unless the frame declares it. | #81 live iframe |
| 2 | **Bridge (capabilities)** | `postMessage` API, `studio.*` (like `window.claude.*`): storage (per viewer and shared, in Studio's SQLite), viewer identity (GitHub sign-in), file upload and download, ask Claude (local `claude -p` or an API key), connectors later. | 1 |
| 3 | **Export** (merged [#90](https://github.com/MehdiMamas/artifact-studio/pull/90)) | PDF of a page or canvas (Playwright `page.pdf`, already installed). PNG zip. `.pptx` from slide frames via PptxGenJS (widely used). Markdown and `.docx` for Docs. `.xlsx` for Sheets via SheetJS. | — |
| 4 | **Types** | Ready-made frame kinds, each a JS app plus a data file in git: **Slides** (present mode), **Docs** (Markdown/MDX), **Sheets**, **Data** (charts from JSON/CSV), **Whiteboard** (blocks, arrows, sticky notes), **Design System** (tokens.css, components, extends the #80 font kit). Before building each type, check for an existing open-source editor to reuse (e.g. Excalidraw for the whiteboard). | 1-3 |
| 5 | **Edit in place and co-edit** | Edit Docs, Sheets and Whiteboard in the viewer. Saves become git commits. Live co-editing with cursors through Yjs, the standard CRDT library. | 4 |
| 6 | **Invites and sharing** (merged [#88](https://github.com/MehdiMamas/artifact-studio/pull/88)) | Same model as Agent Sync. The canvas hub is a GitHub repo, so to invite someone you add their GitHub login and GitHub sends the invitation. They accept in Studio and the hub clones. Roles: viewer, commenter, editor. Share link for one canvas through the hosted Docker Studio (GitHub sign-in already exists). | — |
| 7 | **Every agent** (merged [#89](https://github.com/MehdiMamas/artifact-studio/pull/89)) | npm package `npx artifact-studio` (serve, validate, mcp). One MCP server for Claude Code, Codex, Gemini CLI and Cursor, with write tools added: create frame, publish, comment. An `AGENTS.md` skill so any agent knows the format. | 1-6 tools |

Phases 3, 6 and 7 don't depend on JS, so they can run in parallel with 1-2.

## Not doing

- JS on by default. The default stays no-JS: safe, deterministic, and cheap to render.
- Our own CRDT, editor or export engine. We use Yjs, PptxGenJS, SheetJS and existing editors.

## Done when

- Every row of the gap table is ✅ or listed as not doing.
- Each phase has a merged PR with green tests.
- A second GitHub account accepts an invite and comments.
- Codex adds the MCP server and publishes a frame.
