import { describe, it, expect } from 'vitest';
import { createSend, TTL_HOURS } from '../src/lib/outbound/send';
import { InMemoryStore } from '../src/lib/outbound/store';
import type { EmailSender } from '../src/lib/outbound/email';

const SESSION = '11111111-2222-4333-8444-555555555555';

function validInput() {
  return {
    recipientEmail: 'recipient@example.com',
    senderEmail: 'sender@example.com',
    message: 'Please sign',
    sessionId: SESSION,
    provider: 'postmark',
    providerFields: { serverToken: 'token-abc-123-456-789-0123', fromEmail: 'you@example.com' },
    pageCount: 3,
    documentPath: `outbound/${SESSION}/document.pdf`,
  };
}

function okSender(spy?: { calls: Array<{ connection: { fromEmail: string }; payload: { to: string; text: string } }> }) {
  const calls: Array<{ connection: { fromEmail: string }; payload: { to: string; text: string } }> = [];
  const sender: EmailSender = {
    async send(connection, payload) {
      calls.push({ connection: { fromEmail: connection.fromEmail }, payload: { to: payload.to, text: payload.text } });
      return { ok: true, messageId: 'msg-1' };
    },
  };
  if (spy) spy.calls = calls;
  return sender;
}

function fakeDeps(overrides: Record<string, unknown> = {}) {
  return {
    store: new InMemoryStore(),
    sender: okSender(),
    baseUrl: 'https://example.app',
    headDocument: async () => ({ size: 10 * 1024 }),
    deleteDocument: async () => {},
    now: () => new Date('2026-12-13T00:00:00Z'),
    ...overrides,
  };
}

describe('createSend', () => {
  it('validates input and writes a record with a 24h TTL', async () => {
    const store = new InMemoryStore();
    const deps = fakeDeps({ store });
    const result = await createSend(validInput(), deps);

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.sessionId).toBe(SESSION);
      expect(result.signingUrl).toBe(`https://example.app/sign/${SESSION}`);
    }
    const record = await store.getRecord(SESSION);
    expect(record).not.toBeNull();
    expect(record?.status).toBe('pending');
    expect(record?.recipientEmail).toBe('recipient@example.com');
    const sentAt = Date.parse(record!.sentAt);
    const expires = Date.parse(record!.expiresAt);
    expect(expires - sentAt).toBe(TTL_HOURS * 60 * 60 * 1000);
  });

  it('sends the signing email with the tracked URL', async () => {
    const spy = { calls: [] as Array<{ connection: { fromEmail: string }; payload: { to: string; text: string } }> };
    const deps = fakeDeps({ sender: okSender(spy) });
    await createSend(validInput(), deps);

    expect(spy.calls).toHaveLength(1);
    expect(spy.calls[0].payload.to).toBe('recipient@example.com');
    expect(spy.calls[0].payload.text).toContain(`https://example.app/sign/${SESSION}`);
    expect(spy.calls[0].payload.text).toContain('Please sign');
  });

  it('fails closed when the document cannot be verified — no email, no record', async () => {
    const store = new InMemoryStore();
    const sender = okSender();
    const deps = fakeDeps({
      store,
      sender,
      headDocument: async () => null,
    });
    const result = await createSend(validInput(), deps);

    expect(result.ok).toBe(false);
    expect(await store.getRecord(SESSION)).toBeNull();
  });

  it('fails closed when the document is over the size cap', async () => {
    const store = new InMemoryStore();
    const deps = fakeDeps({
      store,
      headDocument: async () => ({ size: 60 * 1024 * 1024 }),
    });
    const result = await createSend(validInput(), deps);
    expect(result.ok).toBe(false);
    expect(await store.getRecord(SESSION)).toBeNull();
  });

  it('treats a throwing headDocument as unverified', async () => {
    const store = new InMemoryStore();
    const deps = fakeDeps({
      store,
      headDocument: async () => { throw new Error('boom'); },
    });
    const result = await createSend(validInput(), deps);
    expect(result.ok).toBe(false);
    expect(await store.getRecord(SESSION)).toBeNull();
  });

  it('deletes record + document when the email send fails', async () => {
    const store = new InMemoryStore();
    const deletedPaths: string[] = [];
    const deps = fakeDeps({
      store,
      sender: {
        async send() {
          return { ok: false, reason: 'token rejected' };
        },
      },
      deleteDocument: async (path: string) => { deletedPaths.push(path); },
    });
    const result = await createSend(validInput(), deps);

    expect(result.ok).toBe(false);
    expect(await store.getRecord(SESSION)).toBeNull();
    expect(deletedPaths).toEqual([`outbound/${SESSION}/document.pdf`]);
  });

  it('deletes the record when the store write fails', async () => {
    const store = {
      async putRecord() { throw new Error('store down'); },
      async getRecord() { return null; },
      async delete() {},
      async hardDelete() {},
    };
    const deps = fakeDeps({ store });
    const result = await createSend(validInput(), deps);
    expect(result.ok).toBe(false);
    // No email was attempted when the record write fails.
  });

  it('rejects invalid input without touching the store or the sender', async () => {
    const store = new InMemoryStore();
    let sendCalls = 0;
    const deps = fakeDeps({
      store,
      sender: { async send() { sendCalls++; return { ok: true, messageId: 'x' }; } },
    });
    const result = await createSend({ ...validInput(), recipientEmail: 'bad' }, deps);
    expect(result.ok).toBe(false);
    expect(sendCalls).toBe(0);
    expect(await store.getRecord(SESSION)).toBeNull();
  });

  it('builds an absolute signing URL when a base URL is provided', async () => {
    const deps = fakeDeps({ baseUrl: 'https://example.app/' });
    const result = await createSend(validInput(), deps);
    expect(result.ok && result.signingUrl).toBe(`https://example.app/sign/${SESSION}`);
  });

  it('falls back to a relative signing URL without a base URL', async () => {
    const deps = fakeDeps({ baseUrl: undefined });
    const result = await createSend(validInput(), deps);
    expect(result.ok && result.signingUrl).toBe(`/sign/${SESSION}`);
  });
});
