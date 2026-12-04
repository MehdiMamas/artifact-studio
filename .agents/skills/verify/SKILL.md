---
name: verify
description: "Build, launch and drive Artifact Studio (the `studio` CLI, the viewer server, the MCP server) to prove a change works, with test output and screenshots. Use before saying a change is done, or when asked to run, screenshot or check the app."
---

# Verify Artifact Studio

Studio validates and renders versioned design artifacts kept in a git repo, serves a viewer, and exposes the same data over MCP. Proof is evidence from the running thing: test output plus a screenshot of the viewer, not "it compiles".

Shape follows [poteto/verification-skill-example](https://github.com/poteto/verification-skill-example): this file says how to launch, drive and prove; one file per feature area in [features/](features/README.md) says what exists, how a user reaches it, how to test it and what usually breaks.

The commands here are bash (macOS, Linux, Git Bash on Windows).

## Setup (once)

Needs Node 24+, git, a Java runtime (PlantUML frames) and Playwright's Chromium.

```bash
npm ci
npx playwright@1.65.1 install chromium   # skip if ~/Library/Caches/ms-playwright (or ~/.cache/ms-playwright) has chromium
npm run build                            # vite (dist/web) + tsc (dist/cli); rerun after EVERY src/ change you want to see in the viewer
```

## Checks (always run, in this order)

```bash
npm run typecheck     # tsc for server and web
npm test              # vitest, ~5-10 min; one file: npx vitest run test/<name>.test.ts
npm run test:plugin   # only if plugins/studio-blueprint changed
```

A bug fix needs a test that fails before the fix and passes after: run the one test file on the old code (`git stash` is shared between worktrees; use a temporary commit instead) and on the new.

## Launch your own viewer

Never touch the owner's instance on port 7420 and never kill processes you did not start. Use a spare port and your own data folder.

```bash
OUT=$(mktemp -d)                                       # evidence, fixtures and data live here
node test/fixtures/build-repo.ts $OUT/fx               # fixture repo, tags c1..c10 (needs an empty dir)
node dist/cli/index.js serve $OUT/fx --port 7461 --data $OUT/data > $OUT/serve.log 2>&1 &
echo $! > $OUT/serve.pid                               # stop later with: kill $(cat $OUT/serve.pid)
curl -s localhost:7461/healthz                         # {"ok":true,...}
curl -s localhost:7461/api/local                       # {"owner":"local","repo":"fx",...}
```

To view your own artifact instead of the fixture, `serve <repo>` where `<repo>` is any git repo holding an `artifact.json` (see `test/fixtures/valid/`). `npm run studio -- <cmd>` runs from source without a build (CLI only; the viewer needs `npm run build`).

Viewer URLs (query string, no router): `/?artifact=<id>&page=<id>`, `&commit=<sha>` for an old version, `&compare=1&b=<sha>` for a diff. Ids: `curl -s localhost:7461/api/repos/local/fx/artifacts`. The fixture artifact id is `fixture`, page `p1`. The fixture's tags (`c1`..`c10`) are not release tags: the picker's Tags group lists only `<artifact-id>/...` tags, so add some with `git -C $OUT/fx tag fixture/v1 <sha>`. The browser console shows one `404 /api/me` in local mode; it is expected (no sign-in), anything else is a finding.

## Drive the CLI

```bash
node dist/cli/index.js validate <path> [--json] [--render] [--base <rev>]   # exit 0 ok, 1 errors
node dist/cli/index.js render <path> --out <dir> [--json]                   # PNG per frame
node dist/cli/index.js export test/fixtures/valid --page v1 --format zip --out $OUT/p.zip   # formats: pdf|zip|pptx; not the build-repo fixture (V012)
node dist/cli/index.js gc --data <dir>
```

`studio --help`-style usage is the `usage` string at the top of `src/cli/index.ts`.

## Drive the viewer (screenshot)

Playwright and Chromium are already dependencies; `scripts/shot.ts` wraps them (prints the page title and any console errors):

```bash
node scripts/shot.ts "http://127.0.0.1:7461/?artifact=fixture&page=p1" $OUT/home.png          # desktop 1440x900
node scripts/shot.ts "http://127.0.0.1:7461/?artifact=fixture&page=p1" $OUT/phone.png 390 844  # phone
```

For clicks and keyboard, write a throwaway script next to it (`import { chromium } from "playwright"`), e.g. `page.getByLabel("Version").selectOption(...)`, then screenshot and read DOM state (`await page.locator(...).innerText()`). Prefer ARIA labels (`aria-label="Version"`) over class names. Frames render asynchronously: wait for the frame image or for the API to report rendered rather than sleeping.

Then run `uicheck http://127.0.0.1:7461/?artifact=fixture&page=p1` if the `uicheck` tool is installed, and look at the screenshot yourself.

## Drive the MCP server

`node dist/cli/index.js mcp <path> --port 7461` speaks MCP over stdio; with a serve already on that port it forwards to it (so pass YOUR port, never 7420, or you act on the owner's instance). Tools are listed in [features/mcp.md](features/mcp.md). To call tools from a script, copy the client setup from `test/mcp.test.ts` (`Client` from `@modelcontextprotocol/client`, in-memory transport to `createStudioMcp`).

## Proof bar

- Show the exact commands run and their output (exit code, test counts). Say what was not run.
- A viewer change needs a screenshot of the running viewer showing the changed behaviour, plus a DOM or API assertion of the same fact. A bug fix also needs the failing-before output.
- Run the build first: a screenshot of a stale `dist/web` is not evidence.
- Read the feature file for the area you touched and exercise its listed entry points and the empty / error states.
- No personal data in screenshots (home folder paths, account names). Use the fixture.

## Clean up

`kill $(cat $OUT/serve.pid)`; `git status` must show only your intended files (no data folders, no throwaway scripts).
