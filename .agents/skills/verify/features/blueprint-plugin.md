# Blueprint plugin and the product's own blueprint

## What exists
- `plugins/studio-blueprint/` (Claude plugin with the `studio-blueprint` skill, `scripts/studio-check.mjs` gate and its test, `template/`). Marketplace data in `.claude-plugin/`.
- The product's own blueprint: `docs/blueprint/project/*.dc.html` converted to an artifact by `scripts/blueprint-to-artifact.ts` into `docs/blueprint/artifact/` (never edit that folder by hand); `tools/blueprint/` renders and measures boards.
- Plans in `docs/plans/*.md`; research in `docs/spike/`, `docs/exam/`.

## How a user reaches it
Through a coding agent that loads the skill; `npm run blueprint` regenerates the artifact.

## How to test it
- `npm run test:plugin` (node's test runner).
- `npm test -- test/blueprint-to-artifact.test.ts`.
- By hand: `npm run blueprint && git status` (the generated folder must change only when the blueprint did), then `node dist/cli/index.js validate docs/blueprint/artifact`.

## What usually breaks
- Editing `docs/blueprint/artifact/` by hand: it is rebuilt from scratch.
- The converter drops scripts, event handlers and remote fonts by design (see the header of the script).
