/**
 * Expiry sweep — hard-delete records past TTL (and everything stored with
 * them). Pure logic with injectable dependencies; the Vercel route is the
 * adapter wired to Vercel Blob.
 *
 * Sweeps delete: the record, the document, the completed artifact. Fresh
 * records are never touched. A malformed record path is skipped, never
 * throws. Documents whose records no longer exist (orphans — e.g. a send
 * that kept the bytes but lost the record) are deleted too: nothing under
 * the outbound prefix outlives its record.
 */
import { isRecordExpired, type OutboundStore } from './store';
import type { OutboundRecord } from './types';

export interface SweepDeps {
  store: OutboundStore;
  /** List the record paths in the store (e.g. ["outbound/{uuid}/record.json", ...]). */
  listRecordPaths: () => Promise<string[]>;
  /** List document + artifact paths in the store — used to clean orphans. */
  listDocumentPaths?: () => Promise<string[]>;
  /** Hard-delete a blob path (original document or completed artifact). */
  deleteBlob: (path: string) => Promise<void>;
  /** Clock — injectable for tests. */
  now?: () => Date;
}

export interface SweepResult {
  /** Records expired and deleted. */
  expired: number;
  /** Documents and artifacts removed (best-effort count). */
  blobsDeleted: number;
  /** Malformed or unreadable record paths skipped. */
  skipped: number;
}

const SESSION_ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function sessionIdFromPath(path: string): string | null {
  const match = /^outbound\/([0-9a-f-]{36})\/record\.json$/i.exec(path.trim());
  if (!match) return null;
  const sessionId = match[1];
  if (!SESSION_ID_RE.test(sessionId)) return null;
  return sessionId;
}

export async function sweep(deps: SweepDeps): Promise<SweepResult> {
  const now = (deps.now ?? (() => new Date()))();
  let recordPaths: string[];
  try {
    recordPaths = await deps.listRecordPaths();
  } catch {
    return { expired: 0, blobsDeleted: 0, skipped: 0 };
  }

  let expired = 0;
  let blobsDeleted = 0;
  let skipped = 0;
  // Sessions whose records exist and are still fresh — their documents are
  // legitimate and must never be swept, even by the orphan pass.
  const liveSessions = new Set<string>();

  for (const path of recordPaths) {
    const sessionId = sessionIdFromPath(path);
    if (!sessionId) {
      skipped += 1;
      continue;
    }

    let record: OutboundRecord | null = null;
    try {
      record = await deps.store.getRecord(sessionId);
    } catch {
      record = null;
    }

    // Expired or unreadable — delete both the record and the blobs it
    // referenced (best-effort), whether readable or not.
    const isExpired = record ? isRecordExpired(record, now) : true;
    if (!isExpired) {
      liveSessions.add(sessionId);
      continue;
    }

    if (record) {
      if (record.documentPath) {
        try {
          await deps.deleteBlob(record.documentPath);
          blobsDeleted += 1;
        } catch {
          // Best-effort — the TTL sweep is the backstop for anything missed.
        }
      }
      if (record.artifactPath && record.artifactPath !== record.documentPath) {
        try {
          await deps.deleteBlob(record.artifactPath);
          blobsDeleted += 1;
        } catch {
          // See above.
        }
      }
    }
    // Defensive: if the record is gone or malformed, still try the standard
    // paths — the store must not keep sensitive bytes after the record dies.
    if (!record) {
      try {
        await deps.deleteBlob(`outbound/${sessionId}/document.pdf`);
        await deps.deleteBlob(`outbound/${sessionId}/completed.pdf`);
        blobsDeleted += 1;
      } catch {
        // Best-effort.
      }
    }
    try {
      await deps.store.hardDelete(sessionId);
    } catch {
      // Best-effort — the record is gone regardless of the delete call.
    }
    expired += 1;
  }

  // Orphan cleanup: delete document/artifact paths with no (or a deleted)
  // record — e.g. an upload whose record write failed afterward. Fresh
  // records' documents are never touched.
  let documentPaths: string[] = [];
  try {
    documentPaths = deps.listDocumentPaths ? await deps.listDocumentPaths() : [];
  } catch {
    documentPaths = [];
  }
  for (const path of documentPaths) {
    const match = /^outbound\/([0-9a-f-]{36})\/(document|completed)\.pdf$/i.exec(path.trim());
    if (!match) continue;
    const sessionId = match[1];
    if (liveSessions.has(sessionId)) continue;
    try {
      await deps.deleteBlob(path);
      blobsDeleted += 1;
    } catch {
      // Best-effort.
    }
  }

  return { expired, blobsDeleted, skipped };
}
