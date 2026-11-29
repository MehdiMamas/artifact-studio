# Exam set 7 grade

Code 333e8b8, canvas 1f01cf3 (src unchanged at HEAD 1f01cf3). All 40 references checked against the code; all 40 in scope. Stale keys corrected: u7-15 (server-mode body limit is 1,048,576 at github/app.ts:86, not 1,000,000 at app.ts:188), u7-37 (scan.ts:123-133) and u7-38 (scan.ts:145-156). The note-based citations (ci.yml, config.ts, 001_init.sql, scan.ts BOM bytes, app-manifest.json) were re-read and match.

**Result: FAIL** (4 canvas errors, 0 decision gaps).

Totals: 17 full, 21 partial, 2 miss. Taker misses 6 (15.0%; fact was on the canvas), trivia 13, decision gaps 0, canvas errors 4.

## Canvas errors
- u7-01 (v2-UiComponents (Minimap row)): Canvas says minimap frames are drawn as rectangles in change colour during compare. Code Canvas.tsx:160-177 fills frames in the border colour at alpha 0.5 (no change marks) and strokes the view rectangle in the accent colour; a click jumps the view (pointerUp only, no drag, no collapse), so the listed 'dragging viewport / collapsed' states are not built. The taker repeated the wrong fact. Fix: say frames are neutral, only the view is accent, click-only.
- u7-21 (v2-RenderSpec (Render key block)): Canvas writes the key line as engine: + ENGINE_VERSION (an integer). Code render.ts:200,300 and cache.ts:54 hash the full engine id string (STUDIO_ENGINE or local-<platform>-chromium-<ver>, plus +r1). A rebuilder following the block builds a different key. Fix: state engine:<engine id>+r<ENGINE_VERSION>.
- u7-26 (v2-RenderSpec): Same root as u7-21: the canvas says ENGINE_VERSION is the integer in the key and omits the +r1 suffix on the engine id. The answer repeated it.
- u7-33 (v2-Decisions2): Canvas says the App is subscribed to push and installation events. deploy/app-manifest.json has default_events [push] only, as v2-AppendixKeys shows. The answer listed installation and installation_repositories. It also omitted name, public false, request_oauth_on_install false and the CHANGE-ME placeholders (on AppendixKeys). Fix: say the manifest subscribes to push; installation events are handled but not requested.

## Decision gaps
None.

## Trivia (residual list)
- u7-05 (-): Key: 400-id cap, nearest first. Not on the canvas.
- u7-06 (-): Key: total>0 condition and reset of both counters with a zero-progress event. Not on the canvas.
- u7-07 (-): Key: toolbar Compare button disabled until a snapshot exists. Play is right; the disabled state is not stated.
- u7-08 (-): Key: section filter resets on a page switch (App.tsx:88). Not on the canvas, which lists the strings only. Borderline: could be read as a decision gap; kept as trivia because it is a one-line state reset.
- u7-11 (-): Key: cached means frames not in the queued state (rendered or failed). Meaning not on the canvas; the rest is right.
- u7-14 (-): Key: before asks min(200, limit+1) and drops the before sha. Limits are right; mechanism not stated.
- u7-19 (-): Key: reset to 0 plus a zero-progress event at done >= total. Not on the canvas.
- u7-25 (-): Key: gzip level 9 and the 1x and thumb resize widths. Four blobs are right; level and widths not stated.
- u7-30 (-): Key: 6,400 distinct. Viewport 1440x900 is right; the count is not on the canvas.
- u7-35 (v2-Deployment): Key: ci.yml token has contents: read only. The canvas gives triggers and Node 24 but never states the workflow permissions (grep of all boards). The answer said not in canvas, correctly. Risk: security setting, kept as trivia.
- u7-38 (-): Key: leading C0 characters and spaces, and tab/CR/LF anywhere, are stripped before the scheme check (scan.ts:145-156 corrected). Not on the canvas; the 32 kB data: cap is.
- u7-39 (-): Key: strict inequality (touching edges do not overlap), reported on the later frame. V011 message and warning level are on the canvas; these two are not.
- u7-40 (-): Key: V020 and V004 plus the later artifact pages emptied. Rules right; the emptied pages are not stated.

## Taker misses (findability)
- u7-15 (v2-AppendixKeys): Key corrected: server-mode body limit is 1,048,576 at src/server/github/app.ts:86 (the key had 1,000,000 at server/app.ts:188, the local server). The right line is on the canvas; the answer missed it.
- u7-28 (v2-CoverageBuilt (github/config.ts row)): Default public URL with trailing slash trimmed, STUDIO_WEBHOOKS=1, _FILE secrets, \n unescape and the 32-byte token key are on the canvas; the answer gave only part.
- u7-31 (v2-Poc / v2-Deployment): Pinned container by digest, --ipc=host and the 15 minute timeout are on the canvas; the answer left out ipc and the timeout and gave determinism.yml facts.
- u7-32 (v2-AppendixData / v2-Poc): Cache path (XDG_CACHE_HOME, plantuml-mit-<version>.jar) is on the canvas; the answer missed it.
- u7-36 (v2-Manifest): src max 240 and the frames/[^\\]+ pattern, note 500, state and additionalProperties are on v2-Manifest; the answer missed some limits and gave a loose pattern.
- u7-37 (v2-Appendix): V013 for !include in PlantUML is on v2-Appendix; the answer omitted it from the pre-reference refusals. Key lines corrected to scan.ts:123-133.

## Full
u7-02, u7-03, u7-04, u7-09, u7-10, u7-12, u7-13, u7-16, u7-17, u7-18, u7-20, u7-22, u7-23, u7-24, u7-27, u7-29, u7-34
