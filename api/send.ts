/**
 * Vercel serverless function: POST /api/send
 *
 * Creates the tracked request: validates the send input, verifies the blob
 * exists (server-side size via Blob metadata), writes the record, and sends
 * the signing email. Fails closed — if anything fails, the request is
 * deleted and nothing half-completes.
 *
 * This is a thin adapter — all logic lives in src/lib/outbound/send.ts.
 */
import { createSend } from '../src/lib/outbound/send';
import { VercelBlobRecordStore, headDocumentSize, deleteDocument } from '../src/lib/outbound/store-vercel';

export const config = {
  runtime: 'nodejs',
};

export default async function handler(request: Request): Promise<Response> {
  let input: unknown;
  try {
    input = await request.json();
  } catch {
    return Response.json({ ok: false, reason: 'Send request must be JSON.' }, { status: 400 });
  }

  if (request.method !== 'POST') {
    return Response.json({ ok: false, reason: 'POST required.' }, { status: 405 });
  }

  const result = await createSend(input, {
    store: new VercelBlobRecordStore(),
    headDocument: headDocumentSize,
    deleteDocument,
    baseUrl: deriveBaseUrl(request),
  });

  return Response.json(result, { status: result.ok ? 200 : 400 });
}

function deriveBaseUrl(request: Request): string {
  // Explicit env override first; otherwise derive from the request origin.
  const fromEnv = (process.env.OUTBOUND_BASE_URL ?? '').trim();
  if (fromEnv) return fromEnv.replace(/\/+$/, '');
  try {
    const url = new URL(request.url);
    return url.origin;
  } catch {
    return '';
  }
}
