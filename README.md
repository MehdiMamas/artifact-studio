# Artifact Studio

Review and compare versioned design artifacts (frames, diagrams, screens) kept in a git repo. Studio validates the artifact, renders every frame with Chromium and PlantUML, and serves a viewer where you zoom around the canvas, step through versions, diff two commits and leave review comments. Everything runs on your machine; nothing is uploaded.

![The Artifact Studio viewer: frame list on the left, the canvas in the middle, the inspector on the right](docs/img/viewer.png)

Use it from Claude Code, Codex, Gemini CLI or Cursor through the MCP server: [docs/agents.md](docs/agents.md).

## Quick start

**npm (viewer on your own machine).** Needs Node 24 or newer, git and a Java runtime (for PlantUML frames):

```
npx playwright@1.65.2 install chromium     # once: the browser that renders frames (user cache, no admin rights)
npx artifact-studio serve <path-to-repo>   # viewer at http://127.0.0.1:7420
```

Or install the `studio` command with `npm install -g artifact-studio`.

**Docker (self-hosted server, Linux x86-64).** The image is published to GitHub Container Registry with every release, with an SBOM and build provenance:

```
git clone https://github.com/MehdiMamas/artifact-studio.git && cd artifact-studio
GITHUB_APP_ID=0 GITHUB_APP_CLIENT_ID=0 docker compose pull   # placeholders only satisfy compose's required-variable check; image: ghcr.io/mehdimamas/artifact-studio:latest, or set STUDIO_VERSION=<version>
```

Then follow [deploy/README.md](deploy/README.md) for the secrets and `docker compose up -d --wait`.

**From source.** Same needs as npm:

```
git clone https://github.com/MehdiMamas/artifact-studio.git && cd artifact-studio
npm ci && npm run build                        # the build makes the viewer's web files
npx playwright@1.65.1 install chromium     # once: the browser that renders frames (user cache, no admin rights)
npm run studio -- serve <path-to-repo>     # viewer at http://127.0.0.1:7420
```

Nothing is downloaded at install time except the pinned PlantUML jar, fetched once to your cache and checked by SHA-256. Without Chromium, a render fails with the command above.

## Open Studio on any laptop (macOS, Windows, Linux)

Your canvases live on GitHub, one private repository each (`<you>/<name>-canvas`). A fresh laptop needs four steps; each runs as your own user, no admin rights.

1. Install the tools once.
   - macOS: `brew install node git gh openjdk`
   - Windows: `winget install --scope user OpenJS.NodeJS Git.Git GitHub.cli EclipseAdoptium.Temurin.21.JRE` (not tested here; if a package refuses `--scope user`, install it from its own site)
   - Linux (Debian/Ubuntu): `sudo apt install git gh default-jre`, and Node 24 or newer from nodejs.org
   - Check: `node -v` (24 or newer), `git --version` (2.25 or newer: Studio's first-run check uses git features from that release), `git subtree --help` (needed only for `studio migrate`; part of Git for Windows and Homebrew git, a separate install on some Linux distributions), `gh --version`, `java -version`.
2. Sign in to GitHub: `gh auth login` (choose GitHub.com, HTTPS, "Login with a web browser"). Studio reuses this sign-in; it never asks for a token. Then run `gh auth setup-git` so `git clone` and `git push` use the same sign-in. Check: `gh auth status`.
3. Get Studio and its browser: `git clone https://github.com/MehdiMamas/artifact-studio.git && cd artifact-studio && npm ci && npm run build`, then `npx playwright@1.65.1 install chromium`. From the checkout, run `npm run studio -- <command>` wherever this README says `studio <command>`.
4. Start it: `npm run studio -- serve ~/studio-hub`, and open http://127.0.0.1:7420. The hub is empty on first start; the home lists your canvases from `gh repo list`, and opening one clones it to `~/studio-hub/<name>`. Press Sync on the home to fetch changes from GitHub.

If a step is missing, the first screen names the exact command to run (for example `gh auth status`).

### Moving an old one-repository hub (one time)

`studio migrate` prints, per canvas folder in `~/studio-hub`, the repository it maps to, whether it exists, what it lacks, the approximate commit count and the `<name>/vN` tags it would carry or leave behind (a tag on a commit from before the folder existed, or off `main`). It is a dry run: nothing is created. It warns when the hub has uncommitted files or is not on `main` or `master`.

`studio migrate --apply` refuses in those two cases, creates the missing private repositories (with the `studio-canvas` topic) and pushes each folder's history and tags. It never deletes or rewrites the old hub and never force-pushes. If it stops partway it names the finished canvases and the incomplete repository; run it again and it completes that repository (main, topic, missing tags). A repository that is already complete is skipped. Annotated tags arrive as plain tags (the message is not carried).

## Sharing a canvas

People are GitHub collaborators on the canvas repository, added through `gh` as you (no token stored by Studio).

- `studio invite <owner/name-canvas> <login> [--role viewer|commenter|editor] [--force] [--remove]` (viewer = read, commenter = triage, editor = write; no role means commenter on an organisation repository and editor on a personal one; inviting someone at a lower role than they have is refused unless `--force`), `studio people <owner/name-canvas>`, and the People button in the viewer.
- The invited person accepts under "Pending invitations" in the viewer, or runs `studio join <owner/name-canvas>`; the canvas is cloned into their hub.
- GitHub has read-only and triage roles only on organisation repositories; on a personal repository only `editor` works, and Studio refuses the others instead of granting write.
- Hosted: a comment is let through when the collaborator permission endpoint ([docs](https://docs.github.com/en/rest/collaborators/collaborators#get-repository-permissions-for-a-user), Metadata read, so the App gains no right) says triage or up. It is cached 60 s per person and repository, and fails open with a log line when GitHub cannot answer, so nobody is locked out.

## Run (from a checkout)

```
npm install
npm test                                   # all tests (vitest)
npm run studio -- validate <path>          # path defaults to .; finds every artifact.json below it
npm run studio -- validate <path> --json   # machine-readable findings
npm run studio -- validate <path> --base HEAD~1   # also run V018 (probable renames) against that git revision
npm run studio -- validate <path> --render # also render the frames and fail on fonts that did not load (D006) or fell back silently (D017)
npm run studio -- gc --data <dir>          # weekly clean-up of <dir>/studio.db and <dir>/store
```

Exit code: 0 when there are no errors (warnings alone pass), 1 on any error or when no `artifact.json` is found.

To use it as a plain `studio` command: `npm run build`, then `node dist/cli/index.js validate <path>` (or `npm link`).

## Fonts

A font that silently falls back is an error, not a look.

- `V022` (static): a `font-family` in `<style>`, a `style=""` attribute or linked CSS uses a typographic quote (`‘ ’ “ ” ″ ′ « »`); the browser keeps it in the name and renders the next family. The message gives the fixed value.
- `D017` (render): the first declared family is not the one used. The message names the frame, the node and "declared X, used Y". `D006` is left for an `@font-face` whose file failed to load.
- `validate_artifact` (MCP, `render: true` by default) and `studio validate --render` add D006 and D017 as error findings.
- `artifact.json` takes an optional `"fonts": "shared/fonts.css"` (a CSS file inside the artifact). It is linked into every HTML and Markdown frame, so frames need no font link of their own. It is part of the render key.

## Animation

A frame can show its CSS animation at chosen moments. Put `data-anim-times="0,500,1000"` (milliseconds; at most 8 values, each 0 to 60000) on `<html>`. The frame is then rendered once per time with the animation paused at that time, plus once with `prefers-reduced-motion: reduce`. The first time is the frame's main image; frames without the attribute render exactly as before.

- The Inspect panel gets a time slider and a Reduced motion switch. Compare shows a changed image per time (a "variant"), so a timing change is a visible change.
- **Play** (working-tree view only) runs the real animation in a sandboxed iframe with no scripts, served from `/local/a/<artifact>/live/...` under the same CSP as the renderer. Only relative asset paths inside the artifact load there.
- A bad value (not a whole number, over 60000, more than 8) is reported as D018 and the frame renders without snapshots.

## What frames can use

A frame is rendered in the pinned Chromium (Playwright 1.65.1, Chromium 159) with page JavaScript off (unless a frame opts in, below) and every network request blocked. The fixture `test/fixtures/styling-gallery/` has one frame per feature below, each showing a green swatch when the feature works.

| Feature | Status |
|---|---|
| Container queries, `:has()`, CSS nesting, `@layer`, `color-mix()`, `@supports` | Supported |
| `mask`, `clip-path`, `backdrop-filter`, `prefers-color-scheme` | Supported |
| `:hover`, `:focus`, `:focus-visible`, `:focus-within`, `:active`, `:visited` | Supported through `data-states` (below) |
| CSS animations and transitions | Supported through `data-anim-times` (above) |
| `view-transition-name` | Static only: it parses, but there is no script to start a transition |
| JavaScript, `<script>`, event handlers | Blocked unless the frame sets `"scripts": true` (below) |
| Network requests, remote fonts and images, `<iframe>` | Blocked (relative files inside the artifact load) |

**States.** Put `data-states="hover:.btn,focus-visible:#email,scheme:dark"` on `<html>` (at most 8 entries). Each entry is `<state>:<selector>`, with state one of `hover`, `focus`, `focus-visible`, `focus-within`, `active`, `visited`, or `scheme:dark` / `scheme:light` for the colour scheme. The frame is rendered once more per entry with that state forced (Chrome DevTools Protocol `CSS.forcePseudoState`, or `emulateMedia`), stored as the variant `state=<entry>`. The main image is the frame as it is. Variants show up in the Inspect panel (State picker) and in Compare (Variant picker). A bad value, or a selector that matches nothing, is reported as D019. Frames without `data-states` render exactly as before.

**Scripts (opt-in).**

- `"scripts": true` on the frame (page.json) or on the whole artifact (artifact.json). Without it, `<script>` is the static error V012 and the frame renders exactly as before (same CSP, same render key).
- `"network": ["https://api.example"]` on a frame lists the origins its scripts may fetch. `network` takes public https hosts only (a dotted name; localhost, IP literals and `.local`/`.internal` names fail validation). Without it, `connect-src` is `'none'`. A blocked request is reported as D020 on that frame. In the renderer even a declared origin is aborted, so the PNG never shows fetched data; only Play can fetch.
- Snapshots are deterministic: the clock is paused at 2026-01-01 and run in steps (to the `data-anim-times` moments, else one second), and `Math.random` is seeded, so the same frame gives the same PNG. `crypto.getRandomValues` is not seeded.
- **Play** on a script frame (working-tree view, local mode) loads the live page in `<iframe sandbox="allow-scripts">`, never `allow-same-origin`, from a second loopback port with its own origin, so the frame cannot read the viewer, its cookies or `/api`. The PNG stays the default view. Each artifact has its own URL token (so artifact A's token cannot read B's files), and Play shows only when the viewer itself is on loopback (127.0.0.1, localhost, ::1); otherwise the PNG stays. Hosted mode ignores `scripts`: the frame is planned and rendered with JavaScript off, PNG only. "No network" means fetch, XHR and WebSocket (`connect-src`); the sandbox does not stop a frame navigating itself (`location = ...`).
- Not yet: the `studio.*` postMessage bridge (phase 2).

## Layout

- `schema/artifact.v1.json`, `schema/page.v1.json`: JSON Schemas that the validator runs.
- `src/core/format/`: types, validator (`validate.ts`), per-frame source scan (`scan.ts`).
- `src/core/store/`: content store, files by SHA-256 under `store/ab/<hash>`.
- `src/core/db/`: SQLite (`node:sqlite`, WAL) with numbered migrations in `migrations/`, the job queue (`jobs.ts`) and `studio gc` (`gc.ts`).
- `src/core/render/cache.ts`: renders a frame once per render key; repeats come from the `renders` row.
- `src/cli/index.ts`: the `studio` command.
- `test/fixtures/valid/`: the sample artifact that must pass. Failing cases (one per code) are built from it in `test/validate.test.ts`.

## Contributing and security

See [CONTRIBUTING.md](CONTRIBUTING.md) and [SECURITY.md](SECURITY.md). Licence: [MIT](LICENSE).
