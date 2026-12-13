/**
 * Vercel Blob backing for the outbound record store. Server-only — never in
 * the browser bundle. The document bytes live in Blob directly (client-direct
 * upload); the record is a small JSON file beside it, private, idempotent.
 *
 * Authentication is handled by the environment (BLOB_READ_WRITE_TOKEN);
 * nothing here hard-codes identities or secrets.
 */
import { get, put, del } from '@vercel/blob';
import type { OutboundRecord } from './types';
import type { OutboundStore } from './store';

const recordPath = (sessionId: string) => `outbound/${sessionId}/record.json`;

export class VercelBlobRecordStore implements OutboundStore {
  async putRecord(sessionId: string, record: OutboundRecord): Promise<void> {
    await put(recordPath(sessionId), JSON.stringify(record), {
      access: 'private',
      addRandomSuffix: false,
      allowOverwrite: true,
      contentType: 'application/json',
    });
  }

  async getRecord(sessionId: string): Promise<OutboundRecord | null> {
    const result = await get(recordPath(sessionId), { access: 'private' });
    if (!result || result.statusCode !== 200 || !result.stream) return null;
    const text = await new Response(result.stream).text();
    try {
      return JSON.parse(text) as OutboundRecord;
    } catch {
      return null;
    }
  }

  async delete(sessionId: string): Promise<void> {
    await del(recordPath(sessionId));
  }

  async hardDelete(sessionId: string): Promise<void> {
    // Best-effort delete of the record; the document deletion is handled by
    // the caller through deps.deleteDocument (hard-delete on completion).
    try {
      await del(recordPath(sessionId));
    } catch {
      // The TTL sweep is the backstop — the record must not block cleanup.
    }
  }
}

/** Read the document's real size from Blob metadata (server-side, authoritative). */
export async function headDocumentSize(documentPath: string): Promise<{ size: number } | null> {
  try {
    const { head } = await import('@vercel/blob');
    const info = await head(documentPath);
    return { size: info.size };
  } catch {
    return null;
  }
}

/** Hard-delete the document from Blob (used on email-failure cleanup). */
export async function deleteDocument(documentPath: string): Promise<void> {
  try {
    const { del } = await import('@vercel/blob');
    await del(documentPath);
  } catch {
    // The TTL is the backstop.
  }
}
