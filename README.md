# PDF Utility

Standalone, in-house PDF preparation utility. It prepares a document package locally
(merge, page organization, text, form fields, visual replacement), then downloads the
final PDF or signs it locally with a local identity certificate (PAdES).

**Status: Milestones 1–3 built + signing utility built** — PDF and DOCX inputs are loaded,
validated, ordered, rotated, reordered, removed, extracted, split, and merged entirely in the
browser (DOCX files are converted to PDF locally on intake); text can be placed on pages,
existing AcroForm fields can be filled, and boilerplate can be visually covered; and the
prepared PDF can be signed locally (PAdES) with a local identity certificate and downloaded.
The brief's Documenso handoff was scratched in favor of an in-repo signing flow.

See the [project brief](docs/project-brief.md) for the full product direction, safety
semantics, milestones, and acceptance checklist.

## Product direction

- One place to prepare a document package, then download it or sign it locally.
- The finished PDF that enters signing is already assembled and edited.
- Local-first: signing happens in the browser with a local identity certificate; nothing is uploaded.
- DOCX inputs are converted to PDF **before** editing — no direct DOCX editing in v1.

## First-version editing scope

- Merge PDFs, with an explicit document order.
- Reorder, rotate, remove, extract, and split pages, including pages from multiple
  source PDFs in a single ordered output.
- Add text at a chosen position with adjustable size.
- Fill existing AcroForm fields (text, checkbox, radio, dropdown) where supported.
- Check the digital signatures in a loaded PDF (integrity and signer details).
- Visually replace boilerplate text (see the redaction warning below).

## Safety semantics (enforced in UI, docs, logs, and API naming)

- **Visual replacement is NOT redaction.** Covering text and drawing replacement text
  changes how the page looks; it does not remove the underlying text. The original text
  may remain recoverable by selecting, searching, or extracting it. Never describe this
  operation as "redaction" or "secure removal". True redaction is a separate future project.
- **Existing digital signatures may be invalidated** by any modification. Warn before
  editing signed input PDFs. A signature is applied by the user after preparation is complete;
  any subsequent edit invalidates it — the signed artifact is a snapshot.
- **Signature checking is integrity-only.** The “signed” chip on a signed source opens a
  verification dialog: it cryptographically confirms the file has not changed since signing
  and shows the signer's declared identity and certificate dates. A browser has no
  certificate trust store, so signer trust is reported, never confirmed.
- **Scanned/image-only pages** are not directly editable text. OCR is a separate
  capability; do not present image-only pages as editable text.
- **Fail safely.** Reject encrypted, malformed, unsupported, or resource-exhausting
  inputs with clear, user-readable errors — never silently produce a misleading output.
- **Keep source files unchanged.** All edits produce a new output artifact.
- **Signing config is local** — the certificate and password stay in the browser and are never
  uploaded, logged, or stored. A timestamp authority URL is optional and, when set, is the one
  thing that leaves the browser (a signature digest request for a trusted timestamp).
- **Limits.** Enforce configurable limits for individual files, combined input, page
  count, processing time, and output size.

## Milestones

0 — Repository foundation and PDF spike (CI, linting, type checking, unit tests,
dependency/license review, minimal app shell, API proof-of-concept).
1 — Reliable merge and page organizer.
2 — Text and forms (including the bounded visual-replacement editor).
3 — DOCX conversion (the brief's Documenso handoff was scratched in favor of the in-repo signing flow).

Later — true secure redaction and OCR, as separate projects with dedicated reviews.

## Development

```bash
npm install        # install dependencies
npm run dev        # run locally (Vite dev server)
npm test           # run unit tests
npm run typecheck  # TypeScript check
npm run build      # production build into dist/
```

## Deployment

The app is a fully static site — everything runs in the browser, so hosting is just
`dist/` behind any static host. Production runs on **Cloudflare Pages** connected to
this repository: every push to `main` builds (`npm run build`, output `dist`) and
deploys automatically. `.nvmrc` pins the build image's Node version.

While licensing is being arranged, the site root (`/`) serves a coming-soon page and
the application itself is at `/app`.

Stack: TypeScript · React (Vite) · [`@libpdf/core`](https://www.npmjs.com/package/@libpdf/core)
(PDF load/merge/copy/page operations — MIT) · [`pdfjs-dist`](https://www.npmjs.com/package/pdfjs-dist)
(page rendering — preview thumbnails, MIT) · docx-preview (DOCX rendering, Apache-2.0) ·
html2canvas + jsPDF (DOCX→PDF raster pipeline, both MIT — lazy-loaded with the converter).
Local-first: no uploads, no backend.

### What is built

- Add one or more PDF files (drop anywhere on the window, or pick from the sidebar);
  each file is loaded and validated against @libpdf/core before it enters the working set.
- Workspace layout: a sidebar lists the loaded sources and the available actions, and
  the canvas shows the page grid.
- Page grid with thumbnails (best-effort, falls back to page numbers). Thumbnails render
  lazily — only pages near the viewport are drawn, a few at a time — so even a large package
  stays responsive while you scroll.
- Drag pages to reorder them (or use the hover buttons); rotate a page 90°; remove a
  page or a whole source; click a page to select it.
- Extract the selected pages into a new PDF.
- Split at a page boundary into two PDFs.
- Review before download: the download button opens a preview of the exact built PDF (every
  page, rendered in the browser) so you can check it before saving — the previewed file is the
  downloaded file, nothing changes after that step.
- Client-side limits, configurable in the "Resource limits" dialog: per-file size (default 50 MB),
  combined input size (default 150 MB), total pages (default 200), processing time per operation
  (default 60 s), and output size per PDF (default 150 MB). Values are validated and saved in this
  browser only. PDF loading, building, and signing run in a separate worker that is stopped when
  the time limit is reached. DOCX conversion checks the time limit between rendering steps, so one
  long browser rendering step can run past it. Output size is checked before any preview or
  download. These are not memory limits.
- Signed inputs are detected on load: the warning banner names the files that carry digital
  signatures and how many, and those sources are marked in the sidebar. A PDF built here is a
  new file, so those signatures do not carry over to it.
- Clear user-readable errors for malformed, encrypted, or oversized input.
- Sign the prepared PDF locally with a local identity certificate (.p12/.pfx) — in the browser,
  right here, no external service. The signing flow opens as a prompt with a live preview of the
  prepared PDF; you draw your signature, drag it onto any page where it should appear (one
  placement per page), and the drawn signature is placed exactly there on each page you marked. The signed file carries a PAdES
  B-B signature by default, or PAdES B-T with an optional RFC 3161 timestamp-authority URL.
  The certificate and password stay in the browser; only a signature digest leaves the browser
  when a TSA URL is chosen (the same local-first rule — no uploads). Any edit after signing
  invalidates the signature — the signed file is a snapshot and must be re-signed after further
  edits. The visible drawn signature is a presentation marker, not a cryptographic guarantee;
  the PAdES signature is what authenticates the file.
- Add text: the "Add text" action opens a preview of the prepared PDF where you type text, pick
  a size, and drag it onto any page; placed boxes can be moved, edited, or deleted, and are drawn
  into the output at download time (rotation-aware, in unrotated content space).
- Fill AcroForm fields: when a loaded PDF has fillable fields (text, checkbox, radio, dropdown,
  multi-select listbox), a "Form fields" section appears in the sidebar with one control per
  field. The build recreates the fields in the output — the downloaded PDF's form stays
  fillable, with your values embedded. Fields on pages you remove are dropped; signature and
  button fields are not fillable here.
- Visual replacement: in the "Add text" flow, "Cover what's underneath" fills the placed box
  with a color (default white) before the replacement text is drawn, covering boilerplate or
  other content beneath it. **This is not redaction** — the covered content stays in the file
  and remains selectable, searchable, and extractable, and the UI says so whenever the option
  is on — and again at export time: in the review, in the signing flow, and as a confirmation
  before extract or split. True redaction is a separate future project.
- DOCX intake: drop a .docx and it is converted to PDF in the browser (docx-preview renders the
  document, a page packer flows it into the document's own page size, and pages are rasterized
  at 2x). **The converted pages are images** — text is not selectable, form fields do not carry
  over, and the UI says so in a notice. The legacy .doc format is rejected with a clear message.
  For perfect fidelity there is a "DOCX print view" in the sidebar: it renders the document and
  opens the browser's print dialog so you can "Save as PDF" with real, selectable text, then
  drop that PDF back in. Both paths are fully local — nothing is uploaded.

### Not built yet (honest scope)

- Thumbnail rendering is capped per page, but a document with extremely large embedded images
  can still take a moment per thumbnail; the page stays usable while they draw.
- Signature *validity* is not checked — detection reports that a signature is present, not whether
  it verifies, nor who signed it.

## Non-goals and integration rules

- Do **not** embed or fork Stirling-PDF or Entrusted. Entrusted is a document sanitizer
  (GPL-3.0, rewrite in progress) — threat-model reference only, not the editor engine.
  Do **not** copy code from external repositories until its license and maintenance
  status are reviewed.
- Do **not** hard-code a production Documenso domain, project, or token. (The signing path is
  local — no Documenso integration — but the same config rule applies if a Documenso handoff is
  ever reintroduced.)
- Keep any future Documenso integration behind a small adapter so authentication and API changes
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
