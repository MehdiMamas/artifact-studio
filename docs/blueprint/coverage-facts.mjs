// As-built decision facts per code module, read from the code at the commit the Appendix names. Hand-keyed prose only for
// behaviour a generator cannot extract (tie-breaks, branches, mappings); every literal list (constants, error codes, CLI
// messages, package fields, timings) is generated from the repo by gen-appendix.mjs. Each group is [heading, [[module, facts]]].
export const GROUPS = [
  ["Web app (src/web)", [
    ["src/web/inspect-lib.ts", [
      "<b>Pick</b> (<code>hitNode</code>): boxes with width or height 0 or less, and points outside the box, are skipped; the smallest area wins; the comparison is <code>&lt;=</code>, so a later node in document order wins a tie.",
      "<b>Contrast</b>: null (no grade shown) when the text or background colour is not a solid parseable colour (hex of 3, 4, 6 or 8 digits, or <code>rgb()</code>/<code>rgba()</code>) or the background alpha is below 1; a see-through text colour is blended over the background first. Large text is 24 px or more, or 18.66 px or more at weight 700 or more. Grades: AAA at 7:1 (4.5:1 if large), AA at 4.5:1 (3:1 if large), else \"fails AA\". The ratio is floored to one decimal, for example \"7.1:1 AA\".",
      "<b>Accessibility tree</b>: lists nodes whose role is not generic, none or presentation; indented two spaces per ancestor that is also listed; the name is cut to 80 characters; a line \"…\" follows the 400th line; an empty tree reads \"No roles in this frame\".",
      "<b>Search marks</b>: the query is lower-cased and split on whitespace; every occurrence of every word is marked; overlapping marks merge.",
    ]],
    ["src/web/inspect.tsx", [
      "Disabled controls and their tooltips: <b>Render at 3x</b> reads \"Hi-res renders arrive with GitHub mode\"; <b>Comments</b> reads \"Comments need GitHub mode\".",
      "Source pane messages: \"This file is over 2 MB\" (HTTP 413), \"This file is not part of the frame\" (404), \"Source is binary\", \"This frame failed to render\", and \"Rendering…\" while pending.",
    ]],
    ["src/web/auth.tsx", [
      "The gate asks <code>/api/me</code> once: 200 shows the app; 401 shows the sign-in page with a link to <code>/auth/github/start</code>; 404 means local mode and there is no gate; any other failure shows \"Cannot reach the server. Reload to try again.\"",
    ]],
    ["src/web/App.tsx", [
      "Lists collapse above 300 rows (<code>COLLAPSE_ABOVE</code>): every group starts shut; row height 32 px, 8 rows of overscan, so only the visible rows plus 8 above and below are in the DOM.",
      "The search box waits 150 ms after the last key, cancels the previous request, and cuts the query to 100 characters; an empty query clears the hits. Hit frames get the mark \"hit\", all others \"dim\".",
      "Render events are applied in one batch every 100 ms; a \"progress\" event sets done and total, a \"frame\" event only counts when it names the open artifact and page.",
      "Key map: Esc closes the innermost thing (help dialog, then Play back to Preview, then the selected element, then Preview); Ctrl or Cmd+K and \"/\" focus search; \"?\" opens help; with a frame selected, Enter opens Preview, P toggles Play, I, S and H open the Inspect, Source and History tabs. Plain keys are ignored while typing in a field.",
      "An invalid artifact (HTTP 422) shows \"This artifact is not valid\" with up to 8 findings as \"code file message\"; any other open failure shows \"Could not open the artifact\".",
    ]],
    ["src/web/Canvas.tsx", [
      "Frames in the DOM: at most 160 (<code>MAX_DOM</code>) and none whose on-screen size is under 120 px (<code>MIN_DOM_PX</code>); the rest are drawn on the 2D canvas. Image sizes are thumb, 1x and 2x.",
      "Zoom: fit padding 48 px, fit never above 1x, maximum zoom 8, minimum is the smaller of 0.001 and half the fit zoom. Ctrl or Cmd+wheel zooms at the pointer with the wheel delta clamped to plus or minus 60; keys F fits, plus or equals zooms in by 1.25, minus out by 1.25, Esc clears the selection.",
      "The minimap is a 184 x 120 px canvas with 6 px padding; a new set of frames starts at fit; opening a frame keeps the current zoom only when the frame is 20 to 90 percent of the width and at most 90 percent of the height, else it zooms to 70 percent of the room (never above 1x).",
    ]],
    ["src/web/compare.tsx", [
      "URL keys read on load: <code>compare</code> (any value turns compare on), <code>a</code> and <code>b</code> (commit, <code>none</code> or <code>WORKTREE</code>), <code>frame</code>, <code>view</code> (divider, image or source), <code>at</code> (divider position) and <code>filter</code> (comma list of classes). With no a and b the pair is the previous commit against the head, or the head against the working tree when the tree is dirty.",
      "A pending comparison is polled every 1000 ms; a changed pair or filter re-requests after 300 ms. Swap is disabled when A is none or B is the working tree; only column A offers \"No base (everything is added)\".",
      "Divider: the handle moves with Left and Right arrows, Home goes to 0 and End to 100; fit zoom is clamped between 0.01 and 1 with 48 px (width) and 72 px (height) taken off the room; the overview box is 144 x 64 px.",
      "Frame status chips and the other compare strings are generated in section 21b of the appendix; the V018 banner shows when a frame has the same source as a removed frame (a rename).",
    ]],
    ["src/web/history.tsx", [
      "<b>Branch rows</b> (Branches): the row text is \"no artifact\" when the branch has no artifact, \"checked out\" when it is the base, else \"N ahead, M behind BASE\"; BASE is the checked-out branch, or the first branch when none is checked out.",
      "<b>Compare button</b>: labelled \"Compare PICK with BASE\"; shown only when a row is picked and it is not the base; disabled when the picked branch has no artifact; it compares the base tip with the picked tip.",
      "<b>Timeline row line</b>: invalid manifest \"! invalid manifest\" (red); merge \"merge · N parents\"; first \"first version · N added\"; otherwise \"DAY · INITIALS · N frames changed\" or \"not compared yet\". A row off the first-parent line is dimmed; the open commit shows a \"viewing\" chip; \"Compare with previous\" needs a first parent, else \"No previous commit\".",
      "The commits request uses the branch sha, not its name, because a git branch name may hold characters the server's ref check refuses; the branch picker defaults to the checked-out branch; the box \"All commits (not only the first-parent line)\" re-requests with all=true.",
      "Messages: \"Loading history…\", \"No commit on this branch touches the artifact.\", \"Loading branches…\", \"No branch matches.\"; the filter matches the branch name case-insensitively.",
    ]],
    ["src/web/api.ts", [
      "The only caller of <code>/api</code>; a failed call throws an error carrying the HTTP status and the server's message (or the status text), which App.tsx maps to the 422 and generic open-failure screens.",
    ]],
    ["src/web/main.tsx, index.html", [
      "<code>main.tsx</code> mounts the app behind the auth gate; <code>index.html</code> is the single entry served for every non-API path.",
    ]],
    ["src/web/app.css, tokens.css", [
      "<code>tokens.css</code> holds the colour and type tokens; <code>app.css</code> reads them for every control. Used values are listed on the design frames.",
    ]],
  ]],
  ["Local server (src/server)", [
    ["src/server/app.ts", [
      "<b>Local repository row</b>: <code>INSERT OR IGNORE INTO repos</code> with id <code>REPO_ID</code>, owner <code>local</code>, name = the folder name, default branch <code>WORKTREE</code>, private 1, state <code>ready</code>.",
      "<b>No file watcher.</b> The plan is read at start and read again on each \"render all\" request. File hashes are cached by mtime and size, so an edit that keeps the size and lands in the same mtime tick is missed until the next change. The in-memory maps (by key, tree, compare checkouts and plans) are never trimmed.",
    ]],
    ["src/server/compare.ts", [
      "The working tree is re-planned at most every 2 s; the last 50 plans are kept in memory, oldest dropped; checkouts live as long as the data folder (<code>&lt;data&gt;/checkouts</code>).",
      "Errors: 409 <code>not_a_repository</code>; 400 <code>bad_ref</code> \"Only the newer side can be the working tree.\"; 404 <code>not_found</code> \"No such commit: &lt;ref&gt;\". A ref must match the pattern (1 to 100 characters).",
      "The commits list takes <code>limit</code> 1 to 200 (default 50), a <code>ref</code> (default HEAD) and an <code>all</code> flag. The empty tree is <code>4b825dc642cb6eb9a060e54bf8d69288fbee4904</code>.",
    ]],
    ["src/server/types.ts", ["Shared response types; the local error shape is <code>{ error, message }</code> (Appendix part 1, section 2)."]],
  ]],
  ["Hosted server (src/server/github)", [
    ["src/server/github/app.ts", [
      "<b>Requests</b>: body limit 1 MiB (the <code>/webhooks/</code> body is kept as raw bytes); CSP, nosniff and Referrer-Policy same-origin on every response; a Host other than the configured one, 127.0.0.1 or localhost gets 421 <code>BAD_HOST</code>; a session's last-seen time is written only when older than 3600 s.",
      "<b>Session gate</b>: no session gives 401 <code>UNAUTHENTICATED</code> \"Sign in with GitHub.\"; a request that is not GET or HEAD without a matching <code>x-studio-csrf</code> header gives 403 <code>CSRF</code>. <code>GET /api/me</code> sits behind the gate and returns login, name, initials and the csrf token; initials are the first letter of each whitespace-separated word of the name (or the login), at most 2, upper-cased.",
      "<b>Sign-in</b>: the state cookie <code>studio_state</code> is Path=/auth, Secure, 600 s; a bad callback redirects to <code>/?auth=denied</code>, an unavailable GitHub to <code>/?auth=unavailable</code>; the session cookie lives 90 days.",
      "<b>User token</b>: refreshed when it has 60 s or less left; refreshes are shared per user because a refresh token is single use. <code>canRead</code> is cached 60 s per user and repository; a clock moving back counts as expired; a failed check emits \"revoked\".",
      "<b>withRepo</b>: a repository the user cannot read and one that does not exist both give the same 404 <code>PROJECT_NOT_FOUND</code>; GitHub down gives 503 <code>GITHUB_UNAVAILABLE</code>; a revoked authorisation deletes the user's sessions and gives 401.",
      "<b>POST /api/repos</b>: body <code>{ fullNames }</code>, at most 50 names of at most 200 characters; names the user cannot reach through the App are skipped without an error; the installation and repository rows are upserted (state <code>cloning</code>; a <code>disconnected</code> repository goes back to <code>cloning</code>); a clone job <code>clone:&lt;id&gt;:&lt;now&gt;</code> at priority 1 is queued for rows in state cloning; the answer is 201 with the repositories.",
      "<b>Other repository routes</b>: <code>GET /api/installations</code> lists installation, account, type and repositories with an <code>added</code> flag; <code>GET /api/repos</code> skips owner <code>local</code> and unreadable repositories; <code>DELETE /api/repos/:repoId</code> is allowed only for the user who added it (else 403 <code>FORBIDDEN</code>), removes the mirror and answers 204; the events stream sends a comment <code>: ok</code>, then <code>access.revoked</code> and ends; images are <code>private, max-age=31536000, immutable</code>.",
      "<b>Access tokens</b>: <code>POST /api/tokens</code> takes a name of 1 to 80 characters and 1 to 100 repository ids, each of which the user must be able to read (else 404); the token is <code>ast_</code> plus 32 random bytes in base64url, only its hash is stored, the answer is 201 with id and token, valid 90 days. <code>DELETE /api/tokens/:id</code> answers 204 or 404 <code>TOKEN_NOT_FOUND</code>. A bearer token must match <code>ast_[A-Za-z0-9_-]{20,100}</code> and works only while its creator can still read the repositories. <code>POST /mcp</code> answers 501 <code>NOT_IMPLEMENTED</code> for a valid token and 401 otherwise.",
      "<b>Webhook order</b>: bad signature 401 <code>BAD_SIGNATURE</code>; no delivery id 400 <code>NO_DELIVERY</code>; a delivery seen before 200 <code>{ duplicate: true }</code>; invalid JSON 400 <code>BAD_JSON</code>; then the event is handled; the delivery row is written only after the handler succeeds; the answer is 202.",
      "<b>Webhook events</b>: <code>push</code> queues <code>fetch:&lt;id&gt;:&lt;delivery&gt;</code> at priority 1; installation deleted or suspended disconnects; unsuspended or created reconnects with a fetch; <code>installation_repositories</code> disconnects only the removed repositories.",
      "<b>syncRepo</b> (hosted fetch): does nothing for a missing, disconnected or installation-less repository; a revoked authorisation disconnects the repository; any other error is thrown so the job retries; on success state becomes <code>ready</code>, <code>fetchedAt</code> is set (only if not disconnected) and \"fetched\" is emitted.",
      "<b>Background tick every 60 s</b> (only when background work is on): a poll fetch per ready repository keyed <code>poll:&lt;id&gt;:&lt;floor(t/every)&gt;</code> at priority 3, where every is 60 s, or 6 h when webhooks are on; repositories disconnected for more than 30 days are purged (mirror first, then the row); webhook delivery rows older than 7 days are deleted.",
      "<b>Static files</b>: the built web app is served, and an unknown GET outside <code>/api/</code> gets <code>index.html</code>; anything else unknown is 404 <code>NOT_FOUND</code>; <code>/healthz</code> answers <code>{ ok: true }</code>.",
    ]],
    ["src/server/github/client.ts", [
      "The App token is RS256 with issued-at 60 s in the past and expiry 540 s ahead; every call times out at 10 s and sends the GitHub JSON accept header, API version 2022-11-28 and user-agent <code>artifact-studio</code>.",
      "A 401 means authorisation is gone; any other non-OK answer or a network error means GitHub is unavailable. Installation tokens are cached until 60 s before expiry; a 404 on token creation means authorisation is gone. The OAuth token call posts JSON and a reply without <code>access_token</code> means authorisation is gone. The installation list takes one page of 100.",
      "<b>canRead</b>: 404 gives false; 403 with <code>retry-after</code>, <code>x-ratelimit-remaining: 0</code> or \"rate limit\" in the body is \"unavailable\", any other 403 gives false; otherwise the repository id must equal the stored id.",
    ]],
    ["src/server/github/config.ts", [
      "Required: <code>STUDIO_TOKEN_KEY</code> (64 hex digits or base64, must decode to 32 bytes), the App private key (with <code>\\n</code> unescaped), App id, client id, client secret, webhook secret; every secret also accepts a <code>_FILE</code> variant. Optional: <code>STUDIO_PUBLIC_URL</code> (default <code>http://127.0.0.1:7420</code>, trailing slash stripped), the three GitHub URL overrides and <code>STUDIO_WEBHOOKS=1</code>. A missing variable stops start-up with \"&lt;K&gt; is not set (see deploy/README.md)\".",
    ]],
    ["src/server/github/tokens.ts, webhook.ts", [
      "Sealed values are iv (12 bytes) + tag (16 bytes) + ciphertext with AES-256-GCM; hashes are SHA-256 hex; random values are 32 bytes in base64url; the csrf token is HMAC-SHA256 of <code>csrf:&lt;sessionId&gt;</code>; every comparison is constant-time. A webhook signature is <code>sha256=</code> plus HMAC-SHA256 over the raw bytes.",
    ]],
  ]],
  ["MCP server (src/mcp)", [
    ["src/mcp/server.ts", [
      "<b>Screenshot</b>: the 1x image is used only when scale is 1 and it exists, otherwise the 2x image; scale 3 is served from the 2x render with <code>scaleApplied: 2</code>. The crop is multiplied by the applied scale, rounded and clamped (left and top within width-1 and height-1, at least 1 px), then resized to fit inside <code>maxSide</code> (default 1568, allowed 256 to 4096) without enlarging. The tool waits up to 30 s for the render.",
      "<b>Source</b>: allowed files are the frame file and the local dependencies of its render. Any other path gives <code>INVALID_ARGUMENT</code> \"Not a file of this frame: X.\" with the allowed files as the hint; a missing file, or one that resolves outside the root (for example through a symlink), gives <code>FRAME_NOT_FOUND</code> \"The file X is missing.\"; over 2 MB gives <code>TOO_LARGE</code>; a NUL byte in the first 8000 bytes returns <code>binary: true</code> with no text; <code>startLine</code> and <code>endLine</code> are clamped; dependencies carry blob and byte size.",
      "<b>inspect_elements</b>: exactly one of <code>path</code>, <code>text</code>, <code>point</code> or <code>box</code>, else <code>INVALID_ARGUMENT</code> \"Give exactly one of path, text, point or box.\" <code>path</code> is an exact match; <code>text</code> is a case-insensitive substring of 1 to 200 characters; <code>point</code> returns every node that contains it, deepest first; <code>box</code> returns the nodes fully inside it; <code>limit</code> is 1 to 50 (default 10); node text is cut to 500 characters; the result carries <code>total</code>.",
      "<b>compare</b>: a base of <code>WORKTREE</code> gives <code>INVALID_ARGUMENT</code> \"Only head can be WORKTREE.\"; the tool asks the local compare route every 300 ms until its status is <code>complete</code>, with a 60 s deadline. Route status to code: 422 gives <code>MANIFEST_INVALID</code> (hint \"validate_artifact lists every finding.\"); 404 gives <code>PAGE_NOT_FOUND</code> when a page was asked for, else <code>ARTIFACT_NOT_FOUND</code>; any other non-200 gives <code>REF_NOT_FOUND</code>. <code>get_frame_diff</code> on an unknown frame gives <code>FRAME_NOT_FOUND</code> \"No frame X on either side.\" with the closest ids.",
      "<b>list_review_comments</b> in local mode returns an empty list with the note \"Reviews live on the server; the local studio has none.\"",
    ]],
  ]],
  ["Core (src/core)", [
    ["src/core/compare/git.ts, compare.ts", [
      "Refs must match <code>^[A-Za-z0-9][A-Za-z0-9._/@^~-]{0,99}$</code>. Every git call is <code>execFile</code> without a shell, with global and system config switched off and optional locks off. Log format is hash, committer date, parents, author, subject separated by NUL. Trees are written through a scratch index; untracked files are shown with <code>--no-index</code> because <code>git diff</code> skips them.",
      "Class precedence for one frame: failed, added, removed, resized, modified, moved, source-only, unchanged; a frame is pending while a side it needs is not rendered. Changed regions come from a grid of 16 px cells, merged at doubling sizes until at most 20 remain. The pixel-statistics cache keeps 500 pairs, oldest dropped first.",
    ]],
    ["src/core/db/jobs.ts, gc.ts", [
      "Job kinds: clone, fetch, index, render, compare, gc; priorities 0 to 3. A job is retried up to 3 attempts; at most 2 renders run at once; finished jobs are kept 7 days. Queueing is an upsert on the key: it keeps the lowest priority number and restarts a failed row.",
      "Claim order: jobs whose repository has no other running job first, then priority, creation time, id. A failure schedules the next try at now + (5 &lt;&lt; attempts) seconds, so 10 s then 20 s. At start-up, running rows return to queued (fewer than 3 attempts) or fail with \"the process stopped during every attempt\". Error text is cut to 2000 characters; the worker has 4 slots and polls every 500 ms; a database error while recording a job's end is logged and not retried.",
      "<code>gc</code> keeps renders for 1 hour after last use, deletes renders no snapshot uses with their text and comparisons, deletes webhook deliveries older than 7 days and prunes finished jobs.",
    ]],
    ["src/core/db/db.ts and migrations", [
      "SQLite in WAL mode, busy timeout 5000 ms, switching to WAL is retried for up to 5 s at 20 ms steps, foreign keys on, synchronous NORMAL. Migration files match <code>^\\d+_.*\\.sql$</code>, run in numeric order, each in a <code>BEGIN IMMEDIATE</code> transaction that re-checks <code>schema_migrations</code>, so two processes opening a new data folder apply each file once. Times are stored in seconds.",
    ]],
    ["src/core/git/mirror.ts", [
      "A repository name must match <code>^[A-Za-z0-9_.][A-Za-z0-9_.-]{0,99}$</code>. Clone is bare with <code>--filter=blob:none</code>; fetch is <code>--prune +refs/heads/*:refs/heads/*</code>; the timeout is 600 s. The token travels in an <code>http.extraheader</code> Basic header and is shown as <code>***</code> in errors. A half-finished clone is removed; removing a mirror first makes read-only pack files writable.",
    ]],
    ["src/core/store/store.ts", [
      "Content-addressed files named <code>sha256:&lt;hex&gt;</code> stored at <code>&lt;dir&gt;/&lt;first 2 hex&gt;/&lt;hex&gt;</code>; a write goes to a temporary file and is renamed; storing the same content again refreshes its mtime; listing also returns temporary files.",
    ]],
    ["src/core/render (render, jobs, cache, snapshot, plantuml, diagnose)", [
      "Engine version \"1\"; frames load from the fake origin <code>http://frame.invalid</code> under a CSP of <code>script-src 'none'; form-action 'none'; frame-src 'none'; object-src 'none'; base-uri 'none'</code>. A second top-level navigation is answered 204; an asset over 10 MiB or the 201st asset is denied.",
      "Settle time 10 s, hard kill 30 s; the browser restarts every 200 frames and runs a self-check every 50. A timeout (D013) or crash (D016) is retried once, then the frame fails. Browser flags fix font hinting, turn off LCD text and GPU, hide scrollbars and force the sRGB colour profile.",
      "PlantUML runs a pinned jar with a 10 s timeout inside a sandbox profile; a snapshot holds at most 5000 nodes. The render cache has one lock table per process; candidates are found through <code>snapshot_frames</code> by source blob, without an index.",
      "<b>V012</b> (script, iframe, object, embed, <code>javascript:</code> URL, non-UTF-8 or DOCTYPE content) is an error that blocks only that frame in the render plan (<code>scan.ts</code>); the CSP above is the second layer if a script ever slipped through.",
    ]],
    ["src/core/format (scan, types, validate)", ["The validator and scanner emit the V codes in Appendix part 1, section 3; an error on one frame blocks that frame, an error on the manifest blocks the artifact."]],
    ["src/core/fixture/generate.ts", [
      "<code>--frames</code> must be a whole number from 1 to 5000, else \"--frames must be a whole number from 1 to 5000, got N.\" with the usage and exit 2. Twelve templates repeat in a grid of 10 columns, cell 2000 by 1300; output is byte-identical on every run; the command refuses a folder that is not empty (exit 2).",
    ]],
  ]],
  ["Command line (src/cli)", [
    ["src/cli/index.ts", [
      "Commands: validate, render, fixture, gc, serve, mcp, server. Defaults: port 7420, host 127.0.0.1; server data folder is <code>--data</code>, else <code>STUDIO_DATA</code>, else <code>~/.artifact-studio/server</code>; serve and mcp keep data in <code>~/.artifact-studio/&lt;folder&gt;-&lt;first 8 of sha1(dir)&gt;</code>. A busy port in <code>mcp</code> falls back to a free one; a missing <code>dist/web</code> prints a warning. In <code>mcp</code> stdout carries only the protocol; logs go to stderr.",
      "Exit codes: 0 success; 1 for validate errors, no <code>artifact.json</code> found, failed frames, or no artifact found; 2 for a bad invocation (no such directory, bad port, no <code>studio.db</code> for gc, bad configuration, non-empty fixture folder, missing environment). Every message is listed in the generated CLI table below.",
    ]],
  ]],
  ["Scripts, deploy and CI", [
    ["scripts/*.ts", [
      "<b>E1 determinism.ts</b>: renders the 12 fixture templates N times and prints one PNG hash per frame; exits 1 if a frame gave two hashes; the workflow compares two runners.",
      "<b>E3 e3.ts</b>: drags the compare divider for 10 s over two 2880 by 1800 images at 1440 by 900 and 2x, and checks the cut moved, nothing resized, keys work, <code>at=</code> restores the cut, no layout event and no frame over 16.7 ms.",
      "<b>E4 e4.ts</b>: the viewer at 5,000 frames, scripted pan and zoom; passes with at most 300 elements in the page and a median of at least 30 frames per second; renders are stubbed.",
      "<b>E8 e8.ts</b>: pixel comparison of 100 pairs of 2880 by 1800 images, each 10% different; passes when the mean is under 150 ms a pair, and equal hashes never reach pixelmatch.",
      "<b>screens.ts</b> shoots the real viewer at 1440 by 900 (canvas, frame selected, loading) into docs/screens with stubbed renders; <b>stub.ts</b> fills a data folder with fake finished renders so 5,000 frames can be driven without rendering.",
    ]],
    ["deploy/README.md, app-manifest.json, register-app.html", [
      "One-time registration: open <code>register-app.html</code> and convert the manifest with the documented curl call. Secrets live in <code>~/.artifact-studio/secrets</code> as <code>private-key.pem</code>, <code>client-secret</code>, <code>webhook-secret</code> and <code>token-key</code>. Polling fetch runs every 60 s, or every 6 h with webhooks; the webhook URL is <code>&lt;address&gt;/webhooks/github</code> and must be public https. Losing the token key signs everyone out. The session cookie is accepted over plain http only on 127.0.0.1 and localhost.",
    ]],
    [".github/workflows/ci.yml, determinism.yml", [
      "<b>ci.yml</b>: engine image pinned by digest, timeout 15 min, Java for PlantUML with a cache keyed on the PlantUML version; steps <code>npm ci</code>, typecheck, test, build, e3, e4, e8. <b>determinism.yml</b>: 12 frames rendered 20 times on two runners, then a compare job; timeout 20 min; runs when the render code, the script, the workflow or the lock file changes.",
    ]],
    ["package.json", ["Fields are generated in the table below (engines, bin, files, build, scripts)."]],
  ]],
];
