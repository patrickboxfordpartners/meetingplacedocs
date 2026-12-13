/**
 * Vercel serverless function: GET /api/sweep
 *
 * Scheduled (see vercel.json) hard-delete sweep. Invoked by Vercel Cron,
 * which sends `Authorization: Bearer <CRON_SECRET>`. The secret is required —
 * if it is not configured in the environment, the sweep refuses to run
 * (fail closed) rather than wiping or no-op'ing silently.
 *
 * For each expired record: delete the record, the document, and the
 * completed artifact. Fresh records are never touched.
 */
import { sweep } from '../src/lib/outbound/sweep';
import { VercelBlobRecordStore, listOutboundRecordPaths, listOutboundDocumentPaths } from '../src/lib/outbound/store-vercel';
import { del } from '@vercel/blob';

export const config = {
  runtime: 'nodejs',
};

export default async function handler(request: Request): Promise<Response> {
  if (request.method !== 'GET') {
    return Response.json({ reason: 'GET required.' }, { status: 405 });
  }

  const secret = process.env.CRON_SECRET?.trim();
  const authorization = request.headers.get('authorization') ?? '';
  if (!secret || authorization !== `Bearer ${secret}`) {
    return Response.json({ reason: 'Unauthorized.' }, { status: 403 });
  }

  const store = new VercelBlobRecordStore();
  const result = await sweep({
    store,
    listRecordPaths: listOutboundRecordPaths,
    listDocumentPaths: listOutboundDocumentPaths,
    deleteBlob: async (path) => {
      try {
        await del(path);
      } catch {
        // Best-effort.
      }
    },
  });

  return Response.json({ ok: true, ...result });
}
