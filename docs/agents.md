# Use Studio from any coding agent

Studio speaks MCP over stdio (`studio mcp <path>`), so Claude Code, Codex CLI, Gemini CLI and Cursor can all read, write, commit and review an artifact. Needs Node 24+ and git.

`<path>` is the folder that holds your artifact(s), usually the repo. The server command is the same everywhere:

```
npx --yes github:MehdiMamas/artifact-studio mcp <path>      # no npm account needed; first run builds (about a minute)
node <checkout>/dist/cli/index.js mcp <path>                 # from a checkout after npm ci && npm run build
```

Once the package is on npm this becomes `npx artifact-studio mcp <path>` (blocked on #38). Rendering needs Chromium once: `npx playwright@1.65.1 install chromium`.

## Install per agent

**Claude Code**

```
claude mcp add --transport stdio studio -- npx --yes github:MehdiMamas/artifact-studio mcp /path/to/repo
```

Add `--scope project` to write `.mcp.json` for the whole team. Check with `claude mcp get studio`.

**Codex CLI** (`~/.codex/config.toml`, or `codex mcp add studio -- npx --yes github:MehdiMamas/artifact-studio mcp /path/to/repo`)

```toml
[mcp_servers.studio]
command = "npx"
args = ["--yes", "github:MehdiMamas/artifact-studio", "mcp", "/path/to/repo"]
```

**Gemini CLI** (`~/.gemini/settings.json` for all projects, `.gemini/settings.json` per project)

```json
{
  "mcpServers": {
    "studio": {
      "command": "npx",
      "args": ["--yes", "github:MehdiMamas/artifact-studio", "mcp", "/path/to/repo"]
    }
  }
}
```

Or `gemini mcp add studio -- npx --yes github:MehdiMamas/artifact-studio mcp /path/to/repo` (the `--` keeps `--yes` for npx; `gemini mcp add` saves to the project scope by default, add `--scope user` for all projects).

**Cursor** (`.cursor/mcp.json` in the project, or `~/.cursor/mcp.json`)

```json
{
  "mcpServers": {
    "studio": {
      "command": "npx",
      "args": ["--yes", "github:MehdiMamas/artifact-studio", "mcp", "/path/to/repo"]
    }
  }
}
```

**Windows:** a client that starts the command without a shell cannot run `npx` (a `.cmd` file); use `"command": "cmd"` with `"args": ["/c", "npx", "--yes", ...]` (Codex: `command = "cmd"`, `args = ["/c", "npx", ...]`; Claude Code: `claude mcp add --transport stdio studio -- cmd /c npx --yes ...`).

`prepare` skips the build when `CI` is set, so in CI run `npm run build` first or use the npm package.

**Read-only:** the write tools (create_frame, update_frame, commit_version, add_review_comment, resolve_review_comment, publish, edit, delete) are on by default. Add `--read-only` after the path, or set `STUDIO_MCP_READ_ONLY=1`, to register only the read tools.

Sources (read 2026-12-03): [Claude Code MCP](https://code.claude.com/docs/en/mcp), [Codex MCP](https://learn.chatgpt.com/docs/extend/mcp?surface=cli) (redirected from developers.openai.com/codex/mcp), [Gemini CLI MCP](https://geminicli.com/docs/tools/mcp-server/), Cursor `mcp.json` format (cursor.com/docs/mcp now redirects to docs.grok.com/build/agents-window/mcp, which documents the same `.cursor/mcp.json`).

## The artifact format, in one screen

```
<artifact>/
  artifact.json            {"schemaVersion":1,"id":"shop","title":"Shop","pages":["flow","screens"]}
  pages/<page>/page.json   {"id","title","frames":[{"id","title","src":"frames/home.html","x","y","w","h","section?","state?","note?"}]}
  pages/<page>/frames/     one file per frame: .html .md .svg .puml (max 2 MB each)
```

Ids are slugs (`a-z0-9-`, max 63). Every frame is its own standalone file; explanations sit on separate frames. Run `validate_artifact` after edits.

## Tool flow

1. `list_projects`, `list_frames`: see what exists. `get_frame_source`, `get_frame_screenshot`: look at it.
2. `create_frame` (new file plus its page.json row; a new page is added to the manifest) or `update_frame` (source and/or row). Both validate and return the findings; fix errors.
3. `commit_version` with `version` N: `wip: true` commits `<artifact> vN wip: <summary>`; `wip: false` commits `<artifact> vN: <summary>` and tags `<artifact>/vN` (refused while the validator reports errors or the tag exists).
4. `get_link` for the viewer URL at that commit; the owner reviews there.
5. `list_review_comments`, then fix the pointed-out frames in place (`update_frame`), commit a new version, and `resolve_review_comment`. `add_review_comment` pins a comment on a frame at a commit (commit first).
6. `compare_commits`, `get_frame_diff` re-check only what changed.

Writes stay inside the artifact folder; paths with `..`, absolute paths and links that lead out are refused.

## Apps

An app is a small web page with files, kept in the canvas repo at `apps/<app>/` (`app.json`: `id`, `title`, optional `icon` word or emoji, `entry` default `index.html`, `network` list of https origins; schema `schema/app.v1.json`). The app id is a slug without a double hyphen. Its version is the last commit that touched `apps/<app>`.

- `list_apps`, `list_files{app}`, `read_file{app,path,offset?,limit?}`: read. `GET /api/apps` returns the same rows as `list_apps`.
- `publish{app,files:[{path,content,encoding?}],remove?,mode?,base_version?}`: write files and commit only `apps/<app>/` as `app <app>: publish`. `mode: replace` removes files not listed. `edit{app,base_version,path?,edits}`: each `old_text` must occur exactly once, all or nothing. `delete{app,base_version?}`: moves the app to `apps/.archive/<app>-<UTC time>`.
- `publish` without `base_version` only creates: on an app that already exists it is `CONFLICT` and names the live version. A stale `base_version` (publish, edit or delete) is `CONFLICT` too.
- Writes are serialised by a heartbeat lock in `.git` (`proper-lockfile`); a second writer waits, then gets `CONFLICT`. An app with uncommitted changes is refused with `CONFLICT` naming the paths, so no one's work is swept into a commit. If a write or the commit fails, the app is rolled back to its last commit (a new app is removed); a failed `delete` moves the folder back.
- Limits: 5 MiB per file (`read_file` over it is `INVALID_ARGUMENT` "too large"), 200 MiB per app. Paths that differ only by letter case, a file where a folder is needed, `artifact.json` or `app.json` in a sub-folder or in any letter case, and an `entry` that does not exist are `INVALID_ARGUMENT`. `edit` keeps a file's mode.
- Limits: 5 MiB a file, 20 MiB and 500 files a call, 1000 files an app; path parts match `[A-Za-z0-9_][A-Za-z0-9._@+-]*`, max 200 characters, no `artifact.json`.

Each app is served on its own origin, `http://<app>--<canvas>.apps.localhost:<port>/` (the canvas id is the artifact id), by the same server. That host answers only GET and HEAD for the app's own files (no dotfiles, no links) and never the API or MCP. Every response carries a CSP of `default-src 'self' data: blob: 'unsafe-inline' 'unsafe-eval'` with `connect-src 'self'` plus the app's `network` origins, `nosniff`, `Cross-Origin-Resource-Policy: same-origin` and no cookies except the viewer id below. App hosts are not in the Origin allow-list, so an app cannot write through the API. `/favicon.svg` is generated from `icon` when the app has no such file. A hosted server does not serve apps.

### App data (bridge v1)

A page loads `<script type="module" src="/_studio/bridge.js">` and gets `window.studio` (`version` "1.0.0"): `storage.get/set/delete/list(…, {shared?})`, `db.get/list/query/write/strReplace/whoami/usage/rules`, `files.upload/download/list/delete`. Calls are same-origin `fetch` to `/_studio/api/*` with the header `x-studio-app: 1`; a request without it is `FORBIDDEN`, and a preflight is never answered, so no other site can call it. Errors carry `code`, `status`, `hint`.

- Data lives outside git, one SQLite file per app (`<data>/apps/<canvas>/<app>.db`, WAL), one table of `(collection, id, doc JSON, updated_at, updated_by)`; files in `<data>/apps/<canvas>/<app>/files/`. Collections are `[A-Za-z0-9][A-Za-z0-9_.-]{0,63}`; names starting with `_` are reserved.
- Limits: 256 KiB a doc, 100000 docs, 1 MiB a JSON body, 1000 rows a result, 5 MiB a file, 200 files.
- `db.query(sql, params)` is one read-only `SELECT` over the table `docs`, owner only; `INSERT`, a second statement, `PRAGMA` and `ATTACH` are `INVALID_ARGUMENT`. Viewers use `db.list(collection, {where, limit, offset})`, which returns an array of `{id, doc, updated_at, updated_by}` (the MCP tool wraps it as `{rows}`).
- Roles: a request from the loopback address with no forwarding headers is `owner`; anything else (tailnet) is `viewer`. A hosted server serves no apps. `apps/<app>/rules.json` (schema `schema/app-rules.v1.json`) sets `{default, collections}` with `read` and `write` each `viewer` or `owner`; default is read `viewer`, write `owner`. `_storage` (shared keys) and `_files` can be named too. An invalid file fails closed (owner only) and `db.rules()` shows the error. Per-viewer `storage` keys need no rule; a viewer is told apart by a random id in an HttpOnly `studio_viewer` cookie on the app origin (set by the server on the first bridge call), so keys are per browser, and each viewer may keep at most 1000 keys and 1 MiB. `db.query` stops after 2 s.
- MCP tools, acting as the owner and taking `{canvas?, app}`: `db_get`, `db_list`, `db_query`, `db_rules_get`, `db_usage`, `db_whoami`, and, unless the server is read-only, `db_write` (`doc: null` deletes) and `db_str_replace`. A hosted server has none of them.


## The wall

A canvas with scenario files in `blueprint/scenarios/*.scenarios.json` (schema `blueprint/schema/scenarios.v1.json`) gets a wall: open `?artifact=<id>&wall=1`, or press Wall in the header (it shows only when the canvas has scenarios). One row per `journey`, one tile per scenario. Studio reads the files from git at the chosen commit, so commit them; the working tree is not read.

- A tile is built when the canvas has an app named `wall` (the Storybook build of `blueprint/`, published with `publish`) whose `index.json` lists the story `<page>--<scenario id>`. Its live render is that story in its own frame on the app origin. Any other scenario is a grey missing tile; it cannot be approved.
- `GET /api/repos/<owner>/<repo>/artifacts/<id>/wall?ref=<commit or tag>&base=<commit or tag>`: rows, tiles, counts. With `base`, each tile carries `change`: `same`, `changed` (the scenario text or its built state differs), `new`, or `removed` (shown from the base commit, without a render).
- `POST .../wall/approve {page, scenario, approved, ref?}` saves a tile approval (table `tile_approvals`). It is stale when the tile changes afterwards.
- A pinned comment on a tile is an ordinary comment (`POST .../comments`) with `page` set to `wall:<page>` and `frame` to the scenario id.
- Hover on a tile steps through its `steps`; with `prefers-reduced-motion` it does nothing.
