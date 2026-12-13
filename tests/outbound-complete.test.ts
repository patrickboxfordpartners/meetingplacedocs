import { describe, expect, it } from 'vitest';
import { completeRequest, isArtifactPath } from '../src/lib/outbound/complete';
import { InMemoryStore } from '../src/lib/outbound/store';
import type { OutboundRecord } from '../src/lib/outbound/types';

const SESSION = '11111111-2222-4333-8444-555555555555';

function pendingRecord(overrides: Partial<OutboundRecord> = {}): OutboundRecord {
  return {
    sessionId: SESSION,
    recipientEmail: 'recipient@example.com',
    senderEmail: 'sender@example.com',
    connection: { provider: 'postmark', serverToken: 'x'.repeat(20), fromEmail: 'you@example.com' },
    documentPath: `outbound/${SESSION}/document.pdf`,
    sizeBytes: 10 * 1024,
    pageCount: 2,
    sentAt: new Date('2026-12-13T00:00:00Z').toISOString(),
    expiresAt: new Date('2026-12-14T00:00:00Z').toISOString(),
    status: 'pending',
    ...overrides,
  };
}

function fakeDeps(overrides: Record<string, unknown> = {}) {
  const deletions: string[] = [];
  return {
    store: new InMemoryStore(),
    headDocument: async (_path: string) => ({ size: 42 * 1024 }),
    deleteDocument: async (path: string) => { deletions.push(path); },
    now: () => new Date('2026-12-13T12:00:00Z'),
    ...overrides,
  };
}

const validInput = () => ({
  sessionId: SESSION,
  artifactPath: `outbound/${SESSION}/completed.pdf`,
  signerName: 'Reviewer',
});

describe('isArtifactPath', () => {
  it('matches only the completed artifact path', () => {
    expect(isArtifactPath(`outbound/${SESSION}/completed.pdf`, SESSION)).toBe(true);
    expect(isArtifactPath(`outbound/${SESSION}/document.pdf`, SESSION)).toBe(false);
    expect(isArtifactPath(`outbound/${SESSION}/other.pdf`, SESSION)).toBe(false);
    expect(isArtifactPath(`outbound/${SESSION}/completed.pdf`, '99999999-9999-4999-8999-999999999999')).toBe(false);
  });
});

describe('completeRequest', () => {
  it('completes a pending request: record updated, original deleted', async () => {
    const store = new InMemoryStore();
    await store.putRecord(SESSION, pendingRecord());
    const deleted: string[] = [];
    const deps = fakeDeps({
      store,
      deleteDocument: async (path: string) => { deleted.push(path); },
    });
    const result = await completeRequest(validInput(), deps);

    expect(result.ok).toBe(true);
    const record = await store.getRecord(SESSION);
    expect(record?.status).toBe('completed');
    expect(record?.signerName).toBe('Reviewer');
    expect(record?.artifactPath).toBe(`outbound/${SESSION}/completed.pdf`);
    expect(record?.artifactSizeBytes).toBe(42 * 1024);
    expect(record?.completedAt).toBe('2026-12-13T12:00:00.000Z');
    // The original document is hard-deleted.
    expect(deleted).toEqual([`outbound/${SESSION}/document.pdf`]);
  });

  it('rejects double-completion', async () => {
    const store = new InMemoryStore();
    await store.putRecord(SESSION, pendingRecord({ status: 'completed' }));
    const deps = fakeDeps({ store });
    const result = await completeRequest(validInput(), deps);
    expect(result.ok).toBe(false);
    expect(result.ok === false && result.reason).toMatch(/already completed/i);
  });

  it('rejects an expired request (hard-deletes the record)', async () => {
    const store = new InMemoryStore();
    await store.putRecord(
      SESSION,
      pendingRecord({ expiresAt: new Date('2026-12-12T00:00:00Z').toISOString() })
    );
    const deps = fakeDeps({ store });
    const result = await completeRequest(validInput(), deps);
    expect(result.ok).toBe(false);
    expect(await store.getRecord(SESSION)).toBeNull();
  });

  it('rejects a missing request', async () => {
    const store = new InMemoryStore();
    const deps = fakeDeps({ store });
    const result = await completeRequest(validInput(), deps);
    expect(result.ok).toBe(false);
  });

  it('rejects an invalid session id', async () => {
    const deps = fakeDeps();
    const result = await completeRequest({ sessionId: 'not-a-uuid', artifactPath: 'outbound/x/completed.pdf' }, deps);
    expect(result.ok).toBe(false);
  });

  it('rejects an artifact path that does not match the session', async () => {
    const deps = fakeDeps({ store: new InMemoryStore() });
    const other = '99999999-9999-4999-8999-999999999999';
    const result = await completeRequest(
      { sessionId: SESSION, artifactPath: `outbound/${other}/completed.pdf` },
      deps
    );
    expect(result.ok).toBe(false);
  });

  it('rejects an artifact path outside the outbound convention', async () => {
    const deps = fakeDeps({ store: new InMemoryStore() });
    const result = await completeRequest({ sessionId: SESSION, artifactPath: `evil/${SESSION}/completed.pdf` }, deps);
    expect(result.ok).toBe(false);
  });

  it('rejects a missing artifact', async () => {
    const store = new InMemoryStore();
    await store.putRecord(SESSION, pendingRecord());
    const deps = fakeDeps({
      store,
      headDocument: async () => null,
    });
    const result = await completeRequest(validInput(), deps);
    expect(result.ok).toBe(false);
    // The record stays pending so the signer can retry.
    const record = await store.getRecord(SESSION);
    expect(record?.status).toBe('pending');
  });

  it('rejects an over-cap artifact', async () => {
    const store = new InMemoryStore();
    await store.putRecord(SESSION, pendingRecord());
    const deps = fakeDeps({
      store,
      headDocument: async () => ({ size: 60 * 1024 * 1024 }),
    });
    const result = await completeRequest(validInput(), deps);
    expect(result.ok).toBe(false);
  });

  it('rejects a zero-byte artifact', async () => {
    const store = new InMemoryStore();
    await store.putRecord(SESSION, pendingRecord());
    const deps = fakeDeps({
      store,
      headDocument: async () => ({ size: 0 }),
    });
    const result = await completeRequest(validInput(), deps);
    expect(result.ok).toBe(false);
  });

  it('fails honestly when the record write fails', async () => {
    const store = {
      async putRecord() { throw new Error('store down'); },
      async getRecord() { return pendingRecord(); },
      async delete() {},
      async hardDelete() {},
    };
    const deps = fakeDeps({ store });
    const result = await completeRequest(validInput(), deps);
    expect(result.ok).toBe(false);
  });

  it('caps signerName at 200 characters', async () => {
    const store = new InMemoryStore();
    await store.putRecord(SESSION, pendingRecord());
    const deps = fakeDeps({ store });
    const result = await completeRequest(
      { ...validInput(), signerName: 'x'.repeat(500) },
      deps
    );
    expect(result.ok).toBe(true);
    const record = await store.getRecord(SESSION);
    expect(record?.signerName?.length).toBe(200);
  });

  it('rejects non-object input', async () => {
    const deps = fakeDeps();
    expect((await completeRequest(null, deps)).ok).toBe(false);
    expect((await completeRequest('x', deps)).ok).toBe(false);
  });
});
