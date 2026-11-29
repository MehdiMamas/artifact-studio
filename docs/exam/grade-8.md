# Exam set 8 grade

Code 8f3cd45, canvas 8f3cd45 (live v31). All 40 references checked against the code; all 40 in scope. Stale keys corrected: u8-09, u8-22, u8-23 (gc.ts line cites), u8-16, u8-17, u8-18 (jobs.ts line cites), u8-13 (queued and cached are counts of enqueued and already-rendered frames), u8-14 (hosted /img has no size query, serves the 2x PNG only, repoId up to 12 digits), u8-15 (clone job enqueued only for rows in state cloning).

**Result: PASS** (0 canvas errors, 0 decision gaps).

Totals: 28 full, 12 partial, 0 miss. Taker misses 5 (12.5%; fact was on the canvas), trivia 7, decision gaps 0, canvas errors 0.

## Canvas errors
None.

## Decision gaps
None.

## Trivia (residual list)
- u8-01 (-): Key: a section holding the selected frame stays open above 300 frames (App.tsx:359). Canvas states collapse above 300, 32 px rows, 8 overscan but not the exception.
- u8-11 (-): Key: lastChanged is the source file mtime, empty if gone (app.ts:254-283). Canvas lists the field without defining it.
- u8-13 (-): Key: cached = already rendered, queued = enqueued rest (app.ts:388-423). Counts not defined on the canvas.
- u8-16 (-): Key: claim also requires runAfter passed and adds 1 to attempts (jobs.ts:46-61). Not on the canvas.
- u8-27 (-): Key: mcp stops when stdin ends (cli/index.ts:107). No board states it.
- u8-31 (-): Key: secrets are written as files under ~/.artifact-studio/secrets with umask 077 plus a generated token key. The canvas Deploy board stops at the exchange step.
- u8-40 (-): Key: chip shows while total > 0; both counters reset at done >= total (app.ts:135-140). Reset not on the canvas.

## Taker misses (findability)
- u8-05 (-): Canvas AppendixKeys lists Render failed, Not rendered yet (App.tsx:485); the answer did not give None or the message list, and omitted the code-message findings.
- u8-08 (-): Default folder fixture-N and the success line are in AppendixKeys (cli/index.ts:23,35); the answer omitted them.
- u8-09 (-): gc output format and the no studio.db message are in AppendixKeys (cli/index.ts:43,49); the answer paraphrased the message and left out frame_text and comparisons.
- u8-29 (-): URL shape /local/a/ARTIFACT/c/SHA is on v2-Appendix and v2-Endpoints; the answer omitted it and the compare, frame and comment forms.
- u8-37 (-): canRead cached 60 s per user and repository is on v2-CoverageBuilt; the answer omitted it.

## Out of scope
None.

## Full
u8-02, u8-03, u8-04, u8-06, u8-07, u8-10, u8-12, u8-14, u8-15, u8-17, u8-18, u8-19, u8-20, u8-21, u8-22, u8-23, u8-24, u8-25, u8-26, u8-28, u8-30, u8-32, u8-33, u8-34, u8-35, u8-36, u8-38, u8-39
