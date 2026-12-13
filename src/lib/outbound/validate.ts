/**
 * Input validation for the send path. The browser is not the boundary —
 * this is the server-side contract. Size and page caps come from the limits
 * module; the caller's declarations are verified against real metadata
 * where it costs nothing (size, blob presence) and are the honest v1
 * contract where it does not (page count).
 */
import { LIMITS } from '../limits';
import type { SendRequestInput } from './types';

export interface ValidSendInput extends SendRequestInput {}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

export function isValidEmail(value: unknown): value is string {
  return typeof value === 'string' && value.length <= 320 && EMAIL_RE.test(value.trim());
}

/**
 * Validate the browser-supplied send input. Does not touch the network or
 * the store — pure validation.
 */
export function validateSendInput(input: unknown): { ok: true; value: ValidSendInput } | { ok: false; reason: string } {
  if (!input || typeof input !== 'object') {
    return { ok: false, reason: 'A send request is required.' };
  }
  const raw = input as Record<string, unknown>;

  const recipientEmail = typeof raw.recipientEmail === 'string' ? raw.recipientEmail.trim() : '';
  if (!isValidEmail(recipientEmail)) {
    return { ok: false, reason: 'Enter a valid recipient email address.' };
  }

  const senderEmail = typeof raw.senderEmail === 'string' ? raw.senderEmail.trim() : '';
  if (!isValidEmail(senderEmail)) {
    return { ok: false, reason: 'Enter your email address — it is the address the completion email goes to.' };
  }

  const message = typeof raw.message === 'string' ? raw.message.trim() : undefined;
  if (message && message.length > 2000) {
    return { ok: false, reason: 'The message is too long (2000 characters max).' };
  }

  const sessionId = typeof raw.sessionId === 'string' ? raw.sessionId.trim() : '';
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(sessionId)) {
    return { ok: false, reason: 'Invalid session id.' };
  }

  if (raw.provider !== 'postmark') {
    return { ok: false, reason: 'Unsupported email provider.' };
  }

  const fields = raw.providerFields;
  if (!fields || typeof fields !== 'object') {
    return { ok: false, reason: 'Email provider connection is missing.' };
  }
  const f = fields as Record<string, unknown>;
  const serverToken = typeof f.serverToken === 'string' ? f.serverToken.trim() : '';
  if (!serverToken || serverToken.length < 10 || serverToken.length > 256) {
    return { ok: false, reason: 'Invalid Postmark server token — paste the full token.' };
  }
  const fromEmail = typeof f.fromEmail === 'string' ? f.fromEmail.trim() : '';
  if (!isValidEmail(fromEmail)) {
    return { ok: false, reason: 'Enter the verified sender address (e.g. you@example.com) — it is the From header of the outbound email.' };
  }

  const documentPath = typeof raw.documentPath === 'string' ? raw.documentPath.trim() : '';
  if (!/^outbound\/[0-9a-f-]{36}\/document\.pdf$/i.test(documentPath)) {
    return { ok: false, reason: 'Invalid document path.' };
  }
  // The document path must embed the same session id the request claims.
  if (documentPath.slice('outbound/'.length, 'outbound/'.length + 36) !== sessionId) {
    return { ok: false, reason: 'Document path does not match the session id.' };
  }

  const pageCount = typeof raw.pageCount === 'number' ? raw.pageCount : NaN;
  if (!Number.isFinite(pageCount) || pageCount < 1) {
    return { ok: false, reason: 'The document must have at least one page.' };
  }
  if (pageCount > LIMITS.maxTotalPages) {
    return { ok: false, reason: `The document has ${pageCount} pages — the limit is ${LIMITS.maxTotalPages}.` };
  }

  return {
    ok: true,
    value: {
      recipientEmail,
      senderEmail,
      message: message || undefined,
      sessionId,
      provider: 'postmark',
      providerFields: { serverToken, fromEmail },
      pageCount,
      documentPath,
    },
  };
}
