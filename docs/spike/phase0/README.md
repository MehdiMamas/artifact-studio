# Phase 0 spike: results

Plan: [docs/plans/local-claude-artifacts.md](../../plans/local-claude-artifacts.md), issue #100. Run on 2026-12-04.

Test page: 4 files (`index.html`, `style.css`, `app.js`, `logo.svg`), styled, with an image and a clicking button.

## Versions

- artifact-server 0.1.2, commit `5af28ac` (pushed 2026-09-24), cloned outside the repo, local mode, data in a scratch folder.
- Studio: the `studio` on PATH (built from the main checkout's `dist`, not this worktree). Canvas: a scratch private repo.
- Agents: Claude Code (current), Codex 0.172.0, Gemini CLI 0.72.0, Cursor Agent 2026.12.02.
- Config was per-invocation or scratch-folder only (`--mcp-config`, `-c mcp_servers.*`, scratch `.gemini/` and `.cursor/`). No user config was edited.

## Results

| Agent | Target | OK? | Seconds | Tool calls | Gaps |
|---|---|---|---|---|---|
| Claude Code | artifact-server | yes | 15 | 3 | Publish went through the CLI (`artifactserver publish <dir>`), then verified with MCP `artifact_get`. First try (23 s) failed on a bad scratch MCP config (path resolution), not on the server. |
| Codex | artifact-server | yes | 40 | 11 | Sandbox blocked the default profile folder; agent retried with a temp `ARTIFACT_SERVER_HOME`. 3 redundant `artifact_get` calls. |
| Gemini CLI | artifact-server | not run | 1 | 0 | Not signed in (exit 41, no auth method). |
| Cursor | artifact-server | not run | 0 | 0 | Not signed in (`Authentication required`). |
| Claude Code | Studio | partial | 33 | 10 | Page had to be inlined into one frame (CSS in `<style>`, logo as data URI). `app.js` dropped: `<script>` refused (V012) and no MCP write tool sets `scripts: true`. Page title not settable. `get_link` failed with NOT_PUSHED. |
| Codex | Studio | yes, by editing files outside the MCP | 91 (attempt 2) | 30 | Attempt 1 (17 s) failed: headless Codex refused every Studio MCP call (approval policy). Fixed with `default_tools_approval_mode="approve"`. Attempt 2 hand-edited `page.json` (`scripts: true`, title) and committed outside the MCP. Hit V012, V016, NOT_PUSHED, and a page id with spaces. 1.26M input tokens. |
| Gemini CLI | Studio | not run | 1 | 0 | Not signed in. |
| Cursor | Studio | not run | 0 | 0 | Not signed in. |

Transcripts (trimmed, scrubbed): `<agent>-<target>.md` in this folder.

## What the numbers say

- artifact-server takes a multi-file page in 15 to 40 s with 3 to 11 calls. Its MCP carries metadata only: bytes need a staged upload with a credential the stdio bridge hides, so agents use its CLI. It needs a skill to tell agents that.
- Studio today cannot take a multi-file page through its MCP. One agent lost the script, the other only finished by editing files by hand. This is the gap Phase 1 closes (apps kind, publish, list_files, read_file, `scripts` opt-in).
- Friction found that Phase 1 must also fix: no tool annotations (headless Codex needs approval mode set), no `scripts` or `title` parameter, no instructions sent to the agent, `get_link` blocked until pushed, strict slug ids.
- Neither tool has a page runtime (database, ask-an-agent, connectors). That is built either way.

## Not verified

- Gemini CLI and Cursor were never exercised on either target (not signed in; no sign-in attempted).
- The artifact-server page was not opened in a browser, only checked by `artifact_get` and a storage integrity check (4 blobs, 547 bytes).
- Studio ran from the main checkout's `dist`, not this branch's HEAD.
- One run per cell; times are single samples.

## Decision

**Confirm A: extend Studio.** The numbers do not demand a flip.

- B (run artifact-server beside Studio) works for publishing (15 to 40 s) but means two servers, two MCPs and two comment systems, and the runtime still has to be built on top of it.
- C (move to artifact-server) would drop Studio's review depth for no runtime gain.
- Studio's failures are all in the multi-file publish path and agent ergonomics, which is exactly the Phase 1 scope. Borrow artifact-server's ideas (isolated host per version, loopback-only owner, CLI-plus-skill for bytes), not its code.
