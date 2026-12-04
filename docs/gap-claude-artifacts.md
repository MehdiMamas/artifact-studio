# Claude artifacts vs Artifact Studio: the gap

Checked 2026-12-04, after the Phase 0 spike ([results](spike/phase0/README.md)). Studio v0.2.0. Plan: [local-claude-artifacts](plans/local-claude-artifacts.md).

Status: **have** = works today · **build** = to build · **reuse** = use an existing library. "Seen" = observed in the spike.

| Capability (parity map) | Studio today | Status |
|---|---|---|
| Publish one HTML page | `create_frame` + `commit_version` work; seen. Needs a title parameter and a link that works before push (NOT_PUSHED) | build (frames have it) |
| Multi-file sites, images | Not through MCP. Seen: Claude inlined everything, Codex hand-edited files | **build** (apps kind, `list_files`, `read_file`) |
| JavaScript in the page | Shipped (#94), sandboxed iframe, but `scripts: true` is not settable by any MCP write tool (V012 seen) | have, expose in MCP |
| Edit by replacement with `base_version` | `update_frame` only, no conflict check | build |
| Read, list, get | have | have |
| Versions and history | git commits and tags, seen | have |
| Comments: read, reply, resolve | pinned review comments, resolve | have, reply is small |
| Sharing | owner on loopback; users by GitHub invite (#88); public = ask first | have / build |
| Exports | PDF and other exports (#90) | have / reuse |
| Per-app database, rules, profiles | none | build |
| Data kept between visits | none | build |
| Uploads and downloads from the page | none | build |
| Ask Claude from the page | none | build |
| Connectors from the page | none | build |
| Viewer identity | GitHub sign-in or owner | have |
| Types (slides, doc, sheet, dashboard, whiteboard, design system) | none | reuse + build |
| Assets | files in the repo; shared kit (#50) | build |
| Pin, watch | none | build (small) |
| Delete | none via MCP | build (small) |
| Icon and favicon | none | build (small) |
| Desktop install | none | reuse (PWA) |
| Live co-editing | none | reuse (Yjs, last) |
| Runtime contract version | none | build |
| Guide for agents | MCP sent no instructions to the agent (seen) | build (one SKILL.md) |
| MCP for every agent | shipped (#89). Seen: Claude and Codex connect; Codex headless needs approval mode set. Gemini and Cursor not tested | have, harden |

## Where Studio leads

Pixel and source compare, pinned review comments with approve/request changes, validation codes, inspect, offline use.

## What artifact-server showed (reference, not a dependency)

Multi-file publish in 15 to 40 s via its CLI; MCP carries metadata only. No runtime, so the build rows above are needed either way. Decision: extend Studio (see the Phase 0 README).
