# Canvases, hub, GitHub sync, people

## What exists
A hub is a folder of canvas repos (`<you>/<name>-canvas`). `src/server/canvases.ts`: list (GitHub topic `studio-canvas` joined with local folders), open (clone), pin, sync, relink, push watcher ("queued" offline, "rejected" never retried). `offload.ts`: unused canvases removed when nothing is lost. `src/core/git/` (`repo.ts`, `people.ts`, `migrate.ts`, `mirror.ts`) wraps `gh`/`git`. Viewer: home list, People, invitations (`canvases.tsx`, `people.tsx`).

## How a user reaches it
`studio serve ~/studio-hub` then the home page; `studio new`, `invite`, `people`, `join`, `migrate`.

## How to test it
- `npx vitest run test/canvases.test.ts test/offload.test.ts test/people.test.ts test/migrate.test.ts test/github.test.ts` (use local bare repos and a fake `gh`; no network).
- Do not run `gh`-writing commands (`invite`, `new`, `migrate --apply`) against the real account in a check.

## What usually breaks
- Needs `gh auth login`; the first screen names the exact command when a tool is missing.
- Personal repos support only the `editor` role.
- Offload must never remove a canvas with unpushed commits.
- Tokens are never stored by Studio and never placed in URLs (`token-argv.test.ts`).
