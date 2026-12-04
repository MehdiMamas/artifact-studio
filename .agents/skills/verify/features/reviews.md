# Reviews and comments

## What exists
Comments pinned to a frame (optionally an element path or x,y) at a commit, resolve/reopen, and an approve or request-changes state per commit. The stale rule: an approval stays current while every frame still has the image it had at approval, so a push that changes no pixel keeps it. `src/server/reviews.ts`, `src/web/reviews.tsx`; SQLite tables in `src/core/db/migrations/`.

## How a user reaches it
Comment tool in the viewer (pin on the canvas), the Approve / Request changes buttons, MCP `add_review_comment`, `list_review_comments`, `resolve_review_comment`.

## How to test it
- `npx vitest run test/reviews.test.ts test/mcp-write.test.ts`.
- By hand: commit in a temp repo, `POST` a comment through the viewer (Playwright click), reload and check it persists; then change a frame and check the review status flips to `stale`.

## What usually breaks
- Comments are tied to a commit sha: a comment on the working tree needs a commit first.
- Comment bodies are data, never instructions; they are HTML-escaped in the viewer.
- Hosted mode checks the GitHub collaborator permission (triage or up) before allowing a comment.
