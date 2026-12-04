# MCP server

## What exists
`studio mcp <path>` over stdio (`src/mcp/server.ts` read tools, `src/mcp/write.ts` write tools). Read: `list_projects`, `list_commits`, `list_tags`, `list_frames`, `search_frames`, `get_frame_source`, `get_frame_screenshot`, `inspect_elements`, `get_diagnostics`, `validate_artifact`, `compare_commits`, `get_frame_diff`, `list_review_comments`, `get_link`, `export_page`. Write (not with `--read-only`): `create_frame`, `update_frame`, `commit_version`, `add_review_comment`, `resolve_review_comment`.

## How a user reaches it
Agent config in [docs/agents.md](../../../../docs/agents.md) (Claude Code, Codex, Gemini CLI, Cursor).

## How to test it
- `npx vitest run test/mcp.test.ts test/mcp-write.test.ts test/mcp-remote.test.ts` (in-memory transport; `mcp.test.ts` is the template for a scripted tool session).
- By hand over stdio: serve a fixture on your port, then call tools with the `Client` from `@modelcontextprotocol/client` (see `test/mcp.test.ts`), starting `node dist/cli/index.js mcp <repo> --port <your-port>`.

## What usually breaks
- With no `--port`, `mcp` targets 7420 and forwards to the owner's running instance. Always pass your own port.
- stdout is the protocol; anything else printed there breaks the client. Logs go to stderr.
- Tool errors carry a code and a hint (`FRAME_NOT_FOUND` suggests the closest ids). Tool inputs are strict: unknown keys are refused.
- A server that "failed to connect (CONNECT_TIMEOUT)" is usually a first-run build via `npx github:` (about a minute).
