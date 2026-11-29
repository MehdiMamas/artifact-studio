# Exam set 6 grade

Code 69a753f, canvas 7a97d77 (questions-only commit; same blueprint). All 40 references checked against the code; all 40 in scope. Stale keys corrected: u6-02 (chip wording), u6-04 and u6-06 (line numbers), u6-32 (lines and the manual trigger), u6-34 (wording), u6-35 (source). The least-checked refs (compare.tsx 112/121/281, cli 93/97, mcp 246/377-380, deploy/README.md:8, package.json) match the code.

**Result: FAIL** (2 canvas errors, 0 decision gaps).

Totals: 27 full, 12 partial, 1 miss. Taker misses 10 (fact was on the canvas; 25.0%), trivia 1, decision gaps 0, canvas errors 2.

## Canvas errors
- u6-02 (v2-CoverageBuilt): Canvas says a changed pair or filter re-requests after 300 ms. Code: compare.tsx:80-97 refetches at once on a pair change (deps client, artifact, page, pair, tick; no debounce); only the server compare event is debounced 300 ms (:100-106). The 1000 ms pending retry and the "Rendering done of total frames" chip (:205) are right. Fix: say a pair change refetches at once and only the event is debounced 300 ms.
- u6-04 (v2-Diffing (Comparison canvas row), v2-UiComponents): Canvas says removed frames are drawn at 60% opacity and a moved frame has a dashed outline with an arrow. Code: Canvas.tsx:126-145 gives ghost and moved frames a dashed stroke, no opacity change for removed frames (0.35 is dim only) and no arrow; compare.tsx:124 sorts removed frames last and :131 makes the ghost "(was here)". The taker repeated the wrong fact. Fix both boards.

## Decision gaps
None.

## Trivia (residual list)
- u6-34 (v2-Deploy): Key: losing the token key signs everyone out and the stored GitHub tokens can no longer be read. The canvas has the sign-out; the unreadable stored tokens are not stated.

## Taker misses (findability)
- u6-03 (v2-Diffing / v2-UiComponents): Divider only for modified or resized frames present on both sides (compare.tsx:281) is on the canvas; the answer said not in canvas.
- u6-08 (v2-CoverageBuilt (cli/index.ts row)): One stderr line per frame and exit 1 on a failed frame, a stopped artifact or nothing rendered (cli/index.ts:90-101) are on the canvas; the answer gave exit codes but said the line was not there.
- u6-09 (v2-Mcp): get_link refusals (mcp/server.ts:502-503): NOT_COMMITTED also when compareBase is the working tree, and INVALID_ARGUMENT for a comment link without a frame, are on the canvas; the answer gave only the first.
- u6-13 (v2-Endpoints / v2-CoverageBuilt (compare.ts row)): No base means the git empty tree, so all frames show as added (server/compare.ts:68, 240); on the canvas, the answer said not in canvas.
- u6-18 (v2-RenderSpec): renderAll chunks of 200 frames with a browser restart, every 50th frame rendered twice and a differing PNG giving D014 (render.ts:27-30, 215-226) are on the canvas; the answer gave other limits and said nothing of D014.
- u6-31 (v2-Deployment (CI workflows row)): Triggers (push to main and every PR), read-only permissions, container, STUDIO_ENGINE digest and Node 24 are on the canvas; the answer left out the triggers, permissions and Node 24.
- u6-32 (v2-Deployment (CI workflows row)): Manual dispatch trigger and the two identical jobs a and b whose sha256 digests the compare job checks are on the canvas; the answer gave 12 frames, 20 renders and the paths only.
- u6-33 (v2-CoverageBuilt / v2-Deploy): Webhooks need a public https address is on the canvas; the answer omitted it.
- u6-35 (v2-Deploy / deploy/README.md:8): The /github-app-created?code= redirect whose code is copied into setup (deploy/README.md:8-15) is on the canvas; the answer described the manifest and secrets but not that flow.
- u6-39 (v2-AppendixKeys / v2-Diffing): The class list including pending and the rule that modified is by PNG hash with no tolerance are on the canvas; the answer gave pending only in brackets and no hash rule.

## Full
u6-01, u6-05, u6-06, u6-07, u6-10, u6-11, u6-12, u6-14, u6-15, u6-16, u6-17, u6-19, u6-20, u6-21, u6-22, u6-23, u6-24, u6-25, u6-26, u6-27, u6-28, u6-29, u6-30, u6-36, u6-37, u6-38, u6-40
