/**
 * Vercel serverless function: GET /api/documents?sessionId=<uuid>
 *
 * The public document fetch for the signing view. The session id is the
 * capability token — the document is reachable ONLY through its own request,
 * never by listing or by guessing. Completed or expired requests are gone.
 *
 * Returns the raw PDF bytes — never the record, never the addresses, never
 * the connection.
 */
import { VercelBlobRecordStore, readDocumentBytes } from '../src/lib/outbound/store-vercel';
import { getLiveRecord } from '../src/lib/outbound/store';

export const config = {
  runtime: 'nodejs',
};

const SESSION_ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export default async function handler(request: Request): Promise<Response> {
  if (request.method !== 'GET') {
    return Response.json({ reason: 'GET required.' }, { status: 405 });
  }

  let sessionId = '';
  try {
    sessionId = new URL(request.url).searchParams.get('sessionId')?.trim() ?? '';
  } catch {
    return Response.json({ reason: 'Invalid request.' }, { status: 400 });
  }
  if (!SESSION_ID_RE.test(sessionId)) {
    return Response.json({ reason: 'Invalid session id.' }, { status: 400 });
  }

  const store = new VercelBlobRecordStore();
  const record = await getLiveRecord(store, sessionId).catch(() => null);
  if (!record || record.status !== 'pending') {
    // Expired or completed — the signing request is gone.
    return Response.json({ reason: 'This signing request is no longer valid.' }, { status: 404 });
  }

  const document = await readDocumentBytes(record.documentPath).catch(() => null);
  if (!document || document.size <= 0) {
    // The record exists but the document is unreadable — try again later.
    return Response.json(
      { reason: 'The document could not be read. Please try again shortly.' },
      { status: 404 }
    );
  }

  return new Response(new Blob([document.bytes as BlobPart]), {
    status: 200,
    headers: {
      'Content-Type': 'application/pdf',
      'Content-Disposition': 'inline',
      'Content-Length': String(document.size),
      'X-Content-Type-Options': 'nosniff',
      'Cache-Control': 'private, max-age=0, must-revalidate',
    },
  });
}
