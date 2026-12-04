# Store, database, job queue, gc, disk

## What exists
Content store by SHA-256 (`src/core/store/store.ts`), SQLite via `node:sqlite` in WAL mode with numbered migrations (`src/core/db/`), the render job queue (`jobs.ts`, `src/core/render/jobs.ts`, `hub-plan.ts`), `studio gc` (`gc.ts`), disk states ok/warn/low/full at 80/90/95 percent (`src/server/disk.ts`), typed errors (`src/server/errors.ts`), JSON logs (`log.ts`).

## How a user reaches it
Indirectly: every render goes through it. `studio gc --data <dir>`, `studio backup <file> --data <dir>`, `GET /healthz` (queue, engine, disk, event-loop stats).

## How to test it
- `npx vitest run test/db.test.ts test/cache.test.ts test/disk.test.ts test/migrate.test.ts test/errors.test.ts test/ops.test.ts`.
- `npm run perf:smoke` for the throughput smoke test; `npm run perf` is long.

## What usually breaks
- A new migration must be added as the next numbered file and copied by `npm run build` into `dist/core/db/migrations`.
- The log line "disk is over 80% full" on a dev laptop is a warning, not a failure; at 95% new renders fail with `store_full`.
- gc must never delete a file a `renders` row still references.
