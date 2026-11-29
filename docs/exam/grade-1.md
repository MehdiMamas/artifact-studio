# Exam set 1 grade (code 0abf5d1, canvas 422a9d6)

Full 14, partial 24, miss 2, excluded 0. Canvas errors 5, decision gaps 18, trivia 3, taker misses (fact was on canvas) 6. All 40 references checked against code: none bad.

| Q | Grade | Kind | Frame | Missing |
|---|---|---|---|---|
| Q01 | partial | decision gap | Decisions / Performance (canvas DOM bound) | Answer states ~300 real elements; code caps real DOM frames at 160 and only frames >=120 px wide; max zoom 8 not tied to it. Constants exist only in AppendixData, unreconciled with the 300 on Decisions. |
| Q02 | miss | canvas error | UiComponents keyboard map (mark planned vs built) | Answer lists a planned key map (Space-drag, 1/0/2, arrows, Tab, [ ], C, M) as fact. Built canvas keys are f, Esc, + / =, -, Ctrl/Cmd+wheel; canvas has no as-built key frame. |
| Q03 | partial | decision gap | ScreenSearch / UiComponents | Missing ArrowUp/ArrowDown cycling the active hit (wrap) and non-matching frames dimmed. 150 ms, 100 results, / and Ctrl+K correct. |
| Q04 | partial | canvas error | UiComponents keyboard map | Answer adds 'M' key: no such key; built keys are I, S, H only. Esc order and '?' shortcuts dialog not given. |
| Q05 | partial | decision gap | Diffing / ScreenSlider | Missed Zoom tabs Fit/100%/200%, URL param `at` keeping divider position, parent picker for merge commits. Slider role and keys correct. |
| Q06 | partial | trivia | Diffing / ScreenCompare message table | Exact strings missing for the unchanged-pixels, not-rendered and removed/moved cases. |
| Q07 | partial | decision gap | Appendix (CLI exit codes table) | Exit codes given only as '0 or 1'. Missing: 0 when no errors (warnings pass); 1 on any error or no artifact.json found; 2 for missing directory / thrown error. |
| Q08 | partial | decision gap | Appendix (CLI exit codes table) | Fail conditions missing: exit 1 if any frame failed or none found; 2 missing dir; default out dir. |
| Q09 | partial | decision gap | Appendix (CLI) | Missing guard: refuses a non-empty output folder with exit 2; default folder name. |
| Q10 | full |  |  | Taker resolved the .studio/ contradiction correctly. |
| Q11 | partial | decision gap | ScreenSettingsAccess / Endpoints / Security | Missing request limits (name 1-80, repoIds 1-100), 201 {id, token}, DELETE 204, 404 TOKEN_NOT_FOUND. UI flow, ast_ prefix, 90 days, Bearer correct. |
| Q12 | full |  |  |  |
| Q13 | full |  |  |  |
| Q14 | miss | canvas error | Endpoints render row (as built) | Canvas row is wrong vs code: lists `ref` in body and `jobId` in response; invalid artifact is 404 not 422. Taker said not in canvas though the row exists, and gave 422. |
| Q15 | partial | canvas error | Endpoints /img row | Missed size=thumb/1x/2x (2x default) because canvas lists size=snapshot on /img, which does not exist. |
| Q16 | full |  |  | Codes and statuses match; triggers abbreviated. |
| Q17 | partial | decision gap | Security (as-built headers) | As-built headers answered not in canvas. Missing nosniff, Referrer-Policy same-origin, trustProxy false, body limit. |
| Q18 | full |  |  |  |
| Q19 | full |  |  |  |
| Q20 | full |  |  |  |
| Q21 | full |  |  |  |
| Q22 | partial | trivia | AppendixData constants | Missing worker slots 4 and idle poll 500 ms. MAX_RENDERS 2 correct. |
| Q23 | partial | decision gap | Deploy / Performance (freshness) | Missing: tick every 60 s enqueues poll jobs at priority 3; push webhook enqueues priority 1 fetch; tick purges disconnected repos and old deliveries. |
| Q24 | partial | decision gap | Deploy / RenderSpec (gc) | Missing frame_text, comparisons with unrendered side, webhook deliveries; exit 2 when no studio.db. Planned 90-day rule is not built. |
| Q25 | partial | decision gap | ErSchema / AppendixData | Missing synchronous NORMAL, busy timeout, WAL switch retry, migrations in BEGIN IMMEDIATE. |
| Q26 | full |  |  |  |
| Q27 | partial | canvas error | RenderSpec store layout | Canvas shows store paths with .png/.json.gz extensions; real store files have no extension. |
| Q28 | full |  |  |  |
| Q29 | full |  |  | Key says cascade 'in every table'; frame_text (FTS5) has no FK and is cleaned by gc (gc.ts:21), minor key imprecision. |
| Q30 | partial | decision gap | Security | Missing sealed layout iv 12 + tag 16 + ciphertext and lastSeenAt refresh rule. |
| Q31 | full |  |  |  |
| Q32 | full |  |  |  |
| Q33 | full |  |  | Strict schemas not mentioned, minor. |
| Q34 | partial | decision gap | Deploy / Appendix | Bad option values (port not integer 0..65535, config failure) exit 2. |
| Q35 | partial | decision gap | RenderSpec / Security | Missing jar cache dir (XDG_CACHE_HOME or ~/.cache), STUDIO_PLANTUML_JAR not hash-checked, Java 17+ headless. D016 retry detail not verified. |
| Q36 | partial | decision gap | Deploy / Security | Missing redirect /github-app-created, webhook /webhooks/github, one-time code valid 1 hour. |
| Q37 | partial | decision gap | AppendixData / Deploy | Missing STUDIO_PUBLIC_URL default and secret files location under umask 077; variable list correct. |
| Q38 | partial | decision gap | Deploy / Security | Missing: losing STUDIO_TOKEN_KEY signs everyone out; cookie works over http only on localhost; webhooks need public https. |
| Q39 | partial | decision gap | RenderSpec / Deploy (CI) | Missing --ipc=host, default-jre-headless, cached PlantUML jar; Node 24 is on canvas (taker miss). |
| Q40 | partial | trivia | Poc | E4 distinct-image-URLs >=50 rule missing; E3 states 16 ms but code counts frames over 17.5 ms. |
