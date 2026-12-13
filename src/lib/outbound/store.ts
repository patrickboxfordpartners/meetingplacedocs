/**
 * Ephemeral store for outbound requests — the only server-side state.
 *
 * The document bytes live in Vercel Blob (client-direct upload, private).
 * The only thing held here is the small JSON record: recipient, sender,
 * message, the transient email connection, the blob path, TTL and status.
 * Everything expires after the TTL and is deleted on completion.
 *
 * InMemoryStore is the unit-test/dev implementation. The production wiring
 * (Vercel Blob put/del/get behind this interface) lives in api/ — never in
 * the cross-platform library.
 */
import type { OutboundRecord } from './types';

export interface OutboundStore {
  /** Write the record. Throws if the blob path is invalid or bytes over cap. */
  putRecord(sessionId: string, record: OutboundRecord): Promise<void>;
  getRecord(sessionId: string): Promise<OutboundRecord | null>;
  delete(sessionId: string): Promise<void>;
  /** Delete the record and any other by-session data (used on completion/failure). */
  hardDelete(sessionId: string): Promise<void>;
}

/** In-memory implementation — used by unit tests and local dev. */
export class InMemoryStore implements OutboundStore {
  private records = new Map<string, OutboundRecord>();

  async putRecord(sessionId: string, record: OutboundRecord): Promise<void> {
    this.records.set(sessionId, { ...record });
  }

  async getRecord(sessionId: string): Promise<OutboundRecord | null> {
    const record = this.records.get(sessionId);
    return record ? { ...record } : null;
  }

  async delete(sessionId: string): Promise<void> {
    this.records.delete(sessionId);
  }

  async hardDelete(sessionId: string): Promise<void> {
    this.records.delete(sessionId);
  }
}

/** Read a record through the store, treating expired records as gone. */
export function isRecordExpired(record: OutboundRecord, now = new Date()): boolean {
  return Date.parse(record.expiresAt) <= now.getTime();
}

export async function getLiveRecord(
  store: OutboundStore,
  sessionId: string,
  now = new Date()
): Promise<OutboundRecord | null> {
  const record = await store.getRecord(sessionId);
  if (!record) return null;
  if (isRecordExpired(record, now)) {
    await store.hardDelete(sessionId);
    return null;
  }
  return record;
}
