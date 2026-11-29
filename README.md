# Artifact Studio

Product spec: `docs/blueprint/`. Code so far: the artifact format, its validator (V001-V020) and `studio validate` (milestone M0, issue A).

Needs Node 24 or newer.

## Install

```
npx playwright@1.65.1 install chromium     # once: the browser that renders frames (user cache, no admin rights)
npx artifact-studio serve <path-to-repo>   # viewer at http://127.0.0.1:7420
```

Needs Node 24 or newer and a Java runtime (PlantUML frames; the pinned PlantUML jar is downloaded once to your cache and checked by SHA-256). The package downloads nothing at install time. Without Chromium, a render fails with the command above. Also installs as `artifact-studio` or `studio` (`npm i -g artifact-studio`).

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
