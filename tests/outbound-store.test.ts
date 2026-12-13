import { describe, it, expect } from 'vitest';
import { InMemoryStore, getLiveRecord, isRecordExpired } from '../src/lib/outbound/store';
import type { OutboundRecord } from '../src/lib/outbound/types';

const SESSION = '11111111-2222-4333-8444-555555555555';

function record(overrides: Partial<OutboundRecord> = {}): OutboundRecord {
  return {
    sessionId: SESSION,
    recipientEmail: 'recipient@example.com',
    senderEmail: 'sender@example.com',
    connection: { provider: 'postmark', serverToken: 'x'.repeat(20), fromEmail: 'you@example.com' },
    documentPath: `outbound/${SESSION}/document.pdf`,
    sizeBytes: 1234,
    pageCount: 3,
    sentAt: new Date().toISOString(),
    expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString(),
    status: 'pending',
    ...overrides,
  };
}

describe('InMemoryStore', () => {
  it('round-trips a record', async () => {
    const store = new InMemoryStore();
    const rec = record();
    await store.putRecord(SESSION, rec);
    const got = await store.getRecord(SESSION);
    expect(got).toEqual(rec);
  });

  it('returns null for an unknown session', async () => {
    const store = new InMemoryStore();
    expect(await store.getRecord('nope')).toBeNull();
  });

  it('deletes a record', async () => {
    const store = new InMemoryStore();
    await store.putRecord(SESSION, record());
    await store.delete(SESSION);
    expect(await store.getRecord(SESSION)).toBeNull();
  });

  it('hardDelete removes the record', async () => {
    const store = new InMemoryStore();
    await store.putRecord(SESSION, record());
    await store.hardDelete(SESSION);
    expect(await store.getRecord(SESSION)).toBeNull();
  });

  it('stores copies, not references', async () => {
    const store = new InMemoryStore();
    const rec = record();
    await store.putRecord(SESSION, rec);
    rec.recipientEmail = 'mutated@evil.com';
    const got = await store.getRecord(SESSION);
    expect(got?.recipientEmail).toBe('recipient@example.com');
  });
});

describe('getLiveRecord', () => {
  it('returns the record when it is fresh', async () => {
    const store = new InMemoryStore();
    const rec = record();
    await store.putRecord(SESSION, rec);
    const got = await getLiveRecord(store, SESSION);
    expect(got?.sessionId).toBe(SESSION);
  });

  it('hard-deletes an expired record and returns null', async () => {
    const store = new InMemoryStore();
    const stale = record({ expiresAt: new Date(Date.now() - 60_000).toISOString() });
    await store.putRecord(SESSION, stale);
    const got = await getLiveRecord(store, SESSION);
    expect(got).toBeNull();
    // Hard-delete: gone from the store entirely.
    expect(await store.getRecord(SESSION)).toBeNull();
  });
});

describe('isRecordExpired', () => {
  it('detects expiry by comparing timestamps', () => {
    const fresh = record({ expiresAt: new Date(Date.now() + 60_000).toISOString() });
    expect(isRecordExpired(fresh)).toBe(false);
    const stale = record({ expiresAt: new Date(Date.now() - 60_000).toISOString() });
    expect(isRecordExpired(stale)).toBe(true);
  });
});
