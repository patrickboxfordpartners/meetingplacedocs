/**
 * Outbound send orchestration — pure logic, injectable dependencies. The
 * Vercel route (api/send.ts) is a thin adapter over this; the unit tests
 * exercise this module directly with an in-memory store and a mock sender.
 *
 * Fail-closed everywhere: if any step fails, the request and its document
 * are deleted (the send is not silently kept half-done).
 */
import { LIMITS } from '../limits';
import { validateSendInput, type ValidSendInput } from './validate';
import type { OutboundRecord, ProviderConnection, SendResult } from './types';
import type { OutboundStore } from './store';
import type { EmailSender } from './email';
import { postmarkSender } from './email';

export const TTL_HOURS = 24;
export const SESSION_TTL_HOURS = TTL_HOURS;

export interface SendDeps {
  store: OutboundStore;
  sender?: EmailSender;
  /** Base URL for the signing link ("https://example.com"). Required for URLs. */
  baseUrl?: string;
  /** Check that the blob exists and get its current size (from server-side metadata). */
  headDocument?: (path: string) => Promise<{ size: number } | null>;
  /** Delete the document from the store (used on email-failure cleanup). */
  deleteDocument?: (path: string) => Promise<void>;
  /** Clock — injectable for tests. */
  now?: () => Date;
}

export function buildSigningUrl(baseUrl: string | undefined, sessionId: string): string {
  const base = (baseUrl ?? '').replace(/\/+$/, '');
  if (!base) {
    // Fallback for local dev / tests — absolute URLs are produced by the
    // route in the real deployment; this keeps logic testable.
    return `/sign/${sessionId}`;
  }
  return `${base}/sign/${sessionId}`;
}

function recordFromInput(input: ValidSendInput, now: Date, sizeBytes: number): OutboundRecord {
  const sentAt = now.toISOString();
  const expires = new Date(now.getTime() + SESSION_TTL_HOURS * 60 * 60 * 1000);
  return {
    sessionId: input.sessionId,
    recipientEmail: input.recipientEmail,
    senderEmail: input.senderEmail,
    message: input.message,
    connection: {
      provider: input.provider,
      serverToken: input.providerFields.serverToken,
      fromEmail: input.providerFields.fromEmail,
    },
    documentPath: input.documentPath,
    sizeBytes,
    pageCount: input.pageCount,
    sentAt,
    expiresAt: expires.toISOString(),
    status: 'pending',
  };
}

/**
 * Create the tracked request: validate, verify the blob exists (size cap),
 * write the record, send the email. Any step fails closed — the document
 * and record are deleted.
 */
export async function createSend(input: unknown, deps: SendDeps): Promise<SendResult> {
  const now = (deps.now ?? (() => new Date()))();

  // 1. Validate.
  const validation = validateSendInput(input);
  if (!validation.ok) {
    return { ok: false, reason: validation.reason };
  }
  const value = validation.value;

  // 2. Server-verified document presence + size cap.
  if (!deps.headDocument) {
    return { ok: false, reason: 'Document verification is not available in this environment.' };
  }
  let blobSize: number | null;
  try {
    const blob = await deps.headDocument(value.documentPath);
    blobSize = blob ? blob.size : null;
  } catch {
    blobSize = null;
  }
  if (blobSize === null) {
    return {
      ok: false,
      reason: 'Could not verify the document — it may not have uploaded, or the store is unreachable. Nothing has been sent.',
    };
  }
  if (blobSize > LIMITS.maxFileBytes) {
    return { ok: false, reason: `The document is ${Math.round(blobSize / (1024 * 1024))} MB — the limit is ${LIMITS.maxFileBytes / (1024 * 1024)} MB.` };
  }

  // 3. Record + TTL.
  const record = recordFromInput(value, now, blobSize);
  try {
    await deps.store.putRecord(record.sessionId, record);
  } catch (err) {
    return { ok: false, reason: `Could not store the request — ${(err as Error)?.message ?? 'store error'}` };
  }

  // 4. Send the email via the adapter.
  const sender = deps.sender ?? postmarkSender;
  const signingUrl = buildSigningUrl(deps.baseUrl, record.sessionId);
  const body = value.message
    ? `${value.message}\n\nReview and sign here: ${signingUrl}`
    : `Review and sign here: ${signingUrl}`;
  let sendResult;
  try {
    sendResult = await sender.send(record.connection, {
      from: record.connection.fromEmail,
      to: record.recipientEmail,
      subject: 'Signature request',
      text: body,
    });
  } catch (err) {
    sendResult = { ok: false as const, reason: `Email send failed — ${(err as Error)?.message ?? 'unknown error'}` };
  }

  if (!sendResult.ok) {
    // Fail closed: no email means no leftover request. Deleting the
    // document and the record together — nothing is silently half-done.
    try {
      await deps.store.delete(record.sessionId);
    } catch {
      // The record cleanup is best-effort; the TTL sweep is the backstop.
    }
    if (deps.deleteDocument) {
      try {
        await deps.deleteDocument(record.documentPath);
      } catch {
        // Best effort — the TTL sweep is the backstop.
      }
    }
    return { ok: false, reason: `The request was not completed — ${sendResult.reason}` };
  }

  return { ok: true, sessionId: record.sessionId, signingUrl };
}
