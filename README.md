# Artifact Studio

Product spec: `docs/blueprint/`. Code so far: the artifact format, its validator (V001-V020) and `studio validate` (milestone M0, issue A).

Needs Node 24 or newer.

## Install

```
npx playwright@1.65.1 install chromium     # once: the browser that renders frames (user cache, no admin rights)
npx artifact-studio serve <path-to-repo>   # viewer at http://127.0.0.1:7420
```

Needs Node 24 or newer and a Java runtime (PlantUML frames; the pinned PlantUML jar is downloaded once to your cache and checked by SHA-256). The package downloads nothing at install time. Without Chromium, a render fails with the command above. Also installs as `artifact-studio` or `studio` (`npm i -g artifact-studio`).

## Open Studio on any laptop (macOS, Windows, Linux)

Your canvases live on GitHub, one private repository each (`<you>/<name>-canvas`). A fresh laptop needs four steps; each runs as your own user, no admin rights.

1. Install the tools once.
   - macOS: `brew install node git gh openjdk`
   - Windows: `winget install --scope user OpenJS.NodeJS Git.Git GitHub.cli EclipseAdoptium.Temurin.21.JRE` (not tested here; if a package refuses `--scope user`, install it from its own site)
   - Linux (Debian/Ubuntu): `sudo apt install git gh default-jre`, and Node 24 or newer from nodejs.org
   - Check: `node -v` (24 or newer), `git --version` (2.25 or newer: Studio's first-run check uses git features from that release), `git subtree --help` (needed only for `studio migrate`; part of Git for Windows and Homebrew git, a separate install on some Linux distributions), `gh --version`, `java -version`.
2. Sign in to GitHub: `gh auth login` (choose GitHub.com, HTTPS, "Login with a web browser"). Studio reuses this sign-in; it never asks for a token. Then run `gh auth setup-git` so `git clone` and `git push` use the same sign-in. Check: `gh auth status`.
3. Install Studio and its browser: `npm i -g github:MehdiMamas/artifact-studio` (until it is on npm, #38), then `npx playwright@1.65.1 install chromium`.
4. Start it: `studio serve ~/studio-hub`, and open http://127.0.0.1:7420. The hub is empty on first start; the home lists your canvases from `gh repo list`, and opening one clones it to `~/studio-hub/<name>`. Press Sync on the home to fetch changes from GitHub.

If a step is missing, the first screen names the exact command to run (for example `gh auth status`).

### Moving an old one-repository hub (one time)

`studio migrate` prints, per canvas folder in `~/studio-hub`, the repository it maps to, whether it exists, what it lacks, the approximate commit count and the `<name>/vN` tags it would carry or leave behind (a tag on a commit from before the folder existed, or off `main`). It is a dry run: nothing is created. It warns when the hub has uncommitted files or is not on `main` or `master`.

`studio migrate --apply` refuses in those two cases, creates the missing private repositories (with the `studio-canvas` topic) and pushes each folder's history and tags. It never deletes or rewrites the old hub and never force-pushes. If it stops partway it names the finished canvases and the incomplete repository; run it again and it completes that repository (main, topic, missing tags). A repository that is already complete is skipped. Annotated tags arrive as plain tags (the message is not carried).

## Run (from a checkout)

```
npm install
npm test                                   # all tests (vitest)
npm run studio -- validate <path>          # path defaults to .; finds every artifact.json below it
npm run studio -- validate <path> --json   # machine-readable findings
npm run studio -- validate <path> --base HEAD~1   # also run V018 (probable renames) against that git revision
npm run studio -- gc --data <dir>          # weekly clean-up of <dir>/studio.db and <dir>/store
```

Exit code: 0 when there are no errors (warnings alone pass), 1 on any error or when no `artifact.json` is found.

To use it as a plain `studio` command: `npm run build`, then `node dist/cli/index.js validate <path>` (or `npm link`).

## Layout

- `schema/artifact.v1.json`, `schema/page.v1.json`: JSON Schemas that the validator runs.
- `src/core/format/`: types, validator (`validate.ts`), per-frame source scan (`scan.ts`).
- `src/core/store/`: content store, files by SHA-256 under `store/ab/<hash>`.
- `src/core/db/`: SQLite (`node:sqlite`, WAL) with numbered migrations in `migrations/`, the job queue (`jobs.ts`) and `studio gc` (`gc.ts`).
- `src/core/render/cache.ts`: renders a frame once per render key; repeats come from the `renders` row.
- `src/cli/index.ts`: the `studio` command.
- `test/fixtures/valid/`: the sample artifact that must pass. Failing cases (one per code) are built from it in `test/validate.test.ts`.
