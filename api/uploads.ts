/**
 * Vercel serverless function: client-direct Blob upload token route.
 *
 * The browser calls this route to mint a short-lived client token, then PUTs
 * the document straight to Vercel Blob — never through a function body.
 *
 * Token constraints are enforced server-side: PDF content only, the same 50 MB
 * cap the app advertises, a 1-hour token window, and a 1-day document TTL so
 * outbound documents self-expire. The pathname must match the outbound
 * convention — this is the server-side boundary for what may be uploaded.
 * The same surface is used for the completed artifact (completed.pdf).
 */
import { handleUpload } from '@vercel/blob/client';
import { LIMITS } from '../src/lib/limits';

export const config = {
  runtime: 'nodejs',
};

const ALLOWED_PATHNAME = /^outbound\/[0-9a-f-]{36}\/(document|completed)\.pdf$/i;

export default async function handler(request: Request): Promise<Response> {
  const body = await request.json().catch(() => null);
  if (!body) return Response.json({ error: 'Invalid upload request.' }, { status: 400 });

  try {
    const json = await handleUpload({
      request,
      body,
      onBeforeGenerateToken: async (pathname, _clientPayload, _multipart) => {
        if (!ALLOWED_PATHNAME.test(pathname)) {
          throw new Error('Invalid upload path.');
        }
        return {
          allowedContentTypes: ['application/pdf'],
          maximumSizeInBytes: LIMITS.maxFileBytes,
          validUntil: Date.now() + 60 * 1000,
          ttlDays: 1,
        };
      },
    });
    return Response.json(json);
  } catch (error) {
    return Response.json(
      { error: (error as Error)?.message ?? 'Invalid upload.' },
      { status: 400 }
    );
  }
}
