# Studio feature map

One file per area. Each answers: what exists, how a user reaches it, how to test it, what usually breaks. Open only the file for the change under test. Launch and proof rules are in [../SKILL.md](../SKILL.md).

Baseline: `npm run build` is fresh, your own server runs on a spare port with `--data` in a temp dir, the fixture repo comes from `node test/fixtures/build-repo.ts <empty-dir>` (tags c1..c10, artifact `fixture`, page `p1`).

## Full sweep order

1. [format-validate](format-validate.md): the artifact format and its V-codes.
2. [render](render.md): Chromium and PlantUML renders, D-codes, fonts, states, animation, scripts.
3. [cli](cli.md): the `studio` command.
4. [viewer-canvas](viewer-canvas.md): canvas, frame list, inspector, arrows, levels.
5. [versions-compare](versions-compare.md): version picker, history, topics, compare.
6. [reviews](reviews.md): comments, approvals, stale rule.
7. [mcp](mcp.md): the MCP tools.
8. [export](export.md): PDF, zip, PPTX.
9. [canvases-hub](canvases-hub.md): hub, GitHub sync, people, offload, migrate.
10. [hosted-server](hosted-server.md): `studio server`, GitHub App sign-in, Docker.
11. [store-jobs](store-jobs.md): content store, SQLite, job queue, gc, disk limits.
12. [blueprint-plugin](blueprint-plugin.md): the studio-blueprint skill, its gate and the product's own blueprint.

Run `npm test` last for the whole suite.
