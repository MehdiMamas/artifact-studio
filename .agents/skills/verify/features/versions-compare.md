# Versions, history, topics, compare

## What exists
- Version picker in the header (`VersionPick` in `src/web/App.tsx`): Working tree, release tags, last 50 commits; picking one reloads at `?commit=<sha>`. Data from `GET /api/repos/<owner>/<repo>/artifacts/<id>/commits?light=true`.
- History panel (`history.tsx`), topics = start/end tag pairs (`topics.tsx`, `src/core/compare/topics.ts`), compare of two refs per page (`compare.tsx`, `src/core/compare/compare.ts`, `diff-worker.ts`, `src/server/compare.ts`) classing frames added/removed/modified/resized/moved/source-only/failed/unchanged with pixel counts.
- Read-only checkouts of any commit (`src/core/compare/git.ts`).

## How a user reaches it
Version dropdown; "Compare with previous" and `/?artifact=...&compare=1&b=<sha>`; MCP `list_commits`, `list_tags`, `compare_commits`, `get_frame_diff`.

## How to test it
- `npx vitest run test/history.test.ts test/topics.test.ts test/compare.test.ts test/compare-parallel.test.ts test/checkout-race.test.ts`.
- Fixture tags c1..c10 give every class: c2 adds f7, c3 deletes f2, c4 moves f3, c5 resizes f4, c6 changes shared tokens (f1, f5), c10 is a merge.
- By hand: `curl "localhost:<port>/api/repos/local/fx/artifacts/fixture/commits?light=true"`, open `/?artifact=fixture&page=p1&commit=<sha>`, screenshot, and read the select's value with Playwright.

## What usually breaks
- Tags group empty on the fixture: only `<artifact-id>/...` tags count as release tags (`tagsOf` in `src/core/compare/git.ts`); `git -C <fx> tag fixture/v1 <sha>` to see it.
- `light=true` must skip the per-commit checkout and plan (fast); without it big repos take minutes.
- Parallel checkouts of the same tree once shared one temp folder (500s): `checkout-race.test.ts`.
- Refs are validated (`validRef`); a branch or tag name starting with `-` must be refused.
- A merge commit has two parents; compare against the first.
