/**
 * Vercel serverless function: presigned client-upload URL route.
 *
 * The browser calls this route to mint a short-lived presigned URL, then PUTs
 * the document straight to Vercel Blob — never through a function body.
 *
 * Constraints are enforced server-side: PDF content only, the same 50 MB cap
 * the app advertises, and a 1-hour presigned window. The pathname must match
 * the outbound convention — this is the server-side boundary for what may be
 * uploaded. The same surface is used for the completed artifact (completed.pdf).
 *
 * Signed tokens are issued via the storage control plane using Vercel OIDC
 * (VERCEL_OIDC_TOKEN) — no long-lived read-write token is ever configured.
 */
import { handleUploadPresigned } from '@vercel/blob/client';
import { issueSignedToken } from '@vercel/blob';
import { LIMITS } from '../src/lib/limits';

export const config = {
  runtime: 'nodejs',
};

const ALLOWED_PATHNAME = /^outbound\/[0-9a-f-]{36}\/(document|completed)\.pdf$/i;

export default async function handler(request: Request): Promise<Response> {
  const body = await request.json().catch(() => null);
  if (!body) return Response.json({ error: 'Invalid upload request.' }, { status: 400 });

  try {
    const json = await handleUploadPresigned({
      request,
      body,
      getSignedToken: async (pathname) => {
        if (!ALLOWED_PATHNAME.test(pathname)) {
          throw new Error('Invalid upload path.');
        }
        const token = await issueSignedToken({
          pathname,
          operations: ['put'],
          allowedContentTypes: ['application/pdf'],
          maximumSizeInBytes: LIMITS.maxFileBytes,
          validUntil: Date.now() + 60 * 1000,
        });
        return { token, urlOptions: {} };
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
