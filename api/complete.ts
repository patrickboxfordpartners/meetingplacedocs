/**
 * Vercel serverless function: POST /api/complete
 *
 * The recipient finished signing — the completed artifact has already been
 * uploaded (via /api/uploads, same convention as the source document). This
 * route marks the request completed with signature metadata and hard-deletes
 * the original document.
 */
import { completeRequest } from '../src/lib/outbound/complete';
import { VercelBlobRecordStore, headDocumentSize, deleteDocument } from '../src/lib/outbound/store-vercel';

export const config = {
  runtime: 'nodejs',
};

export default async function handler(request: Request): Promise<Response> {
  if (request.method !== 'POST') {
    return Response.json({ ok: false, reason: 'POST required.' }, { status: 405 });
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return Response.json({ ok: false, reason: 'Completion request must be JSON.' }, { status: 400 });
  }

  const result = await completeRequest(body, {
    store: new VercelBlobRecordStore(),
    headDocument: headDocumentSize,
    deleteDocument,
  });

  return Response.json(result, { status: result.ok ? 200 : 400 });
}
