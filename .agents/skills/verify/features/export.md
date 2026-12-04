# Export (PDF, zip, PPTX)

## What exists
`src/core/export/export.ts` and `run.ts`: one page of the working tree as a PDF (one PDF page per frame, `@cantoo/pdf-lib`), a zip of frame PNGs (`fflate`), or a PPTX (`pptxgenjs`, one slide per frame). Size and concurrency limits (`ExportBusy`, `ExportTooLarge`).

## How a user reaches it
`studio export <path> --page <id> --format pdf|zip|pptx --out <file>`, MCP `export_page`, the Export menu in the viewer.

## How to test it
- `npx vitest run test/export.test.ts`.
- By hand: `node dist/cli/index.js export test/fixtures/valid --page v1 --format zip --out $OUT/p.zip && unzip -l $OUT/p.zip`; PDFs: open or `pdfinfo`.

## What usually breaks
- Needs rendered frames: a frame that failed to render is reported, not silently skipped.
- Only the working tree is exported, not a past commit.
