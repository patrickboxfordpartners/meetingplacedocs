import { describe, it, expect } from 'vitest';
import { postmarkSender } from '../src/lib/outbound/email';

function okResponse(): Response {
  return new Response(JSON.stringify({ MessageID: 'msg-123' }), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  });
}

function errorResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

describe('postmarkSender', () => {
  const connection = { provider: 'postmark' as const, serverToken: 'token-abc-123456789012', fromEmail: 'you@example.com' };
  const payload = { from: 'you@example.com', to: 'recipient@example.com', subject: 'Signature request', text: 'Sign here' };

  it('sends to Postmark with the server token and reports the message id', async () => {
    const captured: { url?: string; init?: RequestInit } = {};
    const originalFetch = globalThis.fetch;
    globalThis.fetch = async (url, init) => {
      captured.url = String(url);
      captured.init = init as RequestInit;
      return okResponse();
    };
    try {
      const result = await postmarkSender.send(connection, payload);
      expect(result.ok).toBe(true);
      if (result.ok) expect(result.messageId).toBe('msg-123');
      expect(captured.url).toBe('https://api.postmarkapp.com/email');
      const headers = captured.init?.headers as Record<string, string>;
      expect(headers['X-Postmark-Server-Token']).toBe(connection.serverToken);
      const body = JSON.parse(String(captured.init?.body));
      expect(body.From).toBe('you@example.com');
      expect(body.To).toBe('recipient@example.com');
      expect(body.Subject).toBe('Signature request');
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it('maps a 401/403 to a friendly token-rejected reason', async () => {
    const originalFetch = globalThis.fetch;
    globalThis.fetch = async () => errorResponse(401, { Message: 'invalid token' });
    try {
      const result = await postmarkSender.send(connection, payload);
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.reason).toMatch(/rejected/i);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it('surfaces the provider error description on non-ok responses', async () => {
    const originalFetch = globalThis.fetch;
    globalThis.fetch = async () => errorResponse(500, { ErrorDescription: 'Invalid sender address' });
    try {
      const result = await postmarkSender.send(connection, payload);
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.reason).toBe('Invalid sender address');
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it('reports an honest reason when the network is unreachable', async () => {
    const originalFetch = globalThis.fetch;
    globalThis.fetch = async () => {
      throw new Error('connection refused');
    };
    try {
      const result = await postmarkSender.send(connection, payload);
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.reason).toMatch(/could not reach/i);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});
