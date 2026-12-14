/**
 * Review-before-download overlay: renders the exact built PDF so the user
 * can check it before saving (the brief's "review the output in a preview"
 * journey step). The previewed bytes are what the download button saves —
 * the file does not change after this step.
 */
import { useEffect, useRef, useState } from 'react';
import { renderPageToImage } from '../lib/thumbnails';
import CoverWarning from './CoverWarning';

interface Props {
  bytes: Uint8Array | null;
  pageCount: number;
  building: boolean;
  buildError: string | null;
  nonce: number;
  coverWarning: boolean;
  onDownload: () => void;
  onCancel: () => void;
}

const TARGET_WIDTH = 620;

export default function ReviewOverlay({
  bytes,
  pageCount,
  building,
  buildError,
  nonce,
  coverWarning,
  onDownload,
  onCancel,
}: Props) {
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

  return (
    <div className="sign-overlay">
      <div className="sign-modal" role="dialog" aria-modal="true" aria-label="Review and download">
        <header className="sign-modal-header">
          <div>
            <h2>Review the final PDF</h2>
            <p className="sign-modal-sub">
              {pageCount > 0 ? `${pageCount} page${pageCount === 1 ? '' : 's'} · ` : ''}
              what you see is exactly what downloads
            </p>
          </div>
          <button className="icon-close" onClick={onCancel} aria-label="Close review" title="Close">
            ✕
          </button>
        </header>

        <div className="sign-modal-body review-body">
          {coverWarning && <CoverWarning />}
          <div className="sign-preview">
            {building && <p className="preview-note">Building the preview…</p>}
            {!building && buildError && <p className="preview-error">{buildError}</p>}
            {bytes && (
              <div className="page-stack">
                {Array.from({ length: pageCount }, (_, i) => (
                  <ReviewPage
                    key={`${nonce}-${i}`}
                    cacheKey={`review-${nonce}`}
                    bytes={bytes}
                    pageIndex={i}
                    pageNumber={i + 1}
                  />
                ))}
              </div>
            )}
          </div>
        </div>

        <footer className="sign-modal-footer">
          <span className="footer-hint">
            The preview is the exact file — nothing changes after this step.
          </span>
          <span className="spacer" />
          <button className="btn" onClick={onCancel}>
            Cancel
          </button>
          <button className="btn primary" disabled={!bytes || building} onClick={onDownload}>
            ⬇ Download final PDF
          </button>
        </footer>
      </div>
    </div>
  );
}

function ReviewPage({
  cacheKey,
  bytes,
  pageIndex,
  pageNumber,
}: {
  cacheKey: string;
  bytes: Uint8Array;
  pageIndex: number;
  pageNumber: number;
}) {
  const [img, setImg] = useState<string | null>(null);
  const [failedKey, setFailedKey] = useState<string | null>(null);
  const [visible, setVisible] = useState(() => typeof IntersectionObserver === 'undefined');
  const hostRef = useRef<HTMLDivElement>(null);

  // Render only near the viewport, like the page grid.
  useEffect(() => {
    const el = hostRef.current;
    if (!el || typeof IntersectionObserver === 'undefined') return;
    const observer = new IntersectionObserver(
      (entries) => setVisible(entries.some((e) => e.isIntersecting)),
      { rootMargin: '400px 0px' }
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  const renderKey = cacheKey + '|' + pageIndex;
  const failed = failedKey === renderKey;

  useEffect(() => {
    if (!visible) return;
    let cancelled = false;
    const controller = new AbortController();
    renderPageToImage(cacheKey, bytes, pageIndex, TARGET_WIDTH, undefined, controller.signal)
      .then((url) => {
        if (!cancelled) setImg(url);
      })
      .catch((err) => {
        if (cancelled || (err as Error)?.name === 'AbortError') return;
        setImg(null);
        setFailedKey(renderKey);
      });
    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [visible, cacheKey, bytes, pageIndex, renderKey]);

  return (
    <div className="page-figure">
      <div className="page-label">Page {pageNumber}</div>
      <div
        className={`page-view review-view${failed ? ' failed' : ''}`}
        ref={hostRef}
        style={img ? undefined : { minHeight: 240 }}
        role="img"
        aria-label={`Page ${pageNumber} preview`}
      >
        {img ? (
          <img className="page-canvas" src={img} alt="" />
        ) : (
          <div className="page-loading">
            <span>{failed ? 'Preview unavailable' : 'Loading…'}</span>
          </div>
        )}
      </div>
    </div>
  );
}
