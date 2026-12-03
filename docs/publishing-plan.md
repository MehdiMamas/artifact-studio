# Publishing Artifact Studio: plan

Status: approved 2026-12-03 (A1, B1, C1). **npm deferred by the owner on 2026-12-03**: step 2 is skipped for now, and the `publish` job in `release.yml` runs only when the repository variable `NPM_PUBLISH` is `true`; a release publishes the GHCR image only. Step 1 and 3 in progress; step 2 waits for the npm unlock (#38).

## TLDR

- **Recommended:** make the repo public, publish `artifact-studio` to npm, and push the Docker image to GHCR. All from one GitHub release. Cost: $0.
- **What blocks it today:** the npm account is locked (#38). Only you can unlock it.
- **No hosted service for now.** You said "that's not now". The read-only public viewer (#48) is a separate track and is already decided.

## Where things stand (checked today)

| Item | State |
|---|---|
| Repo `MehdiMamas/artifact-studio` | **private**, 181 commits, MIT `LICENSE`, `package.json` 0.1.0 ready (bins `artifact-studio`, `studio`) |
| npm name `artifact-studio` | free (`npm view` gives 404) |
| npm sign-in on this Mac | none (`ENEEDAUTH`); account locked (#38) |
| `release.yml` | publishes to npm with trusted publishing (OIDC) when a GitHub release is published; no token stored |
| Docker | `Dockerfile` and compose files work (deploy/README.md); built locally only, never pushed. linux/amd64, about 4 GB |
| Secret scan (`gitleaks git`, full history) | 4 hits, all false positives: test strings in `test/ops.test.ts:153` and a cache key in `.github/workflows/ci.yml:31` |
| Personal data in history | 49 of 100 commits on main carry your personal Gmail as the author email. The other 51 use the GitHub noreply address |

## What the research says (sources at the end)

1. **Provenance requires a public repo.** npm does not create provenance for packages published from private repos. A private repo plus npm therefore means no "built from this commit" badge, and buyers or companies trust the package less.
2. **The first npm publish must be manual.** A trusted publisher can usually be configured only after the package exists. So publish 0.1.0 once with `npm login` + `npm publish --access public`, then add the trusted publisher. Every later release then runs through `release.yml`, with no token. A new trusted-publisher config expires if it does not publish within 2 days.
3. **GHCR is free for public images.** Storage and bandwidth cost nothing for public packages, and GitHub promises a month's notice before any change. Pulls from Actions are free.
4. **Tailscale Funnel** listens only on 443, 8443 and 10000. Its bandwidth is capped at a level you cannot configure, and the cap is the same on every plan. That is fine for #48 (a few readers). It is not a hosting platform.

## Plan

### Step 1: clean up before going public (Claude, about 1 hour)
- Add a `.gitleaks.toml` allowlist for the 4 false positives, and a gitleaks step in CI. Every later commit is then scanned before anything is public.
- Rewrite the README top for strangers: what it is, a screenshot, `npx artifact-studio serve`. Drop "Code so far: M0".
- Add `SECURITY.md` (how to report a vulnerability) and `CONTRIBUTING.md` (short).
- Check that `docs/`, `scripts/hub-push.sh` and the plugin hold no private canvas content or tailnet names. Today's grep found none.
- **Decision A below**: what to do about the Gmail address in old commits.

### Step 2: npm 0.1.0 (you unlock, Claude does the rest)
1. You: unlock the npm account (#38). Claude cannot do this.
2. Claude: `npm login`, then `npm publish --access public` from a clean main.
3. Claude: add the trusted publisher on npmjs.com (repo `MehdiMamas/artifact-studio`, workflow `release.yml`).
4. Check: `npx artifact-studio serve` on an empty folder, on a clean machine (the laptop over SSH).

### Step 3: Docker image on GHCR (Claude, about 30 min)
- Add a `docker` job to `release.yml`. It builds the existing `Dockerfile` and pushes `ghcr.io/mehdimamas/artifact-studio:<version>` and `:latest` with `GITHUB_TOKEN` (`packages: write`), with an SBOM and provenance attestation.
- In `compose.yaml`, use `image: ghcr.io/mehdimamas/artifact-studio:${STUDIO_VERSION:-latest}` and keep `build: .` as the fallback. Self-hosters then skip the 4 GB local build.

### Step 4: go public (your yes, then Claude)
- Make the repo public. It must be public before 0.2.0, the first release through `release.yml`, so that release carries provenance.
- Turn on: private vulnerability reporting, Dependabot alerts, secret scanning push protection (all free on public repos).
- Release 0.2.0 from a GitHub release. CI publishes to npm (with provenance) and to GHCR.

### Not in this plan
- **Hosted SaaS** (multi-user Studio on a server: #29, #33, #34 still open). Out of scope until you say so.
- **Public read-only viewer** (#48). Separate and already decided ("Q3 studio outside: A tailscale funnel read-only").
- **Launch posts** (Reddit, HN, LinkedIn). Your call later. Any post goes out under your real-name account.

## Decisions (answered 2026-12-03: A1, B1, C1)

**A. The Gmail address in 49 old commits** (it becomes public with the repo)
- A1 (recommended): keep the history. Use the noreply address for all new commits (already the setting for GitHub web commits; set `git config user.email` to noreply here). The email is already in any clone made so far.
- A2: rewrite history with `git filter-repo --mailmap` so every commit uses noreply. All SHAs change: the tags and the PR links to commits break, and every clone needs a re-clone.
- A3: publish a fresh repo with one squashed commit. Clean, but all history and PR links are lost.

**B. What gets published**
- B1 (recommended): public repo + npm + GHCR image.
- B2: public repo + npm only (self-hosters keep building the 4 GB image themselves).
- B3: keep the repo private, publish npm only (no provenance, less trust).

**C. The `studio` bin name**
- C1 (recommended): keep both `artifact-studio` and `studio`. `studio` clashes only if someone has another global `studio` command.
- C2: ship only `artifact-studio`.

## Costs
- $0: npm public packages, GHCR public images, GitHub Actions on a public repo, Tailscale Funnel on the free plan.
- Your time: unlock npm (#38), and say yes to A/B/C.

## Sources
- npm trusted publishing: https://docs.npmjs.com/trusted-publishers
- Provenance not for private repos: https://github.blog/changelog/2023-07-26-publishing-with-npm-provenance-from-private-source-repositories-is-no-longer-supported/
- Trusted publishing GA: https://github.blog/changelog/2025-07-31-npm-trusted-publishing-with-oidc-is-generally-available/
- First publish must be manual: https://developer.wordpress.org/playground/handbook/contributing/releases/ , https://github.com/azu/setup-npm-trusted-publish
- GHCR billing: https://docs.github.com/en/billing/concepts/product-billing/github-packages
- Tailscale Funnel: https://tailscale.com/kb/1223/tailscale-funnel
