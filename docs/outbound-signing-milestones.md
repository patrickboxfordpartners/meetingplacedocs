# Outbound signing — milestone acceptance checklists

**Status: A–B SIGNED OFF 2026-12-13 — C BUILT, PENDING OWNER SIGN-OFF.** Phase-by-phase acceptance criteria for
the outbound signing milestone. Each phase is gated by its own criteria: a phase is
complete only when every item in it is met and verified, and no later phase is started
before the prior phase is signed off.

Scope and decisions come from [`outbound-signing-sketch.md`](outbound-signing-sketch.md)
(DESIGN DECIDED, confirmed 2026-12-13). This document turns the sketch into per-phase
acceptance. It is not an implementation plan; it is the gate.

Legend: ☐ unchecked. All criteria are testable or reviewable.

---

## Milestone — Outbound signature requests (overview)

Deliver: from "I prepared the PDF" to "the recipient signed it in a tracked signing view and I received the completed copy back by email", with ephemeral storage discarded on completion or expiry.

Delivers: consent sheet → `POST /send` → email with tracked link → public signing view → `POST /complete` → completed-copy email to the sender → hard delete.

Does NOT deliver: PAdES-signed outbound artifact (local single-owner flow remains the certified path); Documenso/vendor adoption; cert/password transmission; permanent record persistence; multi-recipient orchestration.

Constraints carried throughout:

- Documents never leave the device without an explicit sender action.
- One recipient per request. First completion → sender emailed.
- Tracked link delivery (not a plain attachment). Visual-only artifact: frame + drawing + meta line, never presented as certified.
- Connection entered per send (Postmark first); email adapter behind an env-configured seam; no committed production provider identity.
- Ephemeral storage with a hard TTL and hard delete, never in logs/telemetry/git.

---

## Phase A — Approval

**Goal:** the design is agreed and frozen before any code is written.

Acceptance:

- ☑ [`outbound-signing-sketch.md`](outbound-signing-sketch.md) committed to the branch, status recorded as DESIGN DECIDED, every open question in §7.1 recorded as decided.
- ☑ This file exists and is read by whoever starts Phase B.
- ☑ No outbound code has been written yet.

Owners: owner (confirm), agent (apply edits).

**Signed off 2026-12-13** — owner (patrickboxfordpartners), via in-chat confirmation ("yes you can proceed").

---

## Phase B — Send path and consent

**Goal:** the sender can explicitly send a prepared document to a recipient for signature, and it enters the tracked lifecycle.

Acceptance:

- ☑ A **Send for signatures** action appears next to the existing actions; it is never a side effect of preparing.
- ☑ The consent sheet states plainly: *"the document copy, your recipient's address, and your email provider connection will be handled server-side until this request completes or expires"* — with the recipient and the fact the document (and the connection) leaves the device spelled out, with cancel/back to prep.
- ☑ The consent sheet has a **Connect email provider** section: provider picker (Postmark first, SMTP and Google Workspace listed as coming later), provider-specific credential inputs, and provider error handling; empty/invalid input never sends.
- ☑ Consent sheet requires a valid recipient email and optional message; empty/invalid input never sends.
- ☑ `POST /send` routes the request to a small outbound module; the request record holds (unguessable session id, recipient, message, email connection, uploaded document reference, send timestamp, TTL, completed-state). Connection credentials live in the record only and are deleted with it.
- ☑ Sender address is never logged beyond the send/complete lifecycle; no document bytes, no addresses, no credentials in logs or telemetry. (The send-path logs out nothing; the record holds both addresses, and the sheet renders the sender address only in the form.)
- ☑ Documents stored server-side use the ephemeral store with a default 24h TTL and are retrievable ONLY by the signing view through the tracked session id (never by listing or guessing). *Caveat:* the signing view itself is Phase C — until then, records are retrievable by path only (e.g. `getLiveRecord(store, sessionId)`), never by listing or guessing. The `/api/uploads` token route enforces the `outbound/{uuid}/document.pdf` path convention, so a path can only ever match its own request.
- ☑ An email adapter seam exists (`EmailSender` interface, provider-scoped); Postmark implemented (fetch-based, no committed production identity); other providers (SMTP, Google Workspace) land later behind the same seam.
- ☑ `send` produces a failure result, not a silent loss, when transport fails; the UI surfaces a user-readable error.
- ☑ Server-side request caps are enforced (document size ≤ 50 MB — verified via Blob `head()` authoritative metadata before the send is attempted; page count ≤ 200 — validated against the input) — the browser is not the boundary here.
- ☑ Browser-side send failure paths (unparseable file, un-preparable document) are honest — error, don't pretend a send happened.
- ☑ Test coverage for: request creation, input validation, TTL creation, failure surfacing, adapter send success/failure. (50 new tests; 94 total across the suite.)

Explicitly out of scope for B: signing view, completion, email-back, sweep job.

**Signed off 2026-12-13** — owner (patrickboxfordpartners), via in-chat confirmation ("looks correct"). Live Postmark delivery / Blob lifecycle remain deployment-time verification; the preview deployment (commit d57eed6) is READY with both `api/` functions built.

---

## Phase C — Signing view and completion

**Goal:** the recipient can render, draw, and confirm their signature on the tracked link; the system marks completion and purges the document.

Acceptance:

- ☐ The signing view is a public, unauthenticated page at a tracked route; it carries no application shell, no app UI, no localStorage/session storage, no forms beyond the pad.
- ☐ It renders the prepared document (same pdfjs rendering path as the modal, treated as a public document).
- ☐ The signer draws a signature and confirms; the signature is stored as metadata with the request, and the completed artifact is produced (visual appearance — frame + drawn signature + meta line — drawn onto the document).
- ☐ `POST /complete` marks the request complete and deletes the document from the store (hard delete, verified by a test).
- ☐ Reads of completed or expired requests fail closed (gone); double-completion is rejected; stale session ids never render content.
- ☐ An expired TTL (24h) makes the request gone even if the document still exists (sweep job verified; not merely scheduled).
- ☐ Test coverage for: render, confirm → completion, double-completion rejection, expiry fail-closed, hard-delete.

Explicitly out of scope for C: the email-back to the sender, rate limits beyond Phase B caps.

**Built 2026-12-13 (branch tip 74cf841); NOT signed off by the owner yet.** 26 new tests (120 total); the preview deployment is READY with 5 functions (`send`, `uploads`, `documents`, `complete`, `sweep`) and the hourly sweep cron (Pro plan — Pro unlocks sub-daily cron cadence; it was daily while on Hobby). Live signing flow remains deployment-time verification: live Postmark delivery, Blob lifecycle, the sweep firing.

---

## Phase D — Completion email and hardening

**Goal:** the sender receives the completed copy by email on completion, a failure email on failure, and the service survives realistic abuse and expiry.

Acceptance:

- ☐ On completion, the sender receives an email with the completed copy attached/linked and a summary (signer, date). The sender's email is never in the document, the view, or logs beyond the email-back lifecycle.
- ☐ On transport failure (send or email-back), the sender receives an explicit failure email with the reason. No silent loss.
- ☐ Rate limit: one active request per sender; extra requests are rejected with a user-readable error.
- ☐ Expiry sweep: a scheduled task removes requests past TTL — verified by a test, not a vibe.
- ☐ Retention verification: a test proves that completed and expired requests have no document left readable anywhere in the store.
- ☐ Logging and metadata are structured, without document bytes or addresses, and never enter any response body beyond the minimum send completion record.
- ☐ Idempotency: repeated `POST /complete` on an already-completed request returns the same result, never a second completion email.
- ☐ Rate-limit, size/page caps, expiry, email-back, and failure paths all have test coverage.
- ☐ The local single-owner PAdES flow remains byte-for-byte unchanged (existing tests + typecheck pass; no regressions).
- ☐ README and docs state plainly what the outbound milestone does and does not do — no claims of certified/PAdES signatures for the outbound artifact.

Explicitly out of scope for D: multi-recipient orchestration, certified/PAdES artifact, permanent records.

---

## Phase E — Gates and release

- ☐ All phases A–D criteria checked and signed off by the owner.
- ☐ Outbound code has not regressed the local flow (tests + typecheck + build all pass).
- ☐ Checklist in this file carries the sign-off date and named owner(s).
- ☐ A production deployment notes the outbound path is enabled, with the honest caveats.

---

## Non-goals (every phase)

- PAdES-signed outbound artifacts (local flow remains the certified path).
- Multi-recipient signing, per-recipient lifecycle, or per-recipient email.
- Document uploads to any third-party service, or Documenso/vendor adoption.
- Permanent storage of documents, addresses, or signatures.
- Surfacing or printing the sender's email (or the document) anywhere the recipient controls.

## Rules carried from the sketch

- One recipient per request. First completion → sender emailed.
- Tracked link delivery, not a plain attachment.
- Connection entered per send (Postmark first); email adapter env-configured; no committed production provider identity.
- 24h TTL (or shorter), hard delete on completion or expiry, and sweep job.
- Consent sheet copy: *the document copy and your recipient's address will be handled server-side until this request completes or expires*.
- Failure notification: explicit failure email, with reason.
