# Exam set 2 grade (code 0abf5d1, canvas e45e924)

Full 16, partial 24, miss 2, excluded 0. Canvas errors 3, decision gaps 8, trivia 16, taker misses 1. All 42 references checked against code: none bad (the loose citations on FK cascade, primary keys, manifest and CI questions hold up).

Not a pass: a fresh set needs zero canvas errors and zero decision gaps.

| Q | Grade | Kind | Frame | Missing |
|---|---|---|---|---|
| u2-01 | partial | trivia | v2-AppendixData constants / v2-UiComponents rail | No sentence that sections start collapsed above 300 frames; constants ROW 32, OVERSCAN 8, COLLAPSE_ABOVE 300 are on the canvas and the taker inferred correctly. Fact: Sections collapsed when frames > 300; 32 px rows, 8 overscan (src/web/App.tsx:11-14,357). |
| u2-02 | partial | trivia | v2-Endpoints search row | Missing: previous request aborted, text trimmed and cut to 100. Fact: Debounce 150 ms, abort previous, q.trim().slice(0,100), maxLength 100 (src/web/App.tsx:122-126,387). |
| u2-03 | partial | trivia | v2-Endpoints events row | SSE batching every 100 ms and the once-per-id 150 ms debounced render call are not stated. Fact: Batch 100 ms (App.tsx:111); render call debounced 150 ms once per frame id (App.tsx:151-160). |
| u2-04 | partial | decision gap | v2-UiComponents canvas states | Drawn state of ok, failed, queued rectangles is not on the canvas; the tier thresholds are right. Fact: Rect alpha 0.4 ok, 0.5 failed, 1 queued, fills muted/error/line (src/web/Canvas.tsx:133-135); tiers 256 / frame width (Canvas.tsx:109). |
| u2-05 | partial | trivia | v2-AppendixData compare screen | 1 s re-poll of a pending compare and 300 ms refresh after a compare event not stated. Fact: compare.tsx:90 (1000 ms), :105 (300 ms). |
| u2-06 | partial | canvas error | v2-ScreenManifestInvalid | The 'Invalid manifest' screen is a To-be hosted design (table of findings, link to last valid commit) with no planned/built label, so the taker took it as built. As built the viewer shows title 'This artifact is not valid' (422) or 'Could not open the artifact', max 8 findings. Fact: src/web/App.tsx:95 (.slice(0,8)). |
| u2-07 | full |  |  |  |
| u2-08 | partial | trivia | v2-AppendixData CLI exit table | Exact 'no artifact.json found' message and stderr/--json split not stated. Fact: src/cli/index.ts:154; unpinned note when engine id starts local-. |
| u2-09 | partial | trivia | v2-AppendixData section 11 | Answer omitted exit 2 for a thrown error, that warnings alone do not fail, and the --json shape. The exit table is on the canvas (taker miss). Fact: src/cli/index.ts:159-194. |
| u2-10 | partial | trivia | v2-Endpoints / Routes | Malformed link answer (404 'No such link.') and accepted forms c/<40 hex>, compare/<a/none>...<b>, optional /f/<frame> not stated. Fact: src/server/app.ts:425-433. |
| u2-11 | miss | decision gap | v2-Errors / v2-Endpoints compare rows | Non-git folder behaviour is not stated, so nobody can build the 409 path or the empty commits list. Fact: 409 not_a_repository 'This folder is not inside a git repository, so there is nothing to compare.' (src/server/compare.ts:78); /commits returns {git:false,dirty:false,commits:[]} (:238); MCP REF_NOT_FOUND hint 'Use ref WORKTREE, or commit the folder.' (src/mcp/server.ts:108). |
| u2-12 | partial | decision gap | v2-Errors / v2-Endpoints compare | WORKTREE as the older side and unknown commit statuses missing. Fact: 400 bad_ref 'Only the newer side can be the working tree.' (src/server/compare.ts:84); 404 not_found 'No such commit: <ref>' (:89); MCP INVALID_ARGUMENT 'Only head can be WORKTREE.' (src/mcp/server.ts:443). |
| u2-13 | partial | decision gap | v2-Diffing classification table | Canvas has 8 classes and no 'pending' class; the taker's order omits it, and stats are said to be modified-only. Fact: Order failed, added, removed, resized, pending, modified, moved, source-only, unchanged (src/core/compare/compare.ts:48-58); pixel stats for ok+ok, same size, PNG on both, hash differs (:63). |
| u2-14 | partial | trivia | v2-Diffing algorithm | Missing: threshold 0 with antialiased counted, cell-doubling merge (about 16 px) down to 20 regions, whole frame changed on size mismatch, 500-pair cache. Fact: src/core/compare/compare.ts:62-63,76-100,121. |
| u2-15 | partial | canvas error | v2-Endpoints GET R/commits | Canvas says limit <= 100 and lists fields sha, parents, message, author, date, valid, changedFrames; code differs. Fact: limit 1-200, default 50, ref default HEAD; commit fields include kind (invalid/merge/first), frames, changed, side (src/server/compare.ts:226-240). |
| u2-16 | partial | decision gap | v2-Performance cache / v2-Diffing | Cache-write condition and in-memory plan rules not on canvas; only the table key was given. Fact: Stored only when neither side is the working tree and nothing is queued, else status pending {done,total}; working-tree plan re-planned at most every 2 s; 50 commit plans in memory, oldest dropped; checkouts in <data>/checkouts (src/server/compare.ts:95-108,301,315-320). |
| u2-17 | partial | trivia | v2-Endpoints search row | As-built hit field list and ranking weights, Server-Timing header, FTS prefix terms. Fact: Response {q,total,frames[{id,title,section,w,h,field,snippet}]}; rank title 0, id 1, section 2, text 3 (src/server/app.ts:293-334). |
| u2-18 | partial | trivia | v2-Endpoints events row | Initial progress event on connect and event names progress/frame/compare as built (the taker gave the planned replay design). Fact: send progress {done,total} on connect; ': keep-alive' every 25 s (src/server/app.ts:440-454). |
| u2-19 | partial | trivia | v2-Endpoints webhook row | Canvas lists bad JSON before repeat delivery; code checks duplicate before JSON. The taker's claim that the appendix lists JSON, delivery, signature was not found (the appendix lists error ids only), so no real contradiction. Fact: Order: signature 401, delivery header 400, duplicate 200 {duplicate:true}, JSON 400; success 202; delivery id stored after success (src/server/github/app.ts:388-424). |
| u2-20 | full |  |  |  |
| u2-21 | full |  |  |  |
| u2-22 | partial | trivia | v2-Security | GitHub 403 rate-limit rule (retry-after, x-ratelimit-remaining 0, 'rate limit' text) gives GithubUnavailable and 503; 404 means no access. Fact: src/server/github/client.ts:125-130. |
| u2-23 | miss | decision gap | v2-Performance jobs | After a successful working-tree render that is already stale, the worker queues one ':again' render at priority 3, once per chain. Not on any frame; a rebuild would leave stale frames or loop. Fact: src/server/app.ts:124-135. |
| u2-24 | full | canvas error | v2-Errors plan text / v2-Performance | Taker answered correctly, but the canvas contradicts itself: Errors says clone/fetch backoff 1 s, 4 s, 16 s and Performance says running rows go back to queued, while as built is 10 s, 20 s and a cut-short run counts as an attempt. The appendix-wins rule mitigates it; the plan text is not labelled planned. Fact: Backoff 5 << attempts s, 3 attempts; running rows return to queued and count (src/core/db/jobs.ts:77-85). |
| u2-25 | full |  |  |  |
| u2-26 | partial | trivia | v2-Operations installation events | installation_repositories as built: removal disconnects only the named repos. Fact: src/server/github/app.ts:402-421. |
| u2-27 | full |  |  |  |
| u2-28 | full |  |  |  |
| u2-29 | full |  |  |  |
| u2-30 | full |  |  |  |
| u2-31 | partial | decision gap | v2-Schema / v2-Performance cache | Taker says a failed render is a renders row with state failed; code never writes one. A failure leaves a snapshot_frames row with null renderKey and state failed; a hit needs the same engine, size, source blob, unchanged local deps and state ok, with a per-key in-process lock. Fact: src/core/render/cache.ts:28-57,91-94. |
| u2-32 | full |  |  |  |
| u2-33 | full |  |  |  |
| u2-34 | full |  |  |  |
| u2-35 | partial | trivia | v2-MCP tools | Exact INVALID_ARGUMENT message and hint listing artifact ids when several artifacts and none named (no match for it on the canvas). Fact: src/mcp/server.ts:118-126: 'This folder has more than one artifact; say which.' path [artifact]. |
| u2-36 | full |  |  |  |
| u2-37 | full |  |  |  |
| u2-38 | partial | decision gap | v2-Security / v2-Deployment | How the token reaches git (http.extraheader Basic header, global/system config off, no prompt, 600 s timeout, token masked as *** in errors) is not on the canvas; security-relevant. Fact: git clone --bare --filter=blob:none, fetch --prune +refs/heads/*:refs/heads/* (src/core/git/mirror.ts:12-27). |
| u2-39 | full |  |  |  |
| u2-40 | partial | trivia | v2-Deployment CI | Workflow triggers (src/core/render/**, scripts/determinism.ts, workflow, package-lock; dispatch), 12 frames x 20 on two runners, timeouts 20/15 min. Canvas M1 says a 30-frame set (a test goal, not the workflow). Fact: determinism.yml:1-14; ci.yml:9-16. |
| u2-41 | partial | trivia | v2-Progress | Issue number tracking the hosted-viewer gap is not on the canvas; substance was right. Fact: Open issue #29 '[M5] Hosted mode has no viewer'; /api/local local only (src/server/app.ts:205-207,436; src/web/App.tsx:57). |
| u2-42 | full |  |  |  |
