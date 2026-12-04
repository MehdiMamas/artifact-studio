# Plan: Studio becomes local Claude artifacts, for every agent, no limits

Status: **parked** (owner scope call, 2026-12-04). Phases 0 and 1 are merged (#103, #105). Phases 2–9 are parked: Studio stays a product for canvases and review, and no new features start until the owner reopens this plan. The phase 2 draft (#109) is kept as is, not merged.
Supersedes the open phases of [close-the-gap.md](close-the-gap.md) (#83); the phases already merged there stay.

## Goal

Anything a claude.ai artifact can do, Studio does on my own machine:
- with any agent (Claude Code, Codex, Cursor, Gemini CLI);
- with no caps from a plan or a vendor (size, count, storage, which agent, which model);
- keeping what Studio already does better: git versions, pixel diffs, pinned reviews, validation, offline use, zero cost.

"Done" is a parity test, not a feeling. Every tool the claude.ai artifacts MCP offers has a Studio equivalent, and an automated suite proves each one works from all four agents.

## Where we are (checked 2026-12-04)

- **Studio** v0.2.0 has frames (HTML, SVG, PlantUML) rendered by Chromium, a canvas per git repo, versions as commits and tags, compare, pinned review comments, and inspect.
  - Its MCP server has 18 tools: list, search, source, screenshot, inspect, diagnostics, validate, compare, diff, comments, link, export, create, update, commit, comment, resolve.
  - Already merged from close-the-gap: JS frames in a sandboxed iframe (#94), PDF and other exports (#90), invites (#88), and the MCP for every agent (#89).
- **Still missing:**
  - the bridge (`studio.*`: storage, database, uploads, ask an agent, connectors)
  - ready-made types (slides, docs, sheets, dashboards, whiteboard, design system)
  - editing in place and co-editing
  - standalone multi-file apps (today everything is a frame on a canvas)
  - desktop install
  - importing my claude.ai artifacts
- The [gap table](../gap-claude-artifacts.md) is stale: it still says "no JS". Phase 0 rewrites it.

## Use what's already made: the open-source options

| Project | What it is | Health (checked 2026-12-04) | Fit |
|---|---|---|---|
| [plannotator/artifact-server](https://github.com/plannotator/artifact-server) | "Open source alternative to Claude artifacts" | 326★, 49 forks, MIT or Apache-2.0, pushed 2026-11-23 | Publish (single file or a whole site), versions, diff, restore, visibility, tags, comments, MCP with 19 tools, a CLI, and an Agent Skill for Claude, Codex, Cursor, Copilot and others. Local mode uses SQLite and disk, with owner access from loopback only. Untrusted content is served from isolated version hosts. **No** page runtime: no database, no ask-an-agent, no connectors. |
| [emaxe/open-artifacts](https://github.com/emaxe/open-artifacts) | Self-hosted artifact hosting | 4★, MIT, pushed 2026-10-19 | Too small to depend on. |
| Studio (mine) | Canvas, review and render engine | 141 commits, MIT | Ahead on review, diffs and validation. Behind on standalone apps and runtime. |

Neither project has the runtime (database, ask an agent, connectors). That part gets built whichever way we go.

### Decision 1: what hosts the live apps?

- **A) Extend Studio itself (recommended).** Studio gains an "app" kind next to "canvas": multi-file, its own sandboxed origin, and the `studio.*` bridge. We copy artifact-server's *ideas* (isolated host per version, loopback-only owner access, its MCP tool shapes), not its code.
  - Why: it's one app, one MCP and one home. Studio already has the sandboxed iframe, sign-in, versions, comments and exports, so the remaining gap is the runtime, which neither project has.
  - Cost: we keep owning the hosting code.
- **B) Run artifact-server beside Studio.**
  - Live apps go to artifact-server; Studio stays for canvases.
  - The runtime is built as a sidecar, or as PRs to artifact-server.
  - Upside: community updates for hosting.
  - Downside: two servers, two MCPs, two comment systems, two homes; the runtime has to fit someone else's design.
- **C) Move everything to artifact-server.**
  - Downside: loses Studio's review lead (pixel diffs, pinned comments, validation, inspect) unless it's ported.

Phase 0 proves the choice with a short spike before any build.

## The parity map

Every claude.ai artifact feature gets a local equivalent. Status values: **have**, **build**, or **reuse** (an existing library).

| claude.ai feature | Studio equivalent | Status |
|---|---|---|
| Publish one HTML page (`publish_version`) | `publish` tool: a new app or a new version | build (frames have it) |
| Multi-file sites, images (`publish_files`, `list_files`, `read_file`, `copy_file`) | App kind: a folder in the canvas repo, served as a site | build |
| Small edit by replacement, with a conflict check (`edit_version` + `base_version`) | `edit` tool: string replacement on the live version, rejected when `base_version` isn't the tip (git makes this cheap) | build |
| Read, list, get (`read_artifact`, `list_artifacts`, `get_artifact`) | have, plus apps | have |
| Versions and history | git commits and tags | have |
| Comments: read, reply, resolve | pinned review comments, plus reply threads | have, reply is small |
| Sharing: owner, users, org, public | owner only on loopback; users by GitHub invite (#88); group over the tailnet; **public = ask first** (Funnel, #48) | have / build |
| Per-artifact database (`db_get`, `db_list`, `db_query`, `db_write`, `db_str_replace`, rules, profiles, usage, whoami) | SQLite file per app. Page: `studio.db.*`. Agents: the same verbs over MCP. Rules: a JSON file per app (who can read or write which collection, owner vs viewer), checked on the server. | build |
| Data kept between visits | `studio.storage` (per viewer and shared), on top of the database | build |
| Uploads and downloads from the page | `studio.files.upload/download` into the app's storage | build |
| Ask Claude from the page | `studio.ask(prompt)`, run by the agent picked per app: `claude -p`, `codex exec`, `gemini -p` or `cursor-agent -p`, with the user's own sign-in. No key in the page. Rate limit and daily budget per app. | build |
| Connectors from the page (`declare_capabilities`, `describe_capabilities`) | `studio.mcp.call(server, tool, args)`. The app's manifest declares which MCP tools it uses; the owner approves once per app; every call is logged. | build |
| Viewer identity | GitHub sign-in (hosted) or "owner" (loopback) | have |
| Types (`list_types`, `describe_type`, `create_from_type`) | templates plus a SKILL.md each (below) | reuse + build |
| Assets (`upload_asset`, `list_assets`, `read_asset`, `copy_asset`, `delete_asset`) | a shared asset kit in the hub (#50), plus per-app files | build |
| Pin, watch | pin on the home page; watch = notify on new comments | build (small) |
| Delete | delete = archive (git keeps it); a hard delete asks first | build (small) |
| Icon and favicon | in the app manifest | build (small) |
| Install as a desktop app (menu bar or tray, hotkeys, local files) | PWA install (standard: Chrome, Edge, Safari "Add to Dock"). A tray or hotkeys only if PWA falls short; then Tauri. | reuse |
| Live collaborative documents | Yjs, the standard CRDT library | reuse (last phase) |
| Export: PDF, pptx, docx, xlsx, Markdown | Playwright PDF (have), PptxGenJS, SheetJS, pandoc | have / reuse |
| Runtime contract versions | `studio.version` plus a semver'd bridge; old apps keep working | build |
| Guide for agents (`guide` topics) | one Agent Skill `studio` (SKILL.md) that every agent loads, synced by Agent Sync / rulesync | build |

**No limits** means: no caps on size, count or storage beyond the disk; any JS library; any agent and model; network from a page when the app declares it. The only limits left are safety ones (below), and those can't be turned off by a page.

## Types: templates, not features

Each type is a starter folder, plus a SKILL.md telling any agent how to build and edit it, on a widely used library. Before each one, check for a maintained open-source editor first.

| Type | Built on | Export |
|---|---|---|
| Slides | reveal.js (or Slidev): present mode | PDF, pptx |
| Doc | Markdown/MDX rendered; editing with a standard editor (TipTap or Milkdown) | PDF, docx, md |
| Sheet | a maintained grid (Univer or similar), data in CSV/JSON | xlsx, csv |
| Dashboard | Observable Plot or Chart.js over JSON/CSV/db | PDF, PNG |
| Whiteboard | Excalidraw (MIT) | PNG, SVG |
| Design system | tokens.css plus components, growing from the font kit (#80) | — |
| Design / prototype | today's canvas frames | PNG, PDF |

## Security (applies to everything above)

- **Bound to 127.0.0.1.** Other machines reach it only over the tailnet when I ask. Public only on an explicit yes (the ask-first rule).
- **An isolated origin per app.** `<app>.apps.localhost:7420`, since browsers resolve `*.localhost` to loopback. The page never shares an origin with Studio's API, its cookies or its MCP.
- **Pages reach the host only through the bridge.** `postMessage` with a per-app capability token. Each capability (db, files, ask, mcp, network) is declared in the manifest and approved once. Anything undeclared is refused and logged.
- **No secrets in pages.** Agent sign-ins and MCP credentials stay in the host process. A page sees results, never keys.
- **Cost guard on `studio.ask`.** Rate limit plus a daily budget per app. A loop in a page can't burn my plan.
- **Untrusted HTML imported from anywhere** runs in the same sandbox, with no capabilities until I approve them.

## Phases

One approval for the whole plan, then build to the end; each phase is gated by its own proof. Stops only for money, public, delete, secrets or a taste call.

| # | Phase | What ships | Proof |
|---|---|---|---|
| 0 | **Spike and decide** | Run artifact-server locally; publish the same multi-file page from Claude, Codex, Cursor and Gemini into both it and Studio; time it and list gaps. Rewrite the gap table. Confirm or flip Decision 1. | The gap table at a commit; four agent transcripts; the decision written down with numbers |
| 1 | **Apps and publishing** | App kind (multi-file site, isolated origin), MCP `publish` / `edit` (with `base_version`) / `list_files` / `read_file` / `delete` (archive), icon, home lists apps beside canvases | Conformance tests for each tool; a two-agent race on one app gets a conflict, not an overwrite |
| 2 | **Bridge v1: data** (parked) | `studio.storage`, `studio.db` (SQLite per app, plus rules), `studio.files`; the same database verbs over MCP | A todo app keeps data across reloads and restarts; an agent reads and writes the same rows over MCP; a rule denies a viewer's write |
| 3 | **Bridge v2: ask and connectors** | `studio.ask` (choose the agent per app), `studio.mcp.call` with a manifest, approval and log | One page with "ask" and "call a tool" buttons works with Claude and with Codex as the backend; an undeclared call is refused; the budget stops a loop |
| 4 | **Types** | Templates and skills for slides, doc, sheet, dashboard, whiteboard, design system; exports | An agent creates each type from a one-line ask; each exports; screenshots in the PR |
| 5 | **Studio review for apps** | Paused-clock snapshots, compare and pinned comments work on apps as on frames | Compare two versions of an app and see the pixel diff; a pinned comment goes stale after an edit |
| 6 | **Bring my claude.ai artifacts home** | Importer: claude.ai artifact → Studio app (pages, files, database rows where readable), keeping titles and versions as commits | My existing artifacts open locally and look the same (screenshot diff); nothing deleted on claude.ai |
| 7 | **Desktop and co-edit** | PWA install per app; Yjs co-editing for Doc, Sheet and Whiteboard | Install an app to the Dock and open it offline; two windows edit one doc live |
| 9 | **GitHub as the canvas library** | Connect GitHub (the `gh` sign-in already on the machine): home lists every canvas and app repo on GitHub, local or not. **Load** clones one on demand; **Offload** removes the local copy of one not used lately, after checking everything is pushed (its database dumped and committed first). Studio suggests offloading what hasn't been opened in N days; the owner confirms. | Offload a canvas, see it listed as "on GitHub", load it on another machine and it opens the same (screenshot diff, same database rows) |
| 8 | **Every agent knows it** | The `studio` SKILL.md and MCP config shipped through Agent Sync / rulesync to all four agents on every machine | In a fresh session on each agent, "make me a dashboard of X" lands in Studio without being told how |

- Phases 1 and 2 come first.
- 3, 4 and 6 can run in parallel after 2.
- 5 follows 1.
- 9 can start after 1.
- 7 and 8 come last.

Blueprint v2 ([blueprint-v2.md](blueprint-v2.md), #101) runs on top of phases 1, 2 and 5: its prototypes are Studio apps.

## Edge cases

- **Studio isn't running** when an agent calls the MCP: the MCP starts it, or reuses the running instance (#47), and never takes a second port.
- **Two agents edit one app:** `base_version` rejects the second; it re-reads and retries.
- **A page hangs** (an infinite loop or memory blow-up): it's in its own sandbox process, so Studio and other apps keep working, and the snapshot times out with a diagnostic.
- **A page asks an agent in a loop:** the budget stops it and logs it, and the owner sees it on the home page.
- **The agent CLI behind `studio.ask` isn't signed in, or isn't installed:** a clear error in the page, naming which CLI is missing; no fallback to a paid API key without an ask.
- **Which machine hosts:** each machine runs its own Studio over its own hub. Apps sync through their git repos. Database files are per machine (Decision 2B); an app's data moves between machines only as a dump committed to its repo (phase 9).
- **An imported claude.ai artifact uses `window.claude.*`:** a shim maps it onto `studio.*`, so it runs unchanged where the call has an equivalent; unsupported calls show what's missing.
- **Big files:** they're stored outside git (Git LFS or a plain store folder) above a size line, so the canvas repo stays small.
- **Offload with unpushed work:** refused, naming what isn't pushed; nothing is removed until GitHub has it all.
- **Load while offline:** the canvas shows as "on GitHub, not on this machine"; load waits for the network.
- **Same app edited on two machines** (separate databases): code merges through git; if both machines changed the data, the newer dump is kept and the other is saved beside it, never dropped.
- **Offline:** everything except `studio.ask` and network-declared apps works.

## Decisions (owner, 2026-12-04)

1. Hosting: **A)** extend Studio.
2. Data across machines: **B)** each machine has its own database, and **GitHub is the canvas library** (owner's words: "use github repos for canvases and stuff, so we should be able to offload things that arent being used, and be able to connect github to see all canvases in github that u can load"). See phase 9.
3. Default agent behind `studio.ask`: **A)** the agent that created the app.

## Not doing

- Our own CRDT, editor, grid, chart or export engine. We use Yjs, Excalidraw, reveal.js, PptxGenJS, SheetJS, pandoc, and a maintained grid.
- JS on by default for canvas frames: frames stay no-JS unless they opt in. Apps are JS by nature.
- Deleting or changing anything on claude.ai.
- A public host by default.

## Sources

- [plannotator/artifact-server](https://github.com/plannotator/artifact-server): README, MCP guide, and security model (isolated version hosts, loopback owner access).
- [emaxe/open-artifacts](https://github.com/emaxe/open-artifacts).
- [Sandboxed iframes (web.dev)](https://web.dev/articles/sandboxed-iframes), [Securely hosting user data (Google)](https://security.googleblog.com/2023/04/securely-hosting-user-data-in-modern.html).
- [Playwright clock](https://playwright.dev/docs/clock), [Yjs](https://github.com/yjs/yjs), [Excalidraw](https://github.com/excalidraw/excalidraw).
- The claude.ai artifacts MCP tool list, as exposed in this session.
