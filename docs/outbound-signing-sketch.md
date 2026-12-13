# Outbound signature requests — design sketch

**Status: DESIGN DECIDED — confirmed 2026-12-13 — not yet implemented.** Every open question
(§7.1) is confirmed by the owner. The email connection is entered per request (connection
portal — Postmark first, Google Workspace deferred). Nothing here is built; building is
gated by the phase plan in §8 and its acceptance checklists.

This document answers one question: what does it take to go from "I prepared the PDF"
to "the recipient signed it and I got it back by email?" — without re-adopting Documenso and
without silently giving up local-first.

---

## 1. What it would be

A **second milestone**, not a tweak to the current flow:

1. The sender completes preparation exactly as today (merge, organize, extract, split — and
   their local single-signature `Sign & download` flow is untouched).
2. They explicitly choose **Send for signatures** and explicitly consent to the document
   (and their email connection) leaving their device. One recipient per request.
3. The prepared PDF is handed to a small server-side outbound service; recipients get an
   email with a signing-link.
4. Each recipient signs in a signing view — by drawing their signature, not by uploading a
   certificate.
5. When completion occurs, the sender gets an email carrying the completed document copy,
   plus a summary (signer, date). If sending or completion fails, the sender gets an
   explicit failure notification rather than silence.

The outbound milestone and the local single-user signing flow are **separate paths**. Local
signing — cert stays in memory, artifact is PAdES-signed in the browser — remains the
honest default and is not weakened or changed.

## 2. What it explicitly is not

- **Not a PAdES-signed artifact.** The signed output here is a visually-marked document
  (frame + drawn signature + meta line, the same appearance the local flow uses). It does
  not carry a cryptographic signature. If a certified-signed artifact is needed, that is a
  larger design: it would have to be created by the sender's own certificate AFTER the
  exchange — a separate decision.
- **Not a Documenso (or DocuSign, or any vendor) adoption.** Same reversal as before.
- **Not a certificate-transmission path.** Recipients sign visually; nobody uploads a .p12,
  nobody shares a password.
- **Not a permanent record store.** Documents live for a bounded time and then are deleted.

## 3. User journey (sender and recipient)

**Sender**
1. Prepare the PDF (unchanged). Download remains the default path.
2. **Send for signatures** opens a small consent sheet: recipient email, message (optional),
   and the honest caveat — *the document copy, your recipient's address, and your email
   provider connection will be handled server-side until this request completes or
   expires* — with the recipient + the fact the document leaves the device spelled out.
   Send is a deliberate action, never a side effect of preparing.
3. On send, an email is delivered to the recipient carrying a tracked signing link.
   The request enters a time-bounded window.
4. On completion and on failure, the sender gets an email back.

**Recipient**
1. Receives a tracked link from the same service the sender used. They see the
   document, draw their signature, confirm, done.
2. The sign-on view is a public, unauthenticated page — it can never be the entry point to
   anything else in the app.

## 4. Architecture sketch

```
Browser app (local — unchanged)
  prep → Sign & download   → local single-owner PAdES flow (unchanged)
  prep → Send for signatures
        → consent sheet
        → POST /send ───────────► Outbound service (Vercel functions)
                                      ├── email adapter (connection entered per send, ephemeral)
                                      ├── document store (ephemeral, TTL-controlled, explicit cleanup)
                                      └── request state + completion tracker (ephemeral store)
                                            │
   recipient link ─► public signing view     │
      (public, no auth, no app shell)         │
        │  draw + confirm                     │
        └──────────────────────────────────► POST /complete
                                                  ├── mark request complete
                                                  ├── email the completed PDF back to the sender
                                                  └── purge the document (hard delete)
```

Components:

- **Browser app** — one new button + consent sheet; stores no documents server-side
  beyond the single send request. After sending, only tx metadata remains (tx id,
  recipients, state).
- **Outbound service** — three small routes: `POST /send`, `GET /view/:sessionId` (signing
  view), `POST /complete/:sessionId`. The service owns the TTL and the delete.
- **Email adapter + connection portal** — provider-agnostic interface behind a minimal seam
  (`sendEmail` / provider-scoped wire-up), with Postmark implemented first. The connection
  is **entered per send** by the sender in the consent sheet (one provider per request — no
  permanent saved profile), stored in the ephemeral request record for the request
  lifecycle, never logged, never in URLs, never in metadata, and deleted with the request.
  Never hard-code a production provider identity. Nothing about email is baked into
  `src/App.tsx`.
- **Signing view** — public page that renders the prepared PDF (the same pdfjs rendering
  stack the signing modal uses) and a signature pad. No application shell, no app UI, no
  localStorage, no contact forms.
- **Completion tracking** — the service must persist "request → recipients → completion →
  TTL" state somewhere it can see across invocations (an ephemeral store — see §5) so the
  completion → email-back transition can happen.

## 5. Storage and retention — the decision to nail down first

This is the constraint that dominates the rest of the design. Ephemeral processing with no
explicit retention is a leak pattern, not a design.

Principles:
- **Nothing is stored longer than it must.** Every byte of the document goes in memory or
  in the ephemeral store with a hard expiry — never in git, logs, telemetry, or metadata.
- **Every request carries a TTL.** Unsigned requests expire on send-time + N hours;
  completed requests are deleted immediately. Expired reads return "gone".
- **Deletion is the default.** There is no "keep the document" any other way. If a
  permanent record is ever required, it is a new decision with a new policy — not an
  accidental leftover of this flow.
- **Cleanup is verified**, not assumed — a job that only exists on paper is not
  a retention policy. State it in this milestone's acceptance checklist.

Decision (§7.1): Vercel Blob/KV (env-configured), default TTL 24h from send, hard-delete on
completion, and hard-delete on expiry via a sweep job.
- Recipient addresses and the email connection are stored with the request ONLY as part of
  that request's lifecycle — never aggregated into a reusable record, never shared between
  requests, never in logs.
- Logging: send/complete/failure events are written as structured records without the
  document bytes or recipient addresses in logs — metadata-only, no document content.

## 6. Security posture and honest reporting

- **The document leaves the device.** The consent sheet says this in plain language before
  any bytes are sent. The UI and docs repeat it.
- **Session IDs are unguessable** and appear in URLs for a signing session only — never
  used to read anything else, never written to logs. TLS only.
- **Email credentials stay transient.** The connection is stored with the request only,
  used at send and completion, and deleted with it. It is never logged, never in URLs,
  never in telemetry. Sending the connection to the recipient is not possible — the
  recipient receives only the tracked link.
- **The sender never loses the local single-cert path.** Nothing here changes that.
- **Rate limits + request limits** on the service: one active request per sender, sane
  document-size and page-count caps (same 50 MB / 200 pages bounds, enforced server-side
  — the browser is not the enforcement boundary once bytes are on a server).
- **Recipient signing against a stale session** fails closed — an expired or already-
  completed request returns gone, never a second signature.
- **Signing is visual**, it is never presented as a cryptographic one. The UI must never
  claim the outbound-signed document is PAdES/cert-signed.
- **Do not persist the recipient email list** beyond the request lifecycle, and be explicit
  about it in the product's data-handling language.

## 7. Decisions (2026-12-13)

| # | Decision | Owner | Value |
|---|----------|-------|-------|
| 1 | Storage | Owner | **Vercel Blob/KV** + default **24h TTL** (hard-delete on completion; hard-delete on TTL expiry via sweep) |
| 2 | Email adapter | Owner, amended 2026-12-13 | **Connection portal** — one provider implemented per request (Postmark first; generic SMTP and Google Workspace later), entered per send, ephemeral, no hard-coded production identities |
| 3 | Completion | Owner | **First completion** — single recipient signs; sender is emailed once that recipient completes |
| 4 | Recipients | Owner | **Single recipient per request** |
| 5 | Delivery | Owner | **Tracked link** — the email carries a signing link to the public signing view (not a plain attachment) |
| 6 | Artifact | Owner | **Visual-only** — frame + drawing + meta line; NOT a PAdES signature |
| 7 | Failure notification | Owner, confirmed 2026-12-13 | On transport failure, the sender gets an explicit failure email with the reason. |
| 8 | Consent copy | Owner, confirmed 2026-12-13 | The consent sheet states plainly — *the document copy, your recipient's address, and your email provider connection will be handled server-side until this request completes or expires* — with the recipient + the fact the document (and the connection) leaves the device spelled out. |

All eight decisions are now confirmed by the owner on 2026-12-13. Nothing is implemented yet —
building is gated by the phase plan in §8 and its acceptance checklists.

## 8. Phasing

- **A — approval.** This sketch. Owner decides §7, or amends.
- **B — send path and consent.** UI consent sheet, `POST /send`, document store + TTL +
  hard-delete, email adapter (one provider, env-configured), request state with lifecycle.
- **C — signing view and completion.** Public signing view, completion POST, completion
  marking, hard-delete on completion, "gone" on expiry/retry.
- **D — completion email + hardening.** Sender email-back on completion and failure,
  idempotency checks, rate limits, expiry-sweep job, retention verification test.

Each phase is gated by a checklist of acceptance criteria written at that phase — not by this
sketch. No phase proceeds without its criteria approved. The per-phase acceptance checklists
for this milestone live in
[`outbound-signing-milestones.md`](outbound-signing-milestones.md).

## 9. What stays unchanged

- The local single-owner in-browser PAdES signing flow (cert in memory, signature applied
  in browser, download, reset) — no edits.
- Local-first download path. No backend is in the critical path for a standalone prepare
  and download.
- Existing limits (50 MB per file, 150 MB combined, 200 pages) and local-first
  handling of documents.
- Documenso/vendor adoption — not adopted.
