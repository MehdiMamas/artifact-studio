# Agents

## Using Studio from an agent

Connect your agent to the Studio MCP server (`studio mcp <path>`) and follow [docs/agents.md](docs/agents.md): install snippets for Claude Code, Codex CLI, Gemini CLI and Cursor, the artifact format and the tool flow (`create_frame`, `update_frame`, `commit_version`, `add_review_comment`, `resolve_review_comment`).

## Verifying a change

Before saying a change works, follow [.agents/skills/verify/SKILL.md](.agents/skills/verify/SKILL.md): how to build, launch your own viewer on a spare port, drive the CLI/viewer/MCP, and what proof to show; per-area notes are in `.agents/skills/verify/features/`. Claude Code, Codex and Cursor all read this file; for Claude Code the skill is also linked at `.claude/skills/verify`.
