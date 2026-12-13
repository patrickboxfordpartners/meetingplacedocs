import { describe, expect, it } from 'vitest';
import { sweep } from '../src/lib/outbound/sweep';
import { InMemoryStore } from '../src/lib/outbound/store';
import type { OutboundRecord } from '../src/lib/outbound/types';

const SESSION = '11111111-2222-4333-8444-555555555555';
const FRESH_SESSION = '99999999-9999-4999-8999-999999999999';

function record(overrides: Partial<OutboundRecord> = {}): OutboundRecord {
  return {
    sessionId: SESSION,
    recipientEmail: 'recipient@example.com',
    senderEmail: 'sender@example.com',
    connection: { provider: 'postmark', serverToken: 'x'.repeat(20), fromEmail: 'you@example.com' },
    documentPath: `outbound/${SESSION}/document.pdf`,
    sizeBytes: 10 * 1024,
    pageCount: 2,
    sentAt: new Date('2026-12-13T00:00:00Z').toISOString(),
    expiresAt: new Date('2026-12-13T00:00:00Z').toISOString(), // already past or fresh — set per case
    status: 'pending',
    ...overrides,
  };
}

function fakeDeps(overrides: Record<string, unknown> = {}) {
  const deleted: string[] = [];
  return {
    store: new InMemoryStore(),
    listRecordPaths: async () => [`outbound/${SESSION}/record.json`],
    deleteBlob: async (path: string) => { deleted.push(path); },
    now: () => new Date('2026-12-14T00:00:00Z'),
    deleted,
    ...overrides,
  };
}

describe('sweep', () => {
  it('hard-deletes expired records with document and artifact', async () => {
    const store = new InMemoryStore();
    await store.putRecord(SESSION, record({
      expiresAt: new Date('2026-12-13T00:00:00Z').toISOString(),
      status: 'completed',
      artifactPath: `outbound/${SESSION}/completed.pdf`,
    }));
    const deleted: string[] = [];
    const result = await sweep({
      store,
      listRecordPaths: async () => [`outbound/${SESSION}/record.json`],
      deleteBlob: async (path) => { deleted.push(path); },
      now: () => new Date('2026-12-14T00:00:00Z'),
    });

    expect(result.expired).toBe(1);
    expect(await store.getRecord(SESSION)).toBeNull();
    expect(deleted).toContain(`outbound/${SESSION}/document.pdf`);
    expect(deleted).toContain(`outbound/${SESSION}/completed.pdf`);
  });

  it('does not touch fresh records', async () => {
    const store = new InMemoryStore();
    await store.putRecord(FRESH_SESSION, record({
      sessionId: FRESH_SESSION,
      documentPath: `outbound/${FRESH_SESSION}/document.pdf`,
      expiresAt: new Date('2026-12-20T00:00:00Z').toISOString(),
    }));
    const deleted: string[] = [];
    const result = await sweep({
      store,
      listRecordPaths: async () => [`outbound/${FRESH_SESSION}/record.json`],
      deleteBlob: async (path) => { deleted.push(path); },
      now: () => new Date('2026-12-14T00:00:00Z'),
    });

    expect(result.expired).toBe(0);
    expect(await store.getRecord(FRESH_SESSION)).not.toBeNull();
    expect(deleted).toEqual([]);
  });

  it('skips malformed record paths without throwing', async () => {
    const deps = fakeDeps({
      listRecordPaths: async () => [
        'garbage.json',
        `outbound/not-a-uuid/record.json`,
        `outbound/${SESSION}/record.json`,
      ],
    });
    const store = new InMemoryStore();
    await store.putRecord(SESSION, record({ expiresAt: new Date('2026-12-10T00:00:00Z').toISOString() }));
    const result = await sweep({ ...deps, store });

    expect(result.skipped).toBe(2);
    expect(result.expired).toBe(1);
  });

  it('cleans unreadable record paths by deleting standard paths', async () => {
    // The record is gone (unreadable) but the paths exist in the list — scrub.
    const deps = fakeDeps({
      listRecordPaths: async () => [`outbound/${SESSION}/record.json`],
    });
    const store = new InMemoryStore();
    // Note: no record — keep the "unreadable" semantics.
    const result = await sweep({ ...deps, store });

    expect(result.expired).toBe(1);
    expect(result.blobsDeleted).toBeGreaterThan(0);
  });

  it('deletes document only once when artifact and document paths are the same', async () => {
    const store = new InMemoryStore();
    await store.putRecord(SESSION, record({
      expiresAt: new Date('2026-12-10T00:00:00Z').toISOString(),
      artifactPath: `outbound/${SESSION}/document.pdf`, // identical — must not double-delete
    }));
    const deleted: string[] = [];
    const result = await sweep({
      store,
      listRecordPaths: async () => [`outbound/${SESSION}/record.json`],
      deleteBlob: async (path) => { deleted.push(path); },
      now: () => new Date('2026-12-14T00:00:00Z'),
    });

    expect(result.expired).toBe(1);
    // document delete is counted once; the artifact guard prevents a second delete
    expect(deleted).toEqual([`outbound/${SESSION}/document.pdf`]);
  });

  it('deletes orphaned documents whose records are gone', async () => {
    // Record exists in the listing... no — orphan = document with no record.
    // Deleting must not touch any fresh document.
    const store = new InMemoryStore();
    await store.putRecord(FRESH_SESSION, record({
      sessionId: FRESH_SESSION,
      documentPath: `outbound/${FRESH_SESSION}/document.pdf`,
      expiresAt: new Date('2026-12-20T00:00:00Z').toISOString(),
    }));
    const deleted: string[] = [];
    const result = await sweep({
      store,
      listRecordPaths: async () => [`outbound/${FRESH_SESSION}/record.json`],
      listDocumentPaths: async () => [
        `outbound/${FRESH_SESSION}/document.pdf`,
        `outbound/${SESSION}/document.pdf`,
        `outbound/${SESSION}/completed.pdf`,
      ],
      deleteBlob: async (path) => { deleted.push(path); },
      now: () => new Date('2026-12-14T00:00:00Z'),
    });

    expect(result.expired).toBe(0); // fresh record — untouched
    expect(deleted).toContain(`outbound/${SESSION}/document.pdf`);
    expect(deleted).toContain(`outbound/${SESSION}/completed.pdf`);
    expect(deleted).not.toContain(`outbound/${FRESH_SESSION}/document.pdf`);
  });

  it('deletes orphan documents when the record listing fails to include them', async () => {
    // A fresh record for SESSION (never expired) + a bogus record path + a
    // document with no record at all — only the orphan is destroyed.
    const store = new InMemoryStore();
    await store.putRecord(SESSION, record({
      sessionId: SESSION,
      documentPath: `outbound/${SESSION}/document.pdf`,
      expiresAt: new Date('2026-12-20T00:00:00Z').toISOString(),
    }));
    const deleted: string[] = [];
    const result = await sweep({
      store,
      listRecordPaths: async () => [
        `outbound/${SESSION}/record.json`,
        'garbage.json',
      ],
      listDocumentPaths: async () => [
        `outbound/${SESSION}/document.pdf`,
        `outbound/88888888-8888-4888-8888-888888888888/document.pdf`,
        `outbound/88888888-8888-4888-8888-888888888888/completed.pdf`,
      ],
      deleteBlob: async (path) => { deleted.push(path); },
      now: () => new Date('2026-12-14T00:00:00Z'),
    });

    expect(result.expired).toBe(0);
    expect(result.skipped).toBe(1);
    expect(deleted).toContain(`outbound/88888888-8888-4888-8888-888888888888/document.pdf`);
    expect(deleted).toContain(`outbound/88888888-8888-4888-8888-888888888888/completed.pdf`);
    expect(deleted).not.toContain(`outbound/${SESSION}/document.pdf`);
  });

  it('returns zeros when the store listing fails', async () => {
    const result = await sweep({
      store: new InMemoryStore(),
      listRecordPaths: async () => { throw new Error('store unreachable'); },
      deleteBlob: async () => {},
    });
    expect(result).toEqual({ expired: 0, blobsDeleted: 0, skipped: 0 });
  });
});
