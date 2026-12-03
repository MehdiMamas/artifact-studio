# Contributing

Bug reports and pull requests are welcome. For anything bigger than a small fix, open an issue first so we agree on the approach.

```sh
npm ci
npm run typecheck
npm test              # vitest; needs Chromium (npx playwright@1.65.1 install chromium) and a Java runtime
npm run test:plugin
npm run build
```

- Node 24 or newer.
- Keep a change small and focused, and add or update a test with it. A bug fix has a test that fails before the fix and passes after.
- CI also scans the whole history for secrets with gitleaks; never commit keys, tokens or personal data.
- By contributing you agree your work is licensed under this repository's MIT licence.

Security problems: see [SECURITY.md](SECURITY.md), not a public issue.
