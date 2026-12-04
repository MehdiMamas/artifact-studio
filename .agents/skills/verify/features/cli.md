# The `studio` command

## What exists
`src/cli/index.ts` (binary `studio` / `artifact-studio`, built to `dist/cli/index.js`): `validate`, `render`, `export`, `fixture`, `gc`, `backup`, `serve`, `new`, `invite`, `people`, `join`, `migrate`, `mcp`, `server`. The usage string at the top of the file is canonical.

## How a user reaches it
`npm run studio -- <cmd>` from a checkout (no build needed except for the viewer), `node dist/cli/index.js <cmd>` after `npm run build`, `npx --yes github:MehdiMamas/artifact-studio <cmd>`.

## How to test it
- `npx vitest run test/scripts.test.ts test/fixture.test.ts test/repo.test.ts test/migrate.test.ts test/people.test.ts`.
- By hand: `node dist/cli/index.js validate test/fixtures/valid; echo $?` (0), `node dist/cli/index.js nope; echo $?` prints usage, non-zero.
- `serve`: start on a spare port and `curl localhost:<port>/healthz`.

## What usually breaks
- `serve`/`mcp` default to port 7420, which is the owner's running instance: always pass `--port` and `--data` in tests.
- Data folder defaults to `~/.artifact-studio/<dir>-<hash>`; pass `--data` to stay out of it.
- `studio mcp` forwards to a serve already holding the port instead of listening itself.
- `migrate` is a dry run unless `--apply`; never run `--apply` in a check.
