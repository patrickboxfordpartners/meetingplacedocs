/**
 * Completion — the recipient finished signing. Pure logic with injectable
 * dependencies; the Vercel routes are the adapter.
 *
 * Fail-closed everywhere: an expired or already-completed request is gone,
 * never re-signable; a missing or over-cap artifact never completes the
 * request; nothing half-done stays. The original document is hard-deleted
 * on completion — the original is the sensitive bytes, the artifact is the
 * recorded outcome.
 */
import { LIMITS } from '../limits';
import { isRecordExpired, type OutboundStore } from './store';
import type { OutboundRecord, CompleteRequestInput, CompleteResult } from './types';

export interface CompleteDeps {
  store: OutboundStore;
  /** Verify an artifact exists and get its size (server-side metadata). */
  headDocument: (path: string) => Promise<{ size: number } | null>;
  /** Hard-delete the original document (the sensitive bytes). */
  deleteDocument: (path: string) => Promise<void>;
  /** Clock — injectable for tests. */
  now?: () => Date;
}

const SESSION_ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The artifact path convention — same outbound/{sessionId}/ convention as the document. */
export function isArtifactPath(path: string, sessionId: string): boolean {
  return path === `outbound/${sessionId}/completed.pdf`;
}

/**
 * Complete the request: validate the artifact, mark the record completed
 * (with signature metadata), hard-delete the original document.
 */
export async function completeRequest(input: unknown, deps: CompleteDeps): Promise<CompleteResult> {
  const now = (deps.now ?? (() => new Date()))();

  // 1. Validate the payload.
  if (!input || typeof input !== 'object') {
    return { ok: false, reason: 'A completion request is required.' };
  }
  const raw = input as Record<string, unknown>;
  const sessionId = typeof raw.sessionId === 'string' ? raw.sessionId.trim() : '';
  if (!SESSION_ID_RE.test(sessionId)) {
    return { ok: false, reason: 'Invalid session id.' };
  }
  const artifactPath = typeof raw.artifactPath === 'string' ? raw.artifactPath.trim() : '';
  if (!isArtifactPath(artifactPath, sessionId)) {
    return { ok: false, reason: 'Invalid artifact path.' };
  }
  const signerName =
    typeof raw.signerName === 'string' && raw.signerName.trim() ? raw.signerName.trim().slice(0, 200) : undefined;

  // 2. Read the record — a missing record is not a signature.
  const record = await deps.store.getRecord(sessionId).catch(() => null);
  if (!record) {
    return { ok: false, reason: 'This signing request is no longer valid.' };
  }
  if (isRecordExpired(record, now)) {
    // Expired — hard-delete through getLiveRecord semantics... here we call
    // the store's own hardDelete for tidiness.
    await deps.store.hardDelete(sessionId).catch(() => {});
    return { ok: false, reason: 'This signing request has expired.' };
  }
  if (record.status === 'completed') {
    return { ok: false, reason: 'This request is already completed — only the first completion counts.' };
  }

  // 3. Verify the artifact exists and is within cap.
  let artifactSize: number | null;
  try {
    const head = await deps.headDocument(artifactPath);
    artifactSize = head ? head.size : null;
  } catch {
    artifactSize = null;
  }
  if (artifactSize === null || artifactSize <= 0) {
    return { ok: false, reason: 'The completed artifact is not present — try signing again.' };
  }
  if (artifactSize > LIMITS.maxFileBytes) {
    return { ok: false, reason: 'The completed artifact is over the size limit.' };
  }

  // 4. Update the record to completed (metadata carries the signature).
  const completed: OutboundRecord = {
    ...record,
    status: 'completed',
    completedAt: now.toISOString(),
    artifactPath,
    artifactSizeBytes: artifactSize,
    signerName,
  };
  try {
    await deps.store.putRecord(sessionId, completed);
  } catch (err) {
    return { ok: false, reason: `Could not record the completion — ${(err as Error)?.message ?? 'store error'}` };
  }

  // 5. Hard-delete the original document — the sensitive bytes are now
  // superseded by the artifact. Best-effort: the sweep is the backstop.
  try {
    await deps.deleteDocument(record.documentPath);
  } catch {
    // Best-effort — the sweep is the backstop.
  }

  return { ok: true, sessionId, status: 'completed' };
}
