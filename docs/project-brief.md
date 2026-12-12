> **Supersession note (2026-12-12, added while hosting in `patrickboxfordpartners/meetingplacedocs`)**
>
> The project brief below was preserved verbatim as provided. Its **proposed repository**
> (`patrickboxfordpartners/documenso-pdf-tools`, private) and its Milestone-0 instruction
> to create that repository are **superseded** by the owner's election to host this
> project in this repository instead. See the top-level README for the current state.
>
> ---
>
# Standalone PDF Utility — Project Brief

**Proposed repository:** `patrickboxfordpartners/documenso-pdf-tools`
**Visibility:** Private
**Product direction:** A standalone, in-house PDF preparation utility with a handoff to Documenso for signatures. Do not embed or fork Stirling-PDF or Entrusted.

## 1. Product goal

Give a user one place to prepare a document package and then send the finished PDF into Documenso’s signing workflow. The utility must also work independently: users can prepare a PDF and download it without sending it for signature.

The output that enters signing must already be assembled and edited. Documenso signs that final PDF as one document. Do not alter it after signature.

## 2. Confirmed product decisions

- Create a **separate repository and application**, rather than expanding the Documenso repository.
- Make the repository private initially.
- Build our own product UI and workflow; do not integrate Stirling-PDF as the application.
- Support working on a PDF independently or preparing it immediately before signing.
- First-version editing scope:
  - Merge PDFs and control their order.
  - Organize pages: reorder, rotate, remove, extract, and split.
  - Add text.
  - Fill existing PDF form fields.
  - Visually replace existing content for ordinary boilerplate documents.
- Convert Word documents to PDF **before** editing them. Direct DOCX editing is not a first-version requirement.
- For boilerplate replacement, a visual mask plus replacement text is acceptable. This is **not secure redaction**: original text may remain in the PDF and may be recoverable by selecting, searching, or extracting text. The interface must disclose this and must not describe the operation as redaction or secure removal.
- Secure redaction is a separate future capability, not a hidden promise of the visual editor.
- If a document cannot be processed safely or reliably, fail with a clear error; do not silently produce a misleading output.

## 3. User journeys

### A. Prepare and download

1. Open the PDF utility.
2. Add one or more PDFs, or add a DOCX and convert it to PDF first.
3. Reorder documents/pages; rotate, remove, extract, or split pages as needed.
4. Add replacement or new text, and fill existing form fields.
5. Review the output in a preview.
6. Download the prepared PDF.

### B. Prepare and send for signatures

1. Complete the same preparation flow.
2. Choose **Send for signatures**.
3. Create a Documenso draft containing the final prepared PDF as a single envelope item.
4. Continue in Documenso to configure recipients, signature fields, and delivery.
5. Documenso signs the prepared artifact. No PDF utility edits are applied after signing.

### C. Prepare from envelope creation

Provide an entry point from the Documenso envelope creation flow that opens the utility or hands the selected files to it. Return the prepared PDF to Documenso before recipients/signing fields are configured. Do not make the utility mandatory for ordinary uploads.

## 4. MVP feature requirements

### File intake and safety

- Accept PDF and DOCX inputs; DOCX is converted before entering PDF editing.
- Enforce configurable limits for individual files, combined input, page count, processing time, and output size.
- Validate actual file content, not just file extensions or browser MIME types.
- Reject encrypted/password-protected, malformed, unsupported, or resource-exhausting input with a user-readable error unless the relevant path is explicitly supported and tested.
- Keep source files unchanged. All edits produce a new output artifact.
- Warn that editing, merging, or converting can invalidate existing digital signatures on input files.

### Page organization

- Show a page list with page number and thumbnail/preview.
- Reorder pages with stable page identities.
- Rotate pages in 90-degree increments.
- Remove pages and extract selected pages into a new PDF.
- Split into a new file at a user-selected page boundary.
- Support pages from multiple source PDFs in a single ordered output.

### Text and form editing

- Allow users to place new text at a chosen page position, adjust size, and review the result.
- Detect and expose existing AcroForm fields where supported; allow text, checkbox, radio, and dropdown values to be filled and saved.
- Allow selecting existing text to visually cover and replace it for boilerplate use.
- Make the warning persistent in the editing UI and near the final export/send action: **visual replacement may leave the original text recoverable; do not use it to conceal sensitive information**.
- If a PDF is scanned/image-only, explain that text editing requires OCR and do not pretend scanned text is editable. OCR is a separate capability unless explicitly implemented and tested.

### Output and signing handoff

- Generate one valid final PDF that preserves the user's chosen page order and edits.
- Provide a local download that works without a Documenso connection.
- Define and implement an authenticated Documenso handoff that creates a draft with one PDF item. The recipient/field setup should continue in Documenso.
- Never place API tokens in URLs, browser logs, telemetry, or document metadata.
- Do not invent a Documenso domain, project, or token; the handoff must be configured for the deployment.

## 5. Architecture proposal

Keep the user-facing editor independent from Documenso and from any one PDF processing vendor. A practical first architecture is:

- **Web app:** TypeScript/React. Local browser processing is preferred for PDF operations where memory and browser support allow it, so unneeded document uploads are avoided.
- **PDF rendering and selection:** Evaluate PDF.js for preview, text-layer interaction, and page rendering.
- **PDF manipulation:** Evaluate `@libpdf/core` for page operations, drawing text, and form handling. It is MIT-licensed according to its package metadata and is already used in Documenso for PDF page copying/merging, but validate the exact supported APIs and output behavior in a focused proof of concept before depending on it.
- **DOCX conversion:** Use an isolated conversion worker/service rather than assuming a Vercel function can run a long-lived office converter. Run conversions with resource limits, no unnecessary network access, temporary storage, and cleanup. Select the converter and hosting target in an implementation spike.
- **Signing handoff:** Keep it behind a small adapter so authentication/API changes do not couple the PDF editor to Documenso internals.
- **Persistence:** Default to ephemeral processing. Define retention and cleanup explicitly before storing user documents server-side.

Do not copy code from external repositories until its license and maintenance status are reviewed. Entrusted is a document sanitizer (active-content removal), not a content editor; its repository is GPL-3.0 and has a rewrite in progress. It may inform threat-model research, but it is not the proposed editor engine.

## 6. Important semantics and limitations

### Visual replacement is not redaction

Covering old text and drawing replacement text changes how the page looks; it does not prove that the old information has been removed. A fresh save alone does not change that. The UI, documentation, output flow, and support language must consistently call this visual editing—not secure redaction.

True secure redaction would require a separate, explicitly engineered feature with its own threat model, full-save/sanitization strategy, and tests proving the target content cannot be extracted or recovered. Do not implement it by drawing a black or white rectangle.

### Existing digital signatures

Any modification to a signed input PDF may invalidate its embedded signature. Warn users before editing signed PDFs. Documenso's signature should be applied only after all PDF preparation is complete.

### Scanned documents

A scanned page is an image, not editable text. OCR can make text searchable but does not make arbitrary text replacement safe or reliable. Initially, detect/label image-only pages and require users to add text or use a later OCR workflow instead of presenting them as directly editable.

## 7. Milestones

### Milestone 0 — Repository foundation and PDF spike

- Create private repository `patrickboxfordpartners/documenso-pdf-tools`.
- Start a new Arena session rooted in that repository; this Documenso session is branch-pinned and cannot be moved to the new repository.
- Establish CI, linting, type checking, unit tests, dependency/license review, and a minimal app shell.
- Test candidate PDF library APIs on ordinary, rotated, form-bearing, scanned, and malformed samples.
- Record supported inputs and failure behavior before building the editor UI.

### Milestone 1 — Reliable merge and page organizer

- Add/drop PDFs, show previews, merge, reorder pages, rotate, remove, extract, split, and download.
- Add size/page-count limits and malformed/encrypted-PDF tests.
- Keep processing local where feasible.

### Milestone 2 — Text and forms

- Add placed text and supported AcroForm field filling.
- Add visual replacement for boilerplate text with prominent non-redaction warning.
- Test saved output by rendering it and inspecting form values/text extraction; explicitly verify/document that replaced original text may remain extractable.

### Milestone 3 — DOCX conversion and Documenso handoff

- Add isolated DOCX-to-PDF conversion and cleanup/resource limits.
- Add authenticated handoff that creates a one-item Documenso draft, then routes the user into Documenso to configure signing.
- Verify final PDF is the exact prepared artifact and is signed only after preparation.

### Later — Secure redaction and OCR

- Treat true redaction and OCR as separate projects/features with dedicated security and quality reviews. Do not silently expand visual replacement into a redaction claim.

## 8. Acceptance test checklist

- [ ] Merging two PDFs preserves the selected document and page order.
- [ ] Page reorder, rotation, deletion, extraction, and split are reflected in downloaded output.
- [ ] Added text appears at the selected location in the saved PDF.
- [ ] Supported AcroForm fields retain the entered text/selection/check state after save and reopen.
- [ ] Visual replacement is visible in the rendered output and warning is shown at edit and export/send time.
- [ ] The source file is not mutated in place.
- [ ] Encrypted, malformed, oversized, and unsupported PDFs fail safely with actionable messages.
- [ ] DOCX conversion produces a PDF that can continue through the same editing flow; temporary source/output files are cleaned up.
- [ ] Without Documenso configured, users can still download the prepared PDF.
- [ ] With Documenso configured, sending creates a draft with exactly one prepared PDF item and no signing occurs until the user completes the Documenso flow.
- [ ] Existing digital-signature warnings appear before source PDFs are changed.
- [ ] Visual editing is never represented as secure redaction in UI, docs, logs, or API naming.

## 9. Repository setup checklist for the owner

2. Initialize it with a README (no application framework template is required yet).
3. Start a new Arena coding session with that repository as the workspace; do not continue this work on the Documenso branch.
4. In the new session, implement Milestone 0 first and choose the conversion/deployment architecture before committing to the editor stack.
5. Keep the Documenso integration configurable; do not hard-code a production URL or credentials.
