/**
 * Signing overlay — the DocuSign-style signing flow.
 *
 * A prompt opens up with a left sidebar (certificate, details, signature pad)
 * and a right-hand document preview. The user drags the signature onto the
 * page where it should appear — in any page, whatever rotation — and the
 * signature box is drawn exactly there on the signed artifact.
 *
 * Signature handling is local-first: the .p12 file and password stay in
 * memory, and only the document digest (when a TSA is chosen) leaves the
 * browser. Nothing here is sent anywhere.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import type { RenderTask } from 'pdfjs-dist';
import { getSharedDocument, renderDensity } from '../lib/thumbnails';
import CoverWarning from './CoverWarning';
import {
  rectFromFractions,
  clampChipFractions,
  type PlacementRect,
} from '../lib/signature-placement';

export interface SignPlacement {
  pageIndex: number;
  fx: number;
  fy: number;
  fw: number;
  fh: number;
  /** Unrotated content-space rect (points) — what signPdf draws */
  rect: PlacementRect;
}

interface Props {
  preparedBytes: Uint8Array | null;
  pageCount: number;
  nonce: number;
  building: boolean;
  buildError: string | null;
  signingBusy: boolean;
  /** Why the last signing attempt failed, shown inside the dialog */
  signError: string | null;
  strokes: number;
  signatureDataUrl: string | null;
  signCertFile: File | null;
  signPassword: string;
  signReason: string;
  signLocation: string;
  signerName: string;
  signTsaUrl: string;
  placements: Record<number, SignPlacement>;
  onCertFile: (file: File | null) => void;
  onPassword: (value: string) => void;
  onReason: (value: string) => void;
  onLocation: (value: string) => void;
  onSignerName: (value: string) => void;
  onTsaUrl: (value: string) => void;
  onSignature: (png: Uint8Array | null, dataUrl: string | null, strokes: number) => void;
  /** Commit or clear a placement for one page (null clears it) */
  onPlacement: (pageIndex: number, placement: SignPlacement | null) => void;
  onSign: () => void;
  onCancel: () => void;
  /** True when the prepared build includes visual replacement (cover) text */
  coverWarning?: boolean;
}

type Drag = {
  kind: 'palette' | 'move';
  pageIndex?: number;
  chipFw: number;
  chipFh: number;
  /** Pointer's position within the chip, 0..1 — prevents a jump on start */
  relX: number;
  relY: number;
};

const CHIP_FW = 0.4;
const CHIP_FH = 0.13;
const TARGET_WIDTH = 470;

export default function SignOverlay(props: Props) {
  const {
    preparedBytes,
    pageCount,
    nonce,
    building,
    buildError,
    signingBusy,
    strokes,
    signatureDataUrl,
    placements,
    onCancel,
    onSign,
  } = props;

  const [drag, setDrag] = useState<Drag | null>(null);
  const [ghost, setGhost] = useState<SignPlacement | null>(null);
  const ghostRef = useRef<SignPlacement | null>(null);
  const pageCommitRef = useRef<
    Map<number, (fx: number, fy: number, fw: number, fh: number) => PlacementRect>
  >(new Map());


  // Lock body scroll while the overlay is open.
  useEffect(() => {
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onCancel();
    };
    window.addEventListener('keydown', onKey);
    return () => {
      document.body.style.overflow = prev;
      window.removeEventListener('keydown', onKey);
    };
  }, [onCancel]);

  // Drag lifecycle — window-level listeners so the drag keeps following the
  // pointer over the preview, with the mouse and with touch.
  useEffect(() => {
    if (!drag) return;
    const move = (e: PointerEvent) => {
      const el = document
        .elementFromPoint(e.clientX, e.clientY)
        ?.closest('[data-page-view]') as HTMLElement | null;
      if (!el) {
        ghostRef.current = null;
        setGhost(null);
        return;
      }
      const pageIndex = Number(el.dataset.pageView);
      const bounds = el.getBoundingClientRect();
      const fx = (e.clientX - bounds.left) / bounds.width - drag.chipFw * drag.relX;
      const fy = (e.clientY - bounds.top) / bounds.height - drag.chipFh * drag.relY;
      const c = clampChipFractions(fx, fy, drag.chipFw, drag.chipFh, 0.02);
      const g: SignPlacement = {
        pageIndex,
        fx: c.fx,
        fy: c.fy,
        fw: c.fw,
        fh: c.fh,
        rect: { x: 0, y: 0, width: 0, height: 0 }, // filled in at commit
      };
      // Keep the ref in step immediately so a fast drop commits the freshest
      // position, not whatever the last render flushed.
      ghostRef.current = g;
      setGhost(g);
    };
    const up = () => {
      const current = ghostRef.current;
      ghostRef.current = null;
      setDrag(null);
      setGhost(null);
      if (current) {
        const commit = pageCommitRef.current.get(current.pageIndex);
        if (commit) {
          const rect = commit(current.fx, current.fy, current.fw, current.fh);
          props.onPlacement(current.pageIndex, { ...current, rect });
          // Dragging a placed chip onto another page moves it there.
          if (drag.kind === 'move' && drag.pageIndex !== undefined && drag.pageIndex !== current.pageIndex) {
            props.onPlacement(drag.pageIndex, null);
          }
        }
      }
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', up);
    return () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', up);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [drag]);

  const startPaletteDrag = useCallback(() => {
    ghostRef.current = null;
    setGhost(null);
    setDrag({ kind: 'palette', chipFw: CHIP_FW, chipFh: CHIP_FH, relX: 0.5, relY: 0.5 });
  }, []);

  const startMoveDrag = useCallback(
    (pageIndex: number, relX: number, relY: number) => {
      const p = placements[pageIndex];
      if (!p) return;
      ghostRef.current = null;
      setGhost(null);
      setDrag({ kind: 'move', pageIndex, chipFw: p.fw, chipFh: p.fh, relX, relY });
    },
    [placements]
  );

  const onChipClear = useCallback(
    (pageIndex: number) => {
      if (placements[pageIndex]) props.onPlacement(pageIndex, null);
    },
    [placements, props]
  );

  const canSign =
    !building &&
    !buildError &&
    !signingBusy &&
    !!props.signCertFile &&
    strokes > 0 &&
    Object.keys(placements).length > 0 &&
    !!preparedBytes;

  let hint: string;
  if (building) hint = 'Preparing the document preview…';
  else if (buildError) hint = 'Preview failed — try closing and reopening the signing flow.';
  else if (!props.signCertFile) hint = 'Choose a signing certificate (.p12/.pfx) to continue.';
  else if (strokes === 0) hint = 'Draw your signature in the sidebar.';
  else if (Object.keys(placements).length === 0) hint = 'Drag the signature onto the page(s) where it should appear.';
  else hint = `${Object.keys(placements).length} page${Object.keys(placements).length === 1 ? '' : 's'} marked — drag the pill again to place on more pages, or drag the chip to move it. Ready to sign.`;

  return (
    <div className="sign-overlay">
      <div className="sign-modal" role="dialog" aria-modal="true" aria-label="Sign this PDF">
        <header className="sign-modal-header">
          <div>
            <h2>Sign this PDF</h2>
            <p className="sign-modal-sub">
              {building
                ? 'Preparing preview…'
                : `${pageCount} page${pageCount === 1 ? '' : 's'} — place the signature on the page where it should appear`}
            </p>
          </div>
          <button
            className="icon-close"
            onClick={onCancel}
            disabled={signingBusy}
            aria-label="Close signing"
            title="Close"
          >
            ✕
          </button>
        </header>

        <div className="sign-modal-body">
          <aside className="sign-sidebar">
            {props.coverWarning && <CoverWarning />}
            <label className="sign-field">
              Certificate (.p12/.pfx)
              <input
                type="file"
                accept=".p12,.pfx"
                onChange={(e) => props.onCertFile(e.target.files?.[0] ?? null)}
              />
              <span className="field-hint">{props.signCertFile ? props.signCertFile.name : 'Not chosen'}</span>
            </label>

            <label className="sign-field">
              Password
              <input
                type="password"
                value={props.signPassword}
                onChange={(e) => props.onPassword(e.target.value)}
                placeholder="Certificate password"
                autoComplete="off"
              />
            </label>

            <label className="sign-field">
              Signer name (optional)
              <input
                type="text"
                value={props.signerName}
                onChange={(e) => props.onSignerName(e.target.value)}
                placeholder="e.g. Patricia Boxford"
              />
            </label>

            <label className="sign-field">
              Reason (optional)
              <input
                type="text"
                value={props.signReason}
                onChange={(e) => props.onReason(e.target.value)}
                placeholder="e.g. Approved"
              />
            </label>

            <label className="sign-field">
              Location (optional)
              <input
                type="text"
                value={props.signLocation}
                onChange={(e) => props.onLocation(e.target.value)}
                placeholder="e.g. San Francisco, US"
              />
            </label>

            <label className="sign-field">
              Timestamp authority URL (optional)
              <input
                type="url"
                value={props.signTsaUrl}
                onChange={(e) => props.onTsaUrl(e.target.value)}
                placeholder="https://tsa.example.com/rfc3161"
              />
              <span className="field-hint">
                Leave empty for a basic signature (PAdES B-B). If set, the signature digest is sent to
                this authority to obtain a trusted timestamp (PAdES B-T) — a network request leaves
                the browser.
              </span>
            </label>

            <SignaturePad
              strokes={strokes}
              signatureDataUrl={signatureDataUrl}
              disabled={signingBusy}
              onCaptured={(png, dataUrl, count) => props.onSignature(png, dataUrl, count)}
              onPaletteDragStart={startPaletteDrag}
            />
          </aside>

          <div className="sign-preview">
            {building && <p className="preview-note">Preparing preview…</p>}
            {!building && buildError && <p className="preview-error">{buildError}</p>}
            {!building && !buildError && preparedBytes && (
              <div className="page-stack">
                {Array.from({ length: pageCount }, (_, i) => (
                  <PreparedPage
                    key={i}
                    bytes={preparedBytes}
                    pageIndex={i}
                    pageNumber={i + 1}
                    nonce={nonce}
                    targetWidth={TARGET_WIDTH}
                    signatureDataUrl={signatureDataUrl}
                    placement={placements[i] ?? null}
                    ghost={ghost && ghost.pageIndex === i ? ghost : null}
                    onRegisterCommit={(pageIndex, commit) => {
                      if (commit) pageCommitRef.current.set(pageIndex, commit);
                      else pageCommitRef.current.delete(pageIndex);
                    }}
                    onChipPointerDown={(pageIndex, relX, relY) => startMoveDrag(pageIndex, relX, relY)}
                    onChipClear={onChipClear}
                  />
                ))}
              </div>
            )}
          </div>
        </div>

        {props.signError && (
          <div className="sign-error" role="alert">
            <span className="icon">✕</span>
            <span>{props.signError}</span>
          </div>
        )}

        <footer className="sign-modal-footer">
          <span className="footer-hint">{hint}</span>
          <span className="spacer" />
          <button className="btn" onClick={onCancel} disabled={signingBusy}>
            Cancel
          </button>
          <button className="btn primary" disabled={!canSign} onClick={onSign}>
            {signingBusy ? 'Signing…' : 'Sign & download'}
          </button>
        </footer>
      </div>
    </div>
  );
}

/* ---------- signature pad (draw + drag source) ---------- */

function SignaturePad({
  strokes,
  signatureDataUrl,
  disabled,
  onCaptured,
  onPaletteDragStart,
}: {
  strokes: number;
  signatureDataUrl: string | null;
  disabled: boolean;
  onCaptured: (png: Uint8Array | null, dataUrl: string | null, strokes: number) => void;
  onPaletteDragStart: () => void;
}) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const isDrawing = useRef(false);
  const lastPos = useRef<{ x: number; y: number } | null>(null);
  const strokeCount = useRef(0);
  const strokeHasInk = useRef(false);
  const lastDataUrl = useRef<string | null>(null);

  // Size the canvas once we can measure it; content is cleared on resize so
  // we deliberately don't re-size on future window events.
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const dpr = window.devicePixelRatio || 1;
    const rect = canvas.getBoundingClientRect();
    canvas.width = Math.max(1, Math.round(rect.width * dpr));
    canvas.height = Math.max(1, Math.round(rect.height * dpr));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function pos(e: React.PointerEvent): { x: number; y: number } {
    const canvas = canvasRef.current!;
    const rect = canvas.getBoundingClientRect();
    return {
      x: ((e.clientX - rect.left) / rect.width) * canvas.width,
      y: ((e.clientY - rect.top) / rect.height) * canvas.height,
    };
  }

  function handlePointerDown(e: React.PointerEvent) {
    if (disabled) return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    canvas.setPointerCapture(e.pointerId);
    isDrawing.current = true;
    strokeHasInk.current = false;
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
    ctx.lineWidth = 2.4 * dpr;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.beginPath();
    ctx.moveTo(lastPos.current.x, lastPos.current.y);
    ctx.lineTo(cur.x, cur.y);
    ctx.stroke();
    strokeHasInk.current = true;
    lastPos.current = cur;
  }

  function handlePointerUp(e: React.PointerEvent) {
    if (!isDrawing.current) return;
    isDrawing.current = false;
    lastPos.current = null;
    try {
      canvasRef.current?.releasePointerCapture(e.pointerId);
    } catch {
      // not captured — fine
    }
    // A tap leaves no ink, so it must not count as a signature.
    if (!strokeHasInk.current) return;
    // Completed stroke — capture the signature.
    strokeCount.current += 1;
    const canvas = canvasRef.current;
    if (!canvas) return;
    const dataUrl = canvas.toDataURL('image/png');
    canvas.toBlob((blob) => {
      if (!blob) return;
      blob.arrayBuffer().then((buf) => {
        onCaptured(new Uint8Array(buf), dataUrl, strokeCount.current);
      });
    }, 'image/png');
    lastDataUrl.current = dataUrl;
  }

  function clearSignature() {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    ctx?.clearRect(0, 0, canvas.width, canvas.height);
    isDrawing.current = false;
    lastPos.current = null;
    strokeCount.current = 0;
    lastDataUrl.current = null;
    onCaptured(null, null, 0);
  }

  return (
    <div className="sig-pad">
      <button
        type="button"
        className={`sig-pill${strokes > 0 ? ' has-signature' : ''}`}
        onPointerDown={(e) => {
          e.preventDefault();
          onPaletteDragStart();
        }}
        title="Drag this signature onto the page"
        aria-label="Drag the signature onto the page"
      >
        <span className="sig-pill-icon">✎</span>
        {signatureDataUrl ? (
          <img className="sig-pill-preview" src={signatureDataUrl} alt="Your signature" />
        ) : (
          <span className="sig-pill-hint">Signature</span>
        )}
      </button>

      <canvas
        ref={canvasRef}
        className="sig-canvas"
        aria-label="Draw your signature here"
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerUp}
      />

      <div className="sig-pad-meta">
        <span className="field-hint">
          {strokes > 0 ? 'Signature captured — drag the pill onto the page(s) where it should appear.' : 'Draw your signature below.'}
        </span>
        <button className="btn sm ghost" disabled={strokes === 0} onClick={clearSignature}>
          Clear
        </button>
      </div>
    </div>
  );
}

/* ---------- one rendered prepared page ---------- */

function PreparedPage({
  bytes,
  pageIndex,
  pageNumber,
  nonce,
  targetWidth,
  signatureDataUrl,
  placement,
  ghost,
  onRegisterCommit,
  onChipPointerDown,
  onChipClear,
}: {
  bytes: Uint8Array;
  pageIndex: number;
  pageNumber: number;
  nonce: number;
  targetWidth: number;
  signatureDataUrl: string | null;
  placement: SignPlacement | null;
  ghost: SignPlacement | null;
  onRegisterCommit: (
    pageIndex: number,
    commit: ((fx: number, fy: number, fw: number, fh: number) => PlacementRect) | null
  ) => void;
  onChipPointerDown: (pageIndex: number, relX: number, relY: number) => void;
  onChipClear: (pageIndex: number) => void;
}) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [status, setStatus] = useState<'loading' | 'ready' | 'failed'>('loading');
  const [size, setSize] = useState({ w: 0, h: 0 });
  // The active ghost is centered under the pointer — we keep it even across
  // re-renders because the parent owns the drag state.
  const chipStyle = placement
    ? {
        left: `${placement.fx * 100}%`,
        top: `${placement.fy * 100}%`,
        width: `${placement.fw * 100}%`,
        height: `${placement.fh * 100}%`,
      }
    : null;
  const ghostStyle = ghost
    ? {
        left: `${ghost.fx * 100}%`,
        top: `${ghost.fy * 100}%`,
        width: `${ghost.fw * 100}%`,
        height: `${ghost.fh * 100}%`,
      }
    : null;

  useEffect(() => {
    let cancelled = false;
    let task: RenderTask | null = null;
    let commit: ((fx: number, fy: number, fw: number, fh: number) => PlacementRect) | null = null;
    (async () => {
      setStatus('loading');
      try {
        const doc = await getSharedDocument(`prepared-${nonce}`, bytes);
        const page = await doc.getPage(pageIndex + 1);
        const canvas = canvasRef.current;
        // PDF.js refuses a second render on a canvas that is still being
        // drawn, so a run that was cleaned up must never start one.
        if (cancelled || !canvas) return;
        const base = page.getViewport({ scale: 1 });
        const scale = targetWidth / base.width;
        const viewport = page.getViewport({ scale });
        const renderViewport = page.getViewport({ scale: scale * renderDensity() });
        canvas.width = Math.round(renderViewport.width);
        canvas.height = Math.round(renderViewport.height);
        task = page.render({ canvas, viewport: renderViewport });
        await task.promise;
        if (cancelled) return;
        setSize({ w: Math.round(viewport.width), h: Math.round(viewport.height) });
        setStatus('ready');
        commit = (fx, fy, fw, fh) =>
          rectFromFractions(
            {
              width: viewport.width,
              height: viewport.height,
              convertToPdfPoint: (x, y) =>
                viewport.convertToPdfPoint(x, y) as [number, number],
            },
            fx, fy, fw, fh
          );
        onRegisterCommit(pageIndex, commit);
      } catch {
        if (!cancelled) setStatus('failed');
      }
    })();
    return () => {
      cancelled = true;
      task?.cancel();
      if (commit) onRegisterCommit(pageIndex, null);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bytes, pageIndex, nonce, targetWidth]);

  return (
    <div className="page-figure">
      <div className="page-label">Page {pageNumber}</div>
      <div
        className={`page-view${status === 'failed' ? ' failed' : ''}`}
        data-page-view={pageIndex}
        style={{ width: size.w || TARGET_WIDTH, height: size.h || 200 }}
        role="img"
        aria-label={`Page ${pageNumber} preview`}
      >
        <canvas ref={canvasRef} className="page-canvas" />
        {status === 'loading' && <div className="page-loading">Loading…</div>}
        {status === 'failed' && (
          <div className="page-loading">
            <span className="glyph">📄</span>
            <span>Preview unavailable</span>
          </div>
        )}

        {ghostStyle && (
          <div className="chip ghost" style={ghostStyle}>
            {signatureDataUrl ? (
              <img className="chip-signature" src={signatureDataUrl} alt="Signature" />
            ) : (
              <span className="chip-label">✎ Signature</span>
            )}
          </div>
        )}

        {chipStyle && !ghostStyle && (
          <div
            className="chip"
            style={chipStyle}
            onPointerDown={(e) => {
              e.preventDefault();
              const chipRect = (e.currentTarget as HTMLElement).getBoundingClientRect();
              const relX = Math.min(Math.max((e.clientX - chipRect.left) / chipRect.width, 0), 1);
              const relY = Math.min(Math.max((e.clientY - chipRect.top) / chipRect.height, 0), 1);
              onChipPointerDown(pageIndex, relX, relY);
            }}
            role="button"
            aria-label="Move the signature — drag to reposition or clear"
          >
            {signatureDataUrl ? (
              <img className="chip-signature" src={signatureDataUrl} alt="Signature placement" />
            ) : (
              <span className="chip-label">✎ Signature</span>
            )}
            <button
              className="chip-clear"
              onPointerDown={(e) => e.stopPropagation()}
              onClick={(e) => {
                e.stopPropagation();
                onChipClear(pageIndex);
              }}
              aria-label="Clear signature placement"
              title="Clear placement"
            >
              ×
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
