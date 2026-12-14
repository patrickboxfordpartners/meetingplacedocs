/**
 * Guided high-fidelity path for DOCX intake ("print view").
 *
 * The automatic converter produces image-only pages; this overlay renders
 * the same document and opens the browser's print dialog so the user can
 * "Save as PDF" with real, selectable text, then drop that PDF back into
 * the app. Still fully local — nothing is uploaded.
 */
import { useCallback, useEffect, useRef, useState } from 'react';

interface Props {
  fileName: string;
  bytes: Uint8Array;
  onClose: () => void;
}

export default function PrintOverlay({ fileName, bytes, onClose }: Props) {
  const [status, setStatus] = useState<'loading' | 'ready' | 'failed'>('loading');
  const [error, setError] = useState<string | null>(null);
  const hostRef = useRef<HTMLDivElement | null>(null);
  const styleRef = useRef<HTMLDivElement | null>(null);
  const frameRef = useRef<HTMLIFrameElement | null>(null);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const { renderAsync } = await import('docx-preview');
        const host = hostRef.current;
        const styleHost = styleRef.current;
        if (!host || !styleHost || cancelled) return;
        const buffer = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
        await renderAsync(buffer, host, styleHost, { inWrapper: true, breakPages: true });
        if (!cancelled) setStatus('ready');
      } catch (err) {
        if (cancelled) return;
        setError((err as Error)?.message ?? 'Could not render the document.');
        setStatus('failed');
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [bytes]);

  // Lock body scroll and support Escape; remove any print frame on close.
  useEffect(() => {
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => {
      document.body.style.overflow = prev;
      window.removeEventListener('keydown', onKey);
      frameRef.current?.remove();
      frameRef.current = null;
    };
  }, [onClose]);

  const openPrintDialog = useCallback(() => {
    const css = styleRef.current?.innerHTML ?? '';
    const html = hostRef.current?.innerHTML ?? '';
    if (!html) return;
    frameRef.current?.remove();
    const frame = document.createElement('iframe');
    frame.style.cssText = 'position:fixed;right:0;bottom:0;width:0;height:0;border:0;';
    frameRef.current = frame;
    document.body.appendChild(frame);
    const doc = frame.contentDocument;
    if (!doc) return;
    doc.open();
    doc.write(`<!doctype html><html><head><meta charset="utf-8"><title>${fileName}</title>${css}
<style>
@page { margin: 0; }
body { margin: 0; }
.docx-wrapper { background: #fff; padding: 0; }
section { box-shadow: none !important; margin: 0 auto !important; page-break-after: always; break-after: page; }
</style></head><body>${html}</body></html>`);
    doc.close();
    // Give images a moment to decode, then print the frame exactly once.
    let printed = false;
    const print = () => {
      if (printed) return;
      printed = true;
      frame.contentWindow?.focus();
      frame.contentWindow?.print();
    };
    frame.addEventListener('load', print);
    setTimeout(print, 800);
  }, [fileName]);

  return (
    <div className="sign-overlay">
      <div className="sign-modal" role="dialog" aria-modal="true" aria-label="DOCX print view">
        <header className="sign-modal-header">
          <div>
            <h2>Print view — {fileName}</h2>
            <p className="sign-modal-sub">High-fidelity path: real, selectable text via your browser</p>
          </div>
          <button className="icon-close" onClick={onClose} aria-label="Close print view" title="Close">
            ✕
          </button>
        </header>

        <div className="print-instructions" role="note">
          <strong>How this works:</strong> press <strong>Open print dialog</strong>, choose
          <strong> "Save as PDF"</strong> (or "Microsoft Print to PDF") as the destination, and save the
          file. Then drop that PDF back into the app — its text stays real and selectable. The
          automatic converter (dropping the .docx directly) is faster but produces image-only pages.
          Nothing leaves your browser either way.
        </div>

        <div className="sign-modal-body">
          <div className="sign-preview print-preview">
            {status === 'loading' && <p className="preview-note">Rendering the document…</p>}
            {status === 'failed' && <p className="preview-error">{error}</p>}
            {/* Rendered document pages (styles land in the hidden style host) */}
            <div ref={styleRef} hidden />
            <div ref={hostRef} className="print-pages" />
          </div>
        </div>

        <footer className="sign-modal-footer">
          <span className="footer-hint">
            The saved PDF can be dropped into the app like any other PDF.
          </span>
          <span className="spacer" />
          <button className="btn" onClick={onClose}>
            Cancel
          </button>
          <button className="btn primary" disabled={status !== 'ready'} onClick={openPrintDialog}>
            ⎙ Open print dialog
          </button>
        </footer>
      </div>
    </div>
  );
}
