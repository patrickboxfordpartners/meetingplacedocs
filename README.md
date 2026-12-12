# PDF Utility

Standalone, in-house PDF preparation utility. It prepares a document package locally
(merge, page organization, text, form fields, visual replacement) and either
downloads the final PDF or hands the prepared PDF to Documenso for signature.

**Status: Milestone 1 in progress** — the app shell runs. PDF inputs are loaded, validated,
ordered, rotated, reordered, removed, extracted, and split entirely in the browser.
DOCX conversion (Milestone 3), placed text and forms (Milestone 2), and the Documenso
handoff (Milestone 3) are not built yet.

See the [project brief](docs/project-brief.md) for the full product direction, safety
semantics, milestones, and acceptance checklist.

## Product direction

- One place to prepare a document package, then download it or send it for signatures.
- The finished PDF that enters signing is already assembled and edited; no Documenso-side
  edits are applied after signing.
- Local-first: the utility works without a Documenso connection; the handoff is optional.
- DOCX inputs are converted to PDF **before** editing — no direct DOCX editing in v1.

## First-version editing scope

- Merge PDFs, with an explicit document order.
- Reorder, rotate, remove, extract, and split pages, including pages from multiple
  source PDFs in a single ordered output.
- Add text at a chosen position with adjustable size.
- Fill existing AcroForm fields (text, checkbox, radio, dropdown) where supported.
- Visually replace boilerplate text (see the redaction warning below).

## Safety semantics (enforced in UI, docs, logs, and API naming)

- **Visual replacement is NOT redaction.** Covering text and drawing replacement text
  changes how the page looks; it does not remove the underlying text. The original text
  may remain recoverable by selecting, searching, or extracting it. Never describe this
  operation as "redaction" or "secure removal". True redaction is a separate future project.
- **Existing digital signatures may be invalidated** by any modification. Warn before
  editing signed input PDFs. Documenso signs only after all preparation is complete.
- **Scanned/image-only pages** are not directly editable text. OCR is a separate
  capability; do not present image-only pages as editable text.
- **Fail safely.** Reject encrypted, malformed, unsupported, or resource-exhausting
  inputs with clear, user-readable errors — never silently produce a misleading output.
- **Keep source files unchanged.** All edits produce a new output artifact.
- **Documenso handoff is configurable** — authenticated, per deployment. Never hard-code
  a production URL or token, and never place tokens in URLs, logs, or document metadata.
- **Limits.** Enforce configurable limits for individual files, combined input, page
  count, processing time, and output size.

## Milestones

0 — Repository foundation and PDF spike (CI, linting, type checking, unit tests,
dependency/license review, minimal app shell, API proof-of-concept).
1 — Reliable merge and page organizer.
2 — Text and forms (including the bounded visual-replacement editor).
3 — DOCX conversion and Documenso handoff.

Later — true secure redaction and OCR, as separate projects with dedicated reviews.

## Development

```bash
npm install        # install dependencies
npm run dev        # run locally (Vite dev server)
npm test           # run unit tests
npm run typecheck  # TypeScript check
npm run build      # production build into dist/
```

Stack: TypeScript · React (Vite) · [`@libpdf/core`](https://www.npmjs.com/package/@libpdf/core)
(PDF load/merge/copy/page operations — MIT) · [`pdfjs-dist`](https://www.npmjs.com/package/pdfjs-dist)
(page rendering — preview thumbnails, MIT). Local-first: no uploads, no backend.

### What is built (Milestone 1 slice)

- Add one or more PDF files (draggable or pick-file); each file is loaded and validated
  against @libpdf/core before it enters the working set.
- Page list with thumbnails (best-effort, falls back to page numbers).
- Rotate a page 90°; move a page up/down; remove a page.
- Extract the selected pages into a new PDF.
- Split at a page boundary into two PDFs.
- Download the final merged PDF.
- Client-side limits: 50 MB per file, 150 MB combined, 200 pages total.
- Clear user-readable errors for malformed, encrypted, or oversized input.

### Not built yet (honest scope)

- DOCX intake — not supported yet (Milestone 3).
- Add text / AcroForm filling / visual replacement (Milestone 2).
- Documenso handoff (Milestone 3).
- Configurable limits UI — limits are constants in `src/lib/limits.ts`.
- Digital-signature detection UI — the UI warns you that signed PDFs may be invalidated.

## Non-goals and integration rules

- Do **not** embed or fork Stirling-PDF or Entrusted. Entrusted is a document sanitizer
  (GPL-3.0, rewrite in progress) — threat-model reference only, not the editor engine.
  Do **not** copy code from external repositories until its license and maintenance
  status are reviewed.
- Do **not** make the utility mandatory for ordinary Documenso uploads; the handoff is
  an optional path.
- Do **not** hard-code a production Documenso domain, project, or token.
- Keep the Documenso integration behind a small adapter so authentication and API changes
  do not couple the editor to Documenso internals.

## Repository

This project lives in **`patrickboxfordpartners/meetingplacedocs`**.

The project brief (`docs/project-brief.md`) proposed a separate private repository,
`patrickboxfordpartners/documenso-pdf-tools`. The owner elected to host this project in
this repository instead. For record, the original brief in `docs/project-brief.md` is
preserved verbatim; everything in it about the proposed repository is superseded by that
election.

**Visibility note:** the brief calls for this repository to be private initially. Visibility
is an owner-controlled setting; do not rely on it being private until it is set.
