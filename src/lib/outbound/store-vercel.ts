/**
 * Vercel Blob backing for the outbound record store. Server-only — never in
 * the browser bundle. The document bytes live in Blob directly (client-direct
 * upload); the record is a small JSON file beside it, private, idempotent.
 *
 * Authentication is handled by the environment — the project deploys with
 * Vercel OIDC (BLOB_STORE_ID + the run-time OIDC token); no identity or
 * secret is hard-coded here.
 */
import { get, put, del, list, head } from '@vercel/blob';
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

/** List the record paths for every outbound request (e.g. for the sweep). */
export async function listOutboundRecordPaths(): Promise<string[]> {
  const { blobs } = await list({ prefix: 'outbound/' });
  return blobs.map((b) => b.pathname).filter((p) => p.endsWith('/record.json'));
}

/** List document + completed-artifact paths in the outbound prefix (e.g. for the sweep). */
export async function listOutboundDocumentPaths(): Promise<string[]> {
  const { blobs } = await list({ prefix: 'outbound/' });
  return blobs
    .map((b) => b.pathname)
    .filter((p) => /^outbound\/[0-9a-f-]{36}\/(document|completed)\.pdf$/i.test(p));
}

/** Read the bytes of a blob (the prepared document) for the signing view. */
export async function readDocumentBytes(documentPath: string): Promise<{ bytes: Uint8Array; size: number } | null> {
  try {
    const result = await get(documentPath, { access: 'private' });
    if (!result || result.statusCode !== 200 || !result.stream) return null;
    const response = new Response(result.stream);
    const buffer = await response.arrayBuffer();
    return { bytes: new Uint8Array(buffer), size: buffer.byteLength };
  } catch {
    return null;
  }
}
