/**
 * Public signing view — the recipient-facing half of the outbound flow.
 *
 * A public, unauthenticated page: no application shell, no navigation, no
 * localStorage/session storage, no forms beyond the pad. The session id in
 * the URL is the capability token — the document is reachable only through
 * its own request, never by listing or by guessing.
 *
 * The recipient renders the prepared document (the same pdfjs rendering
 * path as the local modal, treated as a public document), draws a signature
 * on the pad, and confirms. The artifact is produced locally (visual-only —
 * frame + drawn signature + meta line, never a PAdES signature) and
 * uploaded client-direct; then POST /complete marks the request completed
 * and the source document is hard-deleted.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { uploadPresigned } from '@vercel/blob/client';
import { getSharedDocument, clearDocumentsByPrefix, renderPageToImage } from '../lib/thumbnails';
import { buildCompletedArtifact } from '../lib/outbound/artifact';
import { LIMITS } from '../lib/limits';

type Phase =
  | 'loading'
  | 'invalid'
  | 'ready'
  | 'building'
  | 'uploading'
  | 'completing'
  | 'done'
  | 'failed';

const CACHE_KEY = 'signing-view';

async function fetchDocument(sessionId: string): Promise<{ bytes: Uint8Array } | { error: string }> {
  const path = `/api/documents?sessionId=${encodeURIComponent(sessionId)}`;
  let response: Response;
  try {
    response = await fetch(path, { cache: 'no-store' });
  } catch {
    return { error: 'Could not load the document — check your connection and try again.' };
  }
  if (response.status === 404) {
    return { error: 'This signing request is no longer valid or has expired.' };
  }
  if (!response.ok) {
    const body = await response.json().catch(() => ({}));
    return { error: (body as { reason?: string })?.reason ?? 'Could not load the document.' };
  }
  const buffer = await response.arrayBuffer();
  return { bytes: new Uint8Array(buffer) };
}

export default function SigningView({ sessionId }: { sessionId: string }) {
  const [phase, setPhase] = useState<Phase>('loading');

  // This page is public and unauthenticated — set its title, nothing else.
  useEffect(() => {
    const prev = document.title;
    document.title = 'Please sign';
    return () => {
      document.title = prev;
    };
  }, []);
  const [error, setError] = useState<string | null>(null);
  const [pages, setPages] = useState<string[]>([]);
  const [pageCount, setPageCount] = useState(0);
  const [strokeCount, setStrokeCount] = useState(0);
  const [signatureBytes, setSignatureBytes] = useState<Uint8Array | null>(null);
  const [docBytes, setDocBytes] = useState<Uint8Array | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const artifactUploadedRef = useRef(false);
  const isDrawing = useRef(false);
  const lastPos = useRef<{ x: number; y: number } | null>(null);
  const strokeCountRef = useRef(0);

  // Load the document and render it.
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const fetched = await fetchDocument(sessionId);
      if (cancelled) return;
      if ('error' in fetched) {
        setPhase('invalid');
        setError(fetched.error);
        return;
      }
      setDocBytes(fetched.bytes);
      try {
        // First pass — figure out the page count without rendering all pages.
        const doc = await getSharedDocument(CACHE_KEY, fetched.bytes);
        const total = doc.numPages;
        if (total < 1) {
          throw new Error('The prepared document has no pages.');
        }
        setPageCount(total);
        setPhase('ready');
      } catch {
        setPhase('invalid');
        setError('The prepared document could not be read — it may be corrupted or unreadable.');
      }
    })();
    return () => {
      cancelled = true;
      void clearDocumentsByPrefix(CACHE_KEY);
    };
  }, [sessionId]);

  // Render each page once the doc is ready — the shared document is reused.
  useEffect(() => {
    if (phase !== 'ready' || !docBytes) return;
    let cancelled = false;
    void (async () => {
      try {
        const images: string[] = [];
        for (let i = 0; i < pageCount; i++) {
          if (cancelled) return;
          images.push(await renderPageToImage(CACHE_KEY, docBytes, i, 700));
        }
        if (cancelled) return;
        setPages(images);
      } catch {
        if (cancelled) return;
        // The shared document is broken — honest failure, not a silent crop.
        setPhase('invalid');
        setError('The prepared document could not be rendered — it may be corrupted or unreadable.');
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [phase, pageCount, docBytes]);

  // Reset pad size once mounted.
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    const dpr = window.devicePixelRatio || 1;
    canvas.width = Math.max(1, Math.round(rect.width * dpr));
    canvas.height = Math.max(1, Math.round(rect.height * dpr));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [phase]);

  const padDisabled = phase === 'done' || phase === 'building' || phase === 'uploading' || phase === 'completing';

  const pos = (e: React.PointerEvent) => {
    const canvas = canvasRef.current;
    if (!canvas) return { x: 0, y: 0 };
    const rect = canvas.getBoundingClientRect();
    return {
      x: ((e.clientX - rect.left) / rect.width) * canvas.width,
      y: ((e.clientY - rect.top) / rect.height) * canvas.height,
    };
  };

  function handlePointerDown(e: React.PointerEvent) {
    if (padDisabled) return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    canvas.setPointerCapture(e.pointerId);
    isDrawing.current = true;
    lastPos.current = pos(e);
  }

  function handlePointerMove(e: React.PointerEvent) {
    if (!isDrawing.current || !lastPos.current) return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const cur = pos(e);
    const dpr = canvas.width / (canvas.getBoundingClientRect().width || 1);
    ctx.strokeStyle = '#1c2833';
    ctx.lineWidth = 2.6 * dpr;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.beginPath();
    ctx.moveTo(lastPos.current.x, lastPos.current.y);
    ctx.lineTo(cur.x, cur.y);
    ctx.stroke();
    lastPos.current = cur;
  }

  function handlePointerUp(e: React.PointerEvent) {
    if (!isDrawing.current) return;
    isDrawing.current = false;
    lastPos.current = null;
    try {
      canvasRef.current?.releasePointerCapture(e.pointerId);
    } catch {
      // Not captured — fine.
    }
    strokeCountRef.current += 1;
    setStrokeCount(strokeCountRef.current);
    const canvas = canvasRef.current;
    if (!canvas) return;
    canvas.toBlob((blob) => {
      if (!blob) return;
      blob.arrayBuffer().then((buf) => setSignatureBytes(new Uint8Array(buf)));
    }, 'image/png');
  }

  const clearPad = useCallback(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    ctx?.clearRect(0, 0, canvas.width, canvas.height);
    isDrawing.current = false;
    lastPos.current = null;
    strokeCountRef.current = 0;
    setStrokeCount(0);
    setSignatureBytes(null);
  }, []);

  async function handleConfirm() {
    if (!docBytes || !signatureBytes || padDisabled) return;
    setError(null);
    try {
      const artifactPath = `outbound/${sessionId}/completed.pdf`;
      // Reuse the artifact on retry — re-uploading to the same path would fail
      // (overwrite is not allowed) and the artifact is unchanged.
      if (!artifactUploadedRef.current) {
        setPhase('building');
        // Build the artifact — visual-only frame + drawn signature + meta line.
        const { bytes } = await buildCompletedArtifact(docBytes, signatureBytes, {});
        if (!bytes || bytes.byteLength === 0) {
          throw new Error('The completed artifact could not be saved.');
        }
        setPhase('uploading');
        const blob = new Blob([bytes as BlobPart], { type: 'application/pdf' });
        await uploadPresigned(artifactPath, blob, {
          access: 'private',
          handleUploadUrl: '/api/uploads',
          contentType: 'application/pdf',
          multipart: bytes.byteLength > 5 * 1024 * 1024,
        });
        artifactUploadedRef.current = true;
      }
      setPhase('completing');
      const response = await fetch('/api/complete', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sessionId, artifactPath }),
      });
      const body = (await response.json().catch(() => ({}))) as { ok?: boolean; reason?: string };
      if (response.ok && body.ok === true) {
        setPhase('done');
      } else {
        setPhase('failed');
        setError(body.reason ?? 'The signature could not be recorded.');
      }
    } catch (err) {
      setPhase('failed');
      setError((err as Error)?.message ?? 'The signature could not be recorded.');
    }
  }

  const busy = phase === 'building' || phase === 'uploading' || phase === 'completing';
  const waiting = phase === 'loading' || (phase === 'ready' && pages.length === 0 && pageCount > 0);
  const canConfirm =
    phase !== 'loading' &&
    phase !== 'invalid' &&
    phase !== 'building' &&
    phase !== 'uploading' &&
    phase !== 'completing' &&
    phase !== 'done' &&
    strokeCount > 0 &&
    signatureBytes !== null &&
    pages.length === pageCount;

  if (phase === 'invalid') {
    return (
      <div className="sign-view sign-view-center">
        <div className="sign-view-card">
          <div className="sign-view-mark">✕</div>
          <h1 className="sign-view-title">Not a valid signing link</h1>
          <p className="sign-view-copy">{error}</p>
        </div>
      </div>
    );
  }

  return (
    <div className="sign-view">
      <header className="sign-view-header">
        <h1 className="sign-view-title">Please sign</h1>
        <p className="sign-view-sub">
          Draw your signature below. Once you confirm, the signature is recorded — nothing is
          sent to you, and nothing is kept beyond this request.
        </p>
      </header>

      {phase === 'loading' && (
        <div className="sign-view-loading">Loading the document…</div>
      )}

      {phase === 'ready' && pages.length > 0 && (
        <div className="sign-view-pages">
          {pages.map((img, i) => (
            <img key={i} src={img} alt={`Page ${i + 1} — document to sign`} className="sign-view-page" />
          ))}
        </div>
      )}
      {phase === 'ready' && pages.length === 0 && (
        <div className="sign-view-loading">Rendering the document…</div>
      )}

      <div className="sign-view-pad-wrap">
        <div className="sign-view-pad">
          <canvas
            ref={canvasRef}
            className={`sign-view-canvas${strokeCount > 0 ? ' has-signature' : ''}`}
            onPointerDown={handlePointerDown}
            onPointerMove={handlePointerMove}
            onPointerUp={handlePointerUp}
            onPointerCancel={handlePointerUp}
            aria-label="Draw your signature"
            role="img"
          />
          {strokeCount > 0 && (
            <button type="button" className="sign-view-clear" onClick={clearPad} disabled={padDisabled}>
              Clear
            </button>
          )}
        </div>
        {phase === 'done' && <p className="sign-view-done-note">✓ Signature recorded. Thank you.</p>}
        {phase === 'failed' && <p className="sign-view-error" role="alert">{error}</p>}
      </div>

      <div className="sign-view-footer">
        <button
          type="button"
          className="sign-view-confirm"
          disabled={!canConfirm}
          onClick={handleConfirm}
        >
          {phase === 'building' && 'Preparing the artifact…'}
          {phase === 'uploading' && 'Uploading the artifact…'}
          {phase === 'completing' && 'Recording the signature…'}
          {phase === 'done' && 'Signed'}
          {!busy && phase !== 'done' && 'Confirm signature'}
        </button>
      </div>
    </div>
  );
}
