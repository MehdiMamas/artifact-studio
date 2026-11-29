# Exam set 4 grade

Code 0abf5d1, canvas cfd87a9. All 40 references checked against the code: none excluded.

**Result: FAIL** (0 canvas errors, 2 decision gaps).

Totals: 27 full, 11 partial, 2 miss. Taker misses 6 (fact was on the canvas; 15.0%), trivia 5, decision gaps 2.

## Decision gaps
- u4-04 (v2-ScreenBranches / v2-CoverageBuilt): Built branch row shows "no artifact" (Compare disabled), "checked out" for the base, else "<ahead> ahead, <behind> behind <base>" where base is the checked-out branch (history.tsx:95,108). Canvas only plans ahead/behind vs the DEFAULT branch plus head SHA (v2-Endpoints) and shows "(viewing)"; a rebuilder would compute a different baseline and enable Compare on artifact-less branches.
- u4-14 (v2-CoverageBuilt (github/client.ts row) or v2-SeqGitHub): App JWT carries iss = the GitHub App id (client.ts:51), alg RS256, iat now-60, exp now+540. Canvas has RS256 and the times but not iss; a JWT without iss is rejected by GitHub.

## Trivia (residual list)
- u4-02 (v2-ScreenTimeline): Row text is user-facing copy: design frame wording differs from built "<day> · <initials> · not compared yet" (history.tsx:16). Same meaning, no behaviour change.
- u4-03 (v2-ScreenTimeline): Empty-state copy "No commit on this branch touches the artifact." (history.tsx:59); the state itself is on the canvas, only the wording is missing.
- u4-05 (v2-CoverageBuilt): Disabled-control titles ("Hi-res renders arrive with GitHub mode" inspect.tsx:154, "Comments need GitHub mode" App.tsx:465, copy-link title App.tsx:491, Working tree pill App.tsx:263) are copy; the disabled controls and pill are on the canvas. Key omits Render at 3x; the taker was right.
- u4-09 (v2-Manifest / v2-AppendixData): V018 only fires when --base is given (validate.ts:40, cli index.ts). Canvas lists --base and V018 but not the condition. Residual.
- u4-22 (v2-CoverageBuiltCore): Reason for the chmod before removing a mirror is Windows read-only pack files (mirror.ts:31). Behaviour (make writable first) is on the canvas; the reason is not.

## Taker misses (findability)
- u4-19: Git env vars are on v2-Security.
- u4-27: UNIQUE on users.githubId and agent_tokens.tokenHash are on both frames.
- u4-33: Stopped-artifact exit 1 (index.ts:156) in v2-AppendixData; "(unpinned)" in v2-RenderSpec.
- u4-36: Private key 
 unescaping is in the config.ts row of v2-CoverageBuilt.
- u4-38: Image, --ipc=host, cache path and key in v2-Poc; 15 min timeout in v2-Deployment.
- u4-40: 17.5 ms, 50 distinct image URLs, 2880x1800 in v2-Poc; 44 px hit area in v2-Diffing. E8 0.01 ratio (e8.ts) is not on the canvas: residual trivia.

## Full
u4-01, u4-06, u4-07, u4-08, u4-10, u4-11, u4-12, u4-13, u4-15, u4-16, u4-17, u4-18, u4-20, u4-21, u4-23, u4-24, u4-25, u4-26, u4-28, u4-29, u4-30, u4-31, u4-32, u4-34, u4-35, u4-37, u4-39
