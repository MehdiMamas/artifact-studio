# Clear frame states, logs Claude can read, a feedback button

Status: **planned, waiting for Mehdi's yes.** Follows [keep-last-image.md](keep-last-image.md).

## What Mehdi asked (2026-12-04)

> "we need to make it so that "under construction" and "not rendered yet" are different. so that we would knowexactly if something is not rendered, for an issue"
> "do yo usave logs...etc if at some point i say "i have an issue" can u take logs and figure out the issue?"
> "where is the feedback button?"

## What exists today

- **Frame states** (`src/web/Canvas.tsx:592`): an image with no tag (rendered), an old image tagged "updating" (#98), red (failed, no reason shown), and **grey with no label**. Grey covers "never rendered, waiting in the queue", "rendering right now" and "stuck", so you can't tell a normal wait from a problem.
- **Logs:** the server writes one JSON line per request and per render job to `~/Library/Logs/artifact-studio.log` (16.5 MB, never rotated). The viewer's own errors (in your browser) are **not** saved anywhere.
- **Feedback button:** none has ever existed.

## The fix

### 1. Every frame says which state it is in

| State | What you see | Meaning |
|---|---|---|
| Rendered | the image, no tag | current |
| Updating | old image + "updating" tag | a newer version is being drawn (normal) |
| Rendering | grey + "rendering…" | its job is running right now (normal) |
| Not rendered yet | grey + "not rendered yet · in queue" | never drawn, waiting its turn (normal) |
| Failed | red + "render failed: <reason>" (e.g. "Chromium missing", "timed out", "disk full") | a problem |
| Stuck | amber + "stuck" | queued but no render has finished for 2 min while jobs are waiting: a problem |

- Server: `RenderInfo.status` gains `running`; failed frames carry a short `reason` taken from the job error; the snapshot reply carries `queueMovedAt` (last finished render) so the viewer can show "stuck".
- Header counter becomes "3 updating · 2 not rendered yet · 1 failed" instead of "Rendering 5 of 7"; failed and stuck counts link to those frames.

### 2. Logs Claude can read when you say "I have an issue"

- The viewer sends its own errors (uncaught errors, failed image loads, failed API calls) to the server, which logs them as `source: "viewer"` lines in the same file (rate-limited, no frame content).
- The log rotates itself at 20 MB, keeping 3 old files (so ~80 MB at most).
- `studio doctor` prints one report: renderer check (Chromium present), queue size and age, failed jobs with reasons, disk, and the last 50 error lines. When you say "I have an issue", Claude runs it and reads the log around that time.

### 3. A feedback button

- A "Feedback" button in the viewer header opens a box: what went wrong (your words) + an optional screenshot of the current view.
- It attaches what Claude needs: page, selected frame, commit, frame states, and the viewer's recent errors.
- Where it goes: **decision below.**

## Decision

- **A (recommended):** opens a prefilled GitHub issue in artifact-studio with that context; it is tracked where fixes are made, and you see it on your phone.
- **B:** saved inside Studio (a local list); Claude reads it when you say "I have an issue". Nothing leaves the machine, but it is easy to forget.

## Rejected

- **A log service (Sentry etc.):** costs money or an account for a localhost app; the file + `studio doctor` is enough.
- **macOS newsyslog for rotation:** needs an admin config file in `/etc`; user-scope only.

## Checks

- Server tests: running / failed-with-reason / stuck states; viewer error endpoint is rate-limited and size-capped.
- e14 Playwright check: each state shows its own label; feedback button opens and submits.
- Live on 7420: break Chromium in a scratch server → frames say "render failed: Chromium missing"; `studio doctor` names it.

One PR, branch `frame-states`.
