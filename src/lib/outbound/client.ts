/**
 * Browser-side send flow — prepare, upload (client-direct to Vercel Blob),
 * then ask the server to create the tracked request and send the email.
 *
 * The browser uploads the document directly with a presigned URL minted by
 * the server route (/api/uploads) — never through a function body, which
 * keeps big documents off the function path entirely.
 */
import { uploadPresigned } from '@vercel/blob/client';
import { LIMITS } from '../limits';
import { isValidEmail } from './validate';

export interface PreparedDocument {
  bytes: Uint8Array;
  pageCount: number;
}

export interface SendInput {
  recipientEmail: string;
  senderEmail: string;
  message?: string;
  providerFields: {
    serverToken: string;
    fromEmail: string;
  };
}

export type SendFailureReason =
  | 'invalid-email'
  | 'invalid-sender'
  | 'invalid-token'
  | 'invalid-from'
  | 'too-big'
  | 'too-many-pages'
  | 'empty'
  | 'upload-failed'
  | 'send-failed';

export interface SendOutcome {
  ok: boolean;
  reason?: string;
}

export interface SendDeps {
  /** Produce the prepared document (buildPdf or equivalent). */
  prepare: () => Promise<PreparedDocument>;
  /** Browser crypto for the session id — injectable for tests. */
  randomUUID?: () => string;
  /** Overridable upload for tests. Uses the real client upload by default. */
  uploadFile?: (path: string, body: Blob, options: object) => Promise<unknown>;
  /** Overridable fetch for the send call — injectable for tests. */
  fetchSend?: (input: unknown) => Promise<SendOutcome>;
}

/**
 * Run the whole send flow. Fails through every step honestly: no fake
 * success — if anything fails, nothing is kept.
 */
export async function sendOutbound(input: SendInput, deps: SendDeps): Promise<SendOutcome> {
  const recipientEmail = input.recipientEmail.trim();
  const senderEmail = input.senderEmail.trim();

  if (!isValidEmail(recipientEmail)) {
    return { ok: false, reason: 'Enter a valid recipient email address.' };
  }
  if (!isValidEmail(senderEmail)) {
    return { ok: false, reason: 'Enter your email address — it is where the completion email goes.' };
  }
  const serverToken = input.providerFields.serverToken.trim();
  const fromEmail = input.providerFields.fromEmail.trim();
  if (!serverToken || serverToken.length < 10) {
    return { ok: false, reason: 'Enter the Postmark server token — paste the full token.' };
  }
  if (!isValidEmail(fromEmail)) {
    return { ok: false, reason: 'Enter the verified sender address (e.g. you@example.com). It is the From header of the outbound email.' };
  }
  const message = (input.message ?? '').trim();
  if (message.length > 2000) {
    return { ok: false, reason: 'The message is too long (2000 characters max).' };
  }

  // 1. Prepare the document (the same builder the sign flow uses).
  let prepared: PreparedDocument;
  try {
    prepared = await deps.prepare();
  } catch (err) {
    return { ok: false, reason: `Could not prepare the document — ${(err as Error)?.message ?? 'unknown error'}` };
  }
  if (!prepared || prepared.bytes.byteLength === 0) {
    return { ok: false, reason: 'The prepared document is empty — nothing to send.' };
  }
  if (prepared.bytes.byteLength > LIMITS.maxFileBytes) {
    return { ok: false, reason: `The prepared document is ${Math.round(prepared.bytes.byteLength / (1024 * 1024))} MB — the limit is ${LIMITS.maxFileBytes / (1024 * 1024)} MB. Remove pages and try again.` };
  }
  if (prepared.pageCount > LIMITS.maxTotalPages) {
    return { ok: false, reason: `The document has ${prepared.pageCount} pages — the limit is ${LIMITS.maxTotalPages}. Remove pages and try again.` };
  }

  // 2. Session id + upload the document to Vercel Blob (client-direct).
  const sessionId = (deps.randomUUID ?? (() => crypto.randomUUID()))();
  const path = `outbound/${sessionId}/document.pdf`;
  const blob = new Blob([prepared.bytes as BlobPart], { type: 'application/pdf' });
  try {
    const doUpload = deps.uploadFile ?? ((p: string, b: Blob, o: object) =>
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (uploadPresigned as any)(p, b, o)
    );
    await doUpload(path, blob, {
      access: 'private',
      handleUploadUrl: '/api/uploads',
      contentType: 'application/pdf',
      multipart: prepared.bytes.byteLength > 5 * 1024 * 1024,
    });
  } catch (err) {
    return {
      ok: false,
      reason: `The document could not be uploaded — ${(err as Error)?.message ?? 'unknown upload error'}. Nothing has been sent; try again.`,
    };
  }

  // 3. Create the tracked request + send the email.
  const sendInput = {
    recipientEmail,
    senderEmail,
    message: message || undefined,
    sessionId,
    provider: 'postmark',
    providerFields: { serverToken, fromEmail },
    pageCount: prepared.pageCount,
    documentPath: path,
  };
  try {
    if (deps.fetchSend) return await deps.fetchSend(sendInput);
    const response = await fetch('/api/send', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(sendInput),
    });
    const body = await response.json().catch(() => ({}));
    if (response.ok && body?.ok === true) {
      return { ok: true };
    }
    return { ok: false, reason: body?.reason ?? `The request could not be sent (HTTP ${response.status}).` };
  } catch (err) {
    return { ok: false, reason: `The request could not be sent — ${(err as Error)?.message ?? 'network error'}. The document stays in your browser; nothing was kept.` };
  }
}
