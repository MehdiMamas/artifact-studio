# Artifact format and validator

## What exists
- `artifact.json` (id, title, ordered `pages`) and `pages/<id>/page.json` (frame rows: id, title, src, x, y, w, h, optional section/state/note/links) validated against `schema/artifact.v1.json` and `schema/page.v1.json`, plus file checks in `src/core/format/validate.ts` (codes `V001...`) and per-frame source scans in `scan.ts`.
- Optional: `fonts` CSS, `scripts`, `network`, `data-states`, `data-anim-times` (see [render](render.md)).
- A V018 probable-rename check against a git revision (`--base`).

## How a user reaches it
`studio validate <path>`, the MCP tool `validate_artifact`, and the viewer's finding badges.

## How to test it
- `npx vitest run test/validate.test.ts` (one failing case per code, built from `test/fixtures/valid/`).
- By hand: copy `test/fixtures/valid/` to a temp dir, break one thing, `node dist/cli/index.js validate <dir> --json`; expect exit 1 and the code. Valid fixture exits 0.
- New code: add a case in `validate.test.ts` that fails before the validator change.

## What usually breaks
- Warnings alone exit 0; only errors exit 1. No `artifact.json` below the path also exits 1.
- Paths escaping the artifact folder (symlinks, `..`) must be refused: `realInside` in `scan.ts`.
- A schema change needs both the JSON schema and `types.ts` updated.
