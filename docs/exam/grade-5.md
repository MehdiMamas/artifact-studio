# Exam set 5 grade

Code 4309840, canvas a1cf882 (questions-only commit; same blueprint). All 40 references checked against the code: 1 stale key corrected (u5-37: STUDIO_PUBLIC_URL is optional, config.ts:44 defaults to http://127.0.0.1:7420); all 40 in scope.

**Result: FAIL** (1 canvas error, 0 decision gaps).

Totals: 20 full, 20 partial, 0 miss. Taker misses 10 (fact was on the canvas; 25.0%), trivia 9, decision gaps 0, canvas errors 1.

## Canvas errors
- u5-06 (v2-Endpoints, v2-SeqGitHub): Canvas says the callback does '302 to return, or /welcome on first sign-in' and that start takes a return path. Code: the callback ends with .redirect('/') (app.ts:214) and /auth/github/start takes no return parameter. The taker repeated the wrong fact. Fix both boards to say: redirect to /, no return parameter.

## Decision gaps
None.

## Trivia (residual list)
- u5-02 (v2-CoverageBuilt (Keys as built)): Enter does nothing while a button has focus or a mode is open, and single keys are ignored while help is open (App.tsx:188-206). Canvas lists the keys and the typing/modifier rule but not these guards.
- u5-03 (v2-CoverageBuilt (Keys as built)): I, S, H also open the side panel when it is collapsed and need a selected frame (App.tsx:203-206). Canvas says only 'Open the Inspect, Source or History tab'.
- u5-10 (v2-Endpoints): Revoke only sets revokedAt where id and userId match and revokedAt is null; the row stays and a second revoke is also 404 (app.ts:348-353). Canvas has the columns and the 404, not this rule.
- u5-14 (v2-Endpoints): Each repo on a token counts only while connected and readable by the creator; a token with no surviving repo is rejected; lastUsedAt is updated (app.ts:355-370). Canvas has the creator-can-read rule only.
- u5-18 (v2-CoverageBuilt (jobs.ts row)): Enqueue on a queued, running or done job keeps it (a waiting one takes the smaller priority number); failed resets attempts, runAfter, error, endedAt (jobs.ts:32-43). Canvas has the upsert and failed restart, not the per-state rules.
- u5-26 (v2-CoverageBuilt (store.ts row)): A repeat put touches the file mtime so the gc grace keeps it; path() throws on a non-hash name (store.ts:11-37). Canvas has the layout and tmp-then-rename.
- u5-33 (v2-CoverageBuilt (cli/index.ts row)): Known limit: serve and mcp on the same folder are two writers on one database, so run one (index.ts:94-100). Canvas has stdio-only stdout and the 127.0.0.1 viewer.
- u5-35 (v2-CoverageBuilt (cli/index.ts row)): SIGINT/SIGTERM close the app, worker and database and exit 0 (index.ts:58-82). Not on the canvas.
- u5-39 (v2-CoverageBuilt (determinism.yml row)): 12 frames per runner and the compare job requiring both digests non-empty and equal (determinism.yml). Canvas has two runners, 20 renders and the trigger paths.

## Taker misses (findability)
- u5-05: Esc clears the selection and the wheel factor (clamped to plus or minus 60) are on the canvas; the answer left both out.
- u5-07: Canvas has /?auth=denied for a bad callback and /?auth=unavailable for GitHub down. The answer mixed the API-side 401 into the callback case and omitted that other errors are rethrown as 500 (trivia).
- u5-11: CSP (frame-ancestors none), nosniff and Referrer-Policy same-origin on every response are on the canvas next to BAD_HOST; the answer gave only 421.
- u5-24: installation_repositories removed disconnects only those repos, and unsuspend/created reconnects; both are on the canvas. The answer omitted the installation_repositories case.
- u5-27: The build step that copies the .sql files into dist/core/db/migrations (cpSync) is on the canvas; the answer left it out.
- u5-32: Default port 7420 and exit code 2 on a bad directory or port are on the canvas; the answer left them out and said the reason was not there.
- u5-34: The success line 'removed N render(s), N store file(s) (X.X MB), N finished job(s)' and the default folder 'data' are in the canvas code excerpt; the answer gave only the error.
- u5-36: Name, public false, default_events push, request_oauth_on_install false, CHANGE-ME placeholder URLs and the webhook path are in the manifest excerpt on the canvas; the answer gave only part.
- u5-38: Playwright image, Node 24, cache key plantuml-1.2026.10, the step order and the E3/E4/E8 names are on the canvas; the answer left out the cache key and what E3, E4, E8 test.
- u5-40: The studio script is node src/cli/index.ts (TypeScript run directly by Node 24, no transpile step); that is on the canvas, the answer gave the scripts but not this.

## Full
u5-01, u5-04, u5-08, u5-09, u5-12, u5-13, u5-15, u5-16, u5-17, u5-19, u5-20, u5-21, u5-22, u5-23, u5-25, u5-28, u5-29, u5-30, u5-31, u5-37
