import { describe, it, expect } from 'vitest';
import { sendOutbound } from '../src/lib/outbound/client';
import { LIMITS } from '../src/lib/limits';

function baseInput() {
  return {
    recipientEmail: 'recipient@example.com',
    senderEmail: 'sender@example.com',
    message: 'Please sign',
    providerFields: { serverToken: 'token-abc-123-456-789-0123', fromEmail: 'you@example.com' },
  };
}

function prepared(bytes = 1024, pageCount = 3) {
  return { bytes: new Uint8Array(bytes), pageCount };
}

describe('sendOutbound', () => {
  it('rejects invalid recipient email before preparing anything', async () => {
    let preparedCalled = false;
    const result = await sendOutbound(
      { ...baseInput(), recipientEmail: 'nope' },
      {
        prepare: async () => { preparedCalled = true; return prepared(); },
      }
    );
    expect(result.ok).toBe(false);
    expect(preparedCalled).toBe(false);
  });

  it('rejects invalid sender email before preparing anything', async () => {
    const result = await sendOutbound(
      { ...baseInput(), senderEmail: 'nope' },
      { prepare: async () => prepared() }
    );
    expect(result.ok).toBe(false);
  });

  it('rejects a missing/short server token', async () => {
    const short = await sendOutbound(
      { ...baseInput(), providerFields: { serverToken: 'short', fromEmail: 'you@example.com' } },
      { prepare: async () => prepared() }
    );
    expect(short.ok).toBe(false);
  });

  it('rejects a non-email From address', async () => {
    const result = await sendOutbound(
      { ...baseInput(), providerFields: { serverToken: 'token-abc-123-456-789-0123', fromEmail: 'nope' } },
      { prepare: async () => prepared() }
    );
    expect(result.ok).toBe(false);
  });

  it('rejects a message over the length cap', async () => {
    const result = await sendOutbound(
      { ...baseInput(), message: 'x'.repeat(2001) },
      { prepare: async () => prepared() }
    );
    expect(result.ok).toBe(false);
  });

  it('surfaces an honest error when preparation fails', async () => {
    const result = await sendOutbound(baseInput(), {
      prepare: async () => { throw new Error('index seems corrupt'); },
    });
    expect(result.ok).toBe(false);
    expect(result.reason).toContain('index seems corrupt');
  });

  it('rejects an empty prepared document', async () => {
    const result = await sendOutbound(baseInput(), {
      prepare: async () => prepared(0, 3),
    });
    expect(result.ok).toBe(false);
    expect(result.reason).toMatch(/empty/i);
  });

  it('rejects an oversized prepared document', async () => {
    const result = await sendOutbound(baseInput(), {
      prepare: async () => prepared(LIMITS.maxFileBytes + 1, 3),
    });
    expect(result.ok).toBe(false);
    expect(result.reason).toMatch(/limit/i);
  });

  it('rejects an over-page-cap document', async () => {
    const result = await sendOutbound(baseInput(), {
      prepare: async () => prepared(1024, LIMITS.maxTotalPages + 1),
    });
    expect(result.ok).toBe(false);
    expect(result.reason).toMatch(/pages/i);
  });

  it('surfaces an honest error when the upload fails — nothing is sent', async () => {
    const result = await sendOutbound(baseInput(), {
      prepare: async () => prepared(),
      uploadFile: async () => { throw new Error('blob unreachable'); },
      fetchSend: async () => {
        throw new Error('fetchSend must not be called after a failed upload');
      },
    });
    expect(result.ok).toBe(false);
    expect(result.reason).toMatch(/could not be uploaded/i);
  });

  it('uploads client-direct with the private path prefix, then sends the request', async () => {
    const uploads: Array<{ path: string; access: string; contentType: string; multipart: boolean }> = [];
    const sendInputs: unknown[] = [];
    const result = await sendOutbound(baseInput(), {
      prepare: async () => prepared(2048, 5),
      randomUUID: () => '11111111-2222-4333-8444-555555555555',
      uploadFile: async (path, _body, options) => {
        uploads.push({ path, access: String((options as { access: string }).access), contentType: String((options as { contentType: string }).contentType), multipart: Boolean((options as { multipart: boolean }).multipart) });
      },
      fetchSend: async (input) => {
        sendInputs.push(input);
        return { ok: true };
      },
    });

    expect(result.ok).toBe(true);
    expect(uploads).toHaveLength(1);
    expect(uploads[0].path).toBe('outbound/11111111-2222-4333-8444-555555555555/document.pdf');
    expect(uploads[0].access).toBe('private');
    expect(uploads[0].contentType).toBe('application/pdf');
    expect(uploads[0].multipart).toBe(false);

    expect(sendInputs).toHaveLength(1);
    const sent = sendInputs[0] as {
      sessionId: string; recipientEmail: string; senderEmail: string;
      providerFields: { serverToken: string; fromEmail: string };
      documentPath: string; pageCount: number;
    };
    expect(sent.sessionId).toBe('11111111-2222-4333-8444-555555555555');
    expect(sent.recipientEmail).toBe('recipient@example.com');
    expect(sent.senderEmail).toBe('sender@example.com');
    expect(sent.providerFields.serverToken).toBe('token-abc-123-456-789-0123');
    expect(sent.providerFields.fromEmail).toBe('you@example.com');
    expect(sent.documentPath).toBe('outbound/11111111-2222-4333-8444-555555555555/document.pdf');
    expect(sent.pageCount).toBe(5);
  });

  it('uses multipart upload for files over 5 MB', async () => {
    const multipartValues: boolean[] = [];
    const result = await sendOutbound(baseInput(), {
      prepare: async () => prepared(6 * 1024 * 1024, 3),
      randomUUID: () => '11111111-2222-4333-8444-555555555555',
      uploadFile: async (_path, _body, options) => {
        multipartValues.push(Boolean((options as { multipart: boolean }).multipart));
      },
      fetchSend: async () => ({ ok: true }),
    });
    expect(result.ok).toBe(true);
    expect(multipartValues).toEqual([true]);
  });

  it('surfaces a send-failure reason from the server', async () => {
    const result = await sendOutbound(baseInput(), {
      prepare: async () => prepared(),
      randomUUID: () => '11111111-2222-4333-8444-555555555555',
      uploadFile: async () => {},
      fetchSend: async () => ({ ok: false, reason: 'token rejected' }),
    });
    expect(result.ok).toBe(false);
    expect(result.reason).toBe('token rejected');
  });
});
