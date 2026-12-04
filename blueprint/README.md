# blueprint

One scenario file per page (`scenarios/<page>.scenarios.json`, schema: `../schema/scenarios.v1.json`). Everything else is generated from it:

- a Storybook story per scenario, id `<page>--<id>` (the wall tiles),
- a Play button per scenario,
- a Playwright test per scenario (steps replayed, `expect` text asserted).

```
npm ci
npm run gen    # validate + generate into src/generated (git-ignored)
npm test       # unit tests, build (Play + Storybook wall), typecheck, Playwright
```

Add a page: `scenarios/<page>.scenarios.json` and `src/pages/<page>.tsx` (default export). Fetches are answered in the page (`src/mock.ts`, `@mswjs/interceptors`), so frames on one wall share nothing and no service worker is needed.
