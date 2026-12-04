# Hosted server (`studio server`)

## What exists
Server mode (`src/server/github/`: GitHub App sign-in `app.ts`, sessions and agent tokens `tokens.ts`, per-request access checks `viewer.ts`, webhooks `webhook.ts`, config `config.ts`) over bare mirrors (`core/git/mirror.ts`). Every "no such repo / not allowed" answer is the same 404. Frames render with JavaScript off. Deploy files: `Dockerfile`, `compose*.yaml`, `deploy/`.

## How a user reaches it
`studio server --port <N> --data <dir>` behind a proxy, or `docker compose up -d --wait` per `deploy/README.md`.

## How to test it
- `npx vitest run test/hub-origin.test.ts test/viewer.test.ts test/frames-security.test.ts test/frames-origin.test.ts test/github.test.ts`.
- By hand: `node scripts/hosted.ts` starts a hosted server on a fake GitHub (alice, bob, carol personas); `scripts/e10.ts` drives it in a browser.

## What usually breaks
- Never use a real GitHub App secret in a check; the fake GitHub covers it.
- Origin and CSP rules: frames come from a separate origin; a change to the headers needs `frames-security.test.ts`.
- `/healthz` is the liveness check; compose waits on it.
