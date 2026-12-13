import { useEffect, useRef, useState } from 'react';
import type { PageItem, Rotation, SourceDoc } from './lib/types';
import { pageId, reorderPage, rotatePage, removePages, extractPages, splitPages } from './lib/model';
import { buildPdf, loadSource, clearSourceCache } from './lib/builder';
import { renderPageToImage, clearThumbnails } from './lib/thumbnails';
import { LIMITS } from './lib/limits';
import { signPdf } from './lib/signing';

const SUPPORTED_LABEL = 'PDF';

function downloadBytes(bytes: Uint8Array, fileName: string) {
  const ab = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
  const blob = new Blob([ab], { type: 'application/pdf' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  a.remove();
  // Revoke after the click has been processed.
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

/** Renders a placeholder thumb while the canvas is being generated. */
function PageThumb({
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
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let cancelled = false;
    setImg(null);
    setFailed(false);
    renderPageToImage(cacheKey, bytes, pageIndex, 220)
      .then((dataUrl) => {
        if (!cancelled) setImg(dataUrl);
      })
      .catch(() => {
        if (!cancelled) setFailed(true);
      });
    return () => {
      cancelled = true;
    };
  }, [cacheKey, bytes, pageIndex]);

  return (
    <div className="thumb">
      {img ? (
        <img src={img} alt={`Thumbnail of page ${pageNumber}`} draggable={false} />
      ) : (
        <div className="thumb-fallback">
          <span className="glyph">📄</span>
          <span>
            {failed ? 'Thumbnail unavailable' : 'Loading…'}
          </span>
        </div>
      )}
    </div>
  );
}

export default function App() {
  const [sources, setSources] = useState<SourceDoc[]>([]);
  const [pages, setPages] = useState<PageItem[]>([]);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [errors, setErrors] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [dragOver, setDragOver] = useState(false);
  const [splitAfter, setSplitAfter] = useState(1);
  const [signOpen, setSignOpen] = useState(false);
  const [signCertFile, setSignCertFile] = useState<File | null>(null);
  const [signPassword, setSignPassword] = useState('');
  const [signReason, setSignReason] = useState('');
  const [signLocation, setSignLocation] = useState('');
  const [signTsaUrl, setSignTsaUrl] = useState('');
  const [signingBusy, setSigningBusy] = useState(false);
  const [signatureResult, setSignatureResult] = useState<{
    level: string;
    reason?: string;
    location?: string;
    signedAt: Date;
  } | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const selectedList = extractPages(pages, selectedIds);

  const currentSplitTargets = (() => {
    if (pages.length < 2) return null;
    const n = Math.max(1, Math.min(splitAfter, pages.length - 1));
    const { first, second } = splitPages(pages, n);
    return { first, second };
  })();

  async function addFiles(files: File[]) {
    if (files.length === 0) return;

    setBusy(true);
    setErrors([]);
    const newErrors: string[] = [];
    const newSources: SourceDoc[] = [];
    const newPages: PageItem[] = [];
    let projectedBytes = sources.reduce((sum, s) => sum + s.bytes.byteLength, 0);
    let projectedPages = pages.length;

    for (const file of files) {
      const name = file.name;
      const lower = name.toLowerCase();

      if (lower.endsWith('.docx') || lower.endsWith('.doc')) {
        newErrors.push(`"${name}" is a Word document. DOCX conversion is not implemented yet (Milestone 3) — convert it to PDF first.`);
        continue;
      }
      if (!lower.endsWith('.pdf')) {
        newErrors.push(`"${name}" is not a PDF. Only PDF files are accepted for now.`);
        continue;
      }
      if (file.size > LIMITS.maxFileBytes) {
        newErrors.push(`"${name}" is ${(file.size / 1024 / 1024).toFixed(1)} MB — the per-file limit is ${LIMITS.maxFileBytes / 1024 / 1024} MB.`);
        continue;
      }
      // Reject as soon as the combined input would exceed the limit.
      if (projectedBytes + file.size > LIMITS.maxCombinedBytes) {
        newErrors.push(`"${name}" would exceed the combined input limit (${LIMITS.maxCombinedBytes / 1024 / 1024} MB).`);
        continue;
      }

      try {
        const bytes = new Uint8Array(await file.arrayBuffer());
        const source = await loadSource(name, bytes);
        if (projectedPages + source.pageCount > LIMITS.maxTotalPages) {
          newErrors.push(`"${name}" would exceed the page-count limit (${LIMITS.maxTotalPages} pages total).`);
          continue;
        }
        newSources.push(source);
        newPages.push(
          ...source.pageRotations.map((rotation, i) => ({
            id: pageId(source.id, i),
            sourceId: source.id,
            sourceIndex: i,
            rotation,
            originalRotation: rotation,
          }))
        );
        projectedBytes += file.size;
        projectedPages += source.pageCount;
      } catch (err) {
        newErrors.push((err as Error).message ?? `Could not load "${name}".`);
      }
    }

    if (newSources.length > 0) {
      setSources((prev) => [...prev, ...newSources]);
      setPages((prev) => [...prev, ...newPages]);
      // A new build invalidates the signature banner (if any) — a signed artifact
      // is a snapshot, not a live document.
      setSignatureResult(null);
    }
    setErrors(newErrors);
    setBusy(false);
  }

  function clearAll() {
    setSources([]);
    setPages([]);
    setSelectedIds(new Set());
    clearSourceCache();
    void clearThumbnails();
    setErrors([]);
    setSignatureResult(null);
    setSignOpen(false);
  }

  // --- Signing state (in-memory only — never persisted, never uploaded) ---
  function resetSignPanel() {
    setSignOpen(false);
    setSignCertFile(null);
    setSignPassword('');
    setSignReason('');
    setSignLocation('');
    setSignTsaUrl('');
  }

  async function handleSignAndDownload() {
    if (pages.length === 0 || signingBusy) return;
    setErrors([]);
    if (!signCertFile) {
      setErrors(['Choose a signing certificate (.p12/.pfx) before signing.']);
      return;
    }
    setSigningBusy(true);
    try {
      const p12Bytes = new Uint8Array(await signCertFile.arrayBuffer());
      const built = await buildPdf(sources, pages);
      const result = await signPdf(built.bytes, {
        p12Bytes,
        password: signPassword,
        reason: signReason || undefined,
        location: signLocation || undefined,
        tsaUrl: signTsaUrl || undefined,
      });
      downloadBytes(result.bytes, 'pdf-utility-signed.pdf');
      setSignatureResult({
        level: result.level,
        reason: result.reason,
        location: result.location,
        signedAt: result.signedAt,
      });
      // Clear the password and certificate from memory state immediately.
      resetSignPanel();
    } catch (err) {
      setErrors([(err as Error)?.message ?? 'Failed to sign the PDF.']);
    } finally {
      setSigningBusy(false);
    }
  }

  function handleToggleSelect(id: string) {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  function handleRotate(id: string) {
    setPages((prev) => rotatePage(prev, id));
    // A rotate invalidates any previous signed artifact — clear the banner.
    setSignatureResult(null);
  }

  function handleReorder(id: string, direction: 'up' | 'down') {
    setPages((prev) => reorderPage(prev, id, direction));
    setSignatureResult(null);
  }

  function handleRemove(id: string) {
    setPages((prev) => removePages(prev, new Set([id])));
    setSignatureResult(null);
    setSelectedIds((prev) => {
      const next = new Set(prev);
      next.delete(id);
      return next;
    });
  }

  async function handleDownloadFinal() {
    if (pages.length === 0 || busy) return;
    setBusy(true);
    setErrors([]);
    try {
      const { bytes } = await buildPdf(sources, pages);
      downloadBytes(bytes, 'pdf-utility-final.pdf');
    } catch (err) {
      setErrors([(err as Error).message ?? 'Failed to build the final PDF.']);
    } finally {
      setBusy(false);
    }
  }

  async function handleExtract() {
    if (selectedList.length === 0 || busy) return;
    setBusy(true);
    setErrors([]);
    try {
      const { bytes } = await buildPdf(sources, selectedList);
      downloadBytes(bytes, `pdf-utility-extract-${selectedList.length}p.pdf`);
    } catch (err) {
      setErrors([(err as Error).message ?? 'Failed to extract the selected pages.']);
    } finally {
      setBusy(false);
    }
  }

  async function handleSplit() {
    if (!currentSplitTargets || busy) return;
    const { first, second } = currentSplitTargets;
    if (first.length === 0 || second.length === 0) {
      setErrors(['Split needs at least two pages.']);
      return;
    }
    setBusy(true);
    setErrors([]);
    try {
      const a = await buildPdf(sources, first);
      downloadBytes(a.bytes, 'pdf-utility-part-1.pdf');
      const b = await buildPdf(sources, second);
      downloadBytes(b.bytes, 'pdf-utility-part-2.pdf');
    } catch (err) {
      setErrors([(err as Error).message ?? 'Failed to split the PDF.']);
    } finally {
      setBusy(false);
    }
  }

  const sourceById = new Map(sources.map((s) => [s.id, s]));

  return (
    <div className="app">
      <header className="topbar">
        <span className="brand">
          <span className="mark">📄</span>
          PDF Utility
        </span>
        <span className="tag">Milestone 1 — merge &amp; organize</span>
        <span className="local-note">Local-first · files never leave your browser</span>
      </header>

      {sources.length > 0 && (
        <div className="banner warn" role="note">
          <span className="icon">⚠</span>
          <span>
            <strong>Existing digital signatures may be invalidated</strong> by merging, rotating, or
            removing pages. The utility never alters the source files — every action produces a new PDF.
          </span>
        </div>
      )}

      {errors.length > 0 && (
        <div className="banner error" role="alert">
          <span className="icon">✕</span>
          <span>
            {errors.map((e, i) => (
              <span key={i}>
                {i > 0 && ' '}
                {i > 0 && '·'}{' '}
                {e}
              </span>
            ))}
          </span>
        </div>
      )}

      <main className="main">
        <DropZone
          dragOver={dragOver}
          setDragOver={setDragOver}
          onFiles={addFiles}
          fileInputRef={fileInputRef}
        />

        <div className="statusline">
          <strong>{pages.length}</strong> page{pages.length === 1 ? '' : 's'}
          {sources.length > 0 && (
            <span className="pill">
              {sources.length} source{sources.length === 1 ? '' : 's'}
            </span>
          )}
          {selectedIds.size > 0 && <span className="pill">{selectedIds.size} selected</span>}
          <span className="pill">{SUPPORTED_LABEL} inputs only</span>
          <span className="pill">{LIMITS.maxTotalPages}-page limit</span>
        </div>

        {pages.length === 0 ? (
          <div className="empty-panel">
            <div className="glyph">🗂️</div>
            <h2>Nothing loaded yet</h2>
            <p>
              Add one or more PDF files above. The utility works entirely locally — files are read
              in your browser and are never uploaded. Nothing is saved to disk until you choose
              to download a new PDF.
            </p>
          </div>
        ) : (
          <div className="pages">
            {pages.map((page, index) => {
              const source = sourceById.get(page.sourceId);
              const srcName = source?.name ?? 'unknown source';
              return (
                <div key={page.id} className={`page-tile${selectedIds.has(page.id) ? ' selected' : ''}`}>
                  {source ? (
                    <PageThumb
                      cacheKey={source.id}
                      bytes={source.bytes}
                      pageIndex={page.sourceIndex}
                      pageNumber={index + 1}
                    />
                  ) : (
                    <div className="thumb thumb-fallback">
                      <span className="glyph">📄</span>
                    </div>
                  )}
                  <div className="body">
                    <div className="meta">
                      <span className="num">#{index + 1}</span>
                      <span className="src" title={srcName}>
                        {srcName} · p.{page.sourceIndex + 1}
                      </span>
                    </div>
                    <label className="select-checkbox">
                      <input
                        type="checkbox"
                        checked={selectedIds.has(page.id)}
                        onChange={() => handleToggleSelect(page.id)}
                        aria-label={`Select page ${index + 1}`}
                      />
                      Select
                    </label>
                    <div className="actions">
                      <button
                        className="btn sm icon"
                        title="Move up"
                        aria-label={`Move page ${index + 1} up`}
                        disabled={index === 0}
                        onClick={() => handleReorder(page.id, 'up')}
                      >
                        ▲
                      </button>
                      <button
                        className="btn sm icon"
                        title="Move down"
                        aria-label={`Move page ${index + 1} down`}
                        disabled={index === pages.length - 1}
                        onClick={() => handleReorder(page.id, 'down')}
                      >
                        ▼
                      </button>
                      <button
                        className="btn sm icon"
                        title="Rotate 90° clockwise"
                        aria-label={`Rotate page ${index + 1} 90 degrees clockwise`}
                        onClick={() => handleRotate(page.id)}
                      >
                        ⟳
                      </button>
                      <button
                        className="btn sm icon"
                        title="Remove page"
                        aria-label={`Remove page ${index + 1}`}
                        onClick={() => handleRemove(page.id)}
                      >
                        ✕
                      </button>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </main>

      {signatureResult && (
        <div className="banner ok" role="note">
          <span className="icon">✓</span>
          <span>
            <strong>Signed PDF downloaded</strong> — PAdES {signatureResult.level}
            {signatureResult.reason ? ` · reason: ${signatureResult.reason}` : ''}
            {signatureResult.location ? ` · location: ${signatureResult.location}` : ''} · signed at{' '}
            {signatureResult.signedAt.toLocaleString()}. The signed file is a snapshot: any further
            edit invalidates this signature — re-sign after further edits.
          </span>
        </div>
      )}

      {signOpen && (
        <section className="sign-panel" aria-label="Sign PDF">
          <h2>Sign this PDF</h2>
          <p className="sign-help">
            Signs the current prepared PDF with your local identity certificate. The certificate and
            password stay in this browser — never uploaded, never stored. The signed file is a new
            snapshot; the original page list is not changed.
          </p>
          <div className="sign-grid">
            <label>
              Certificate (.p12/.pfx)
              <input
                type="file"
                accept=".p12,.pfx"
                onChange={(e) => setSignCertFile(e.target.files?.[0] ?? null)}
              />
              <span className="field-hint">{signCertFile ? signCertFile.name : 'Not chosen'}</span>
            </label>
            <label>
              Password
              <input
                type="password"
                value={signPassword}
                onChange={(e) => setSignPassword(e.target.value)}
                placeholder="Certificate password"
                autoComplete="off"
              />
            </label>
            <label>
              Reason (optional)
              <input
                type="text"
                value={signReason}
                onChange={(e) => setSignReason(e.target.value)}
                placeholder="e.g. Approved"
              />
            </label>
            <label>
              Location (optional)
              <input
                type="text"
                value={signLocation}
                onChange={(e) => setSignLocation(e.target.value)}
                placeholder="e.g. San Francisco, US"
              />
            </label>
            <label className="wide">
              Timestamp authority URL (optional)
              <input
                type="url"
                value={signTsaUrl}
                onChange={(e) => setSignTsaUrl(e.target.value)}
                placeholder="https://tsa.example.com/rfc3161"
              />
              <span className="field-hint">
                Leave empty for a basic signature (PAdES B-B). If set, the signature digest is sent to
                this authority to obtain a trusted timestamp (PAdES B-T) — a network request leaves
                the browser.
              </span>
            </label>
          </div>
          <p className="sign-warn">
            ⚠ Editing after signing invalidates this signature. Any rotate, reorder, remove, or
            re-download produces a <strong>new unsigned</strong> artifact.
          </p>
          <div className="sign-actions">
            <button
              className="btn primary"
              disabled={signingBusy || !signCertFile}
              onClick={handleSignAndDownload}
            >
              {signingBusy ? 'Signing…' : 'Sign &amp; download'}
            </button>
            <button className="btn" onClick={resetSignPanel}>
              Cancel
            </button>
          </div>
        </section>
      )}

      <footer className="controls">
        <button className="btn" disabled={selectedList.length === 0 || busy} onClick={handleExtract}>
          Extract selected ({selectedList.length})
        </button>
        {pages.length > 1 && (
          <label className="split-select">
            Split after
            <select
              value={Math.max(1, Math.min(splitAfter, pages.length - 1))}
              onChange={(e) => setSplitAfter(Number(e.target.value))}
            >
              {Array.from({ length: pages.length - 1 }, (_, i) => i + 1).map((n) => (
                <option key={n} value={n}>
                  page {n}
                </option>
              ))}
            </select>
          </label>
        )}
        <button className="btn" disabled={pages.length < 2 || busy} onClick={handleSplit}>
          Split &amp; download
        </button>
        <span className="spacer" />
        <button className="btn danger sm" disabled={pages.length === 0 || busy} onClick={clearAll}>
          Clear all
        </button>
        <button
          className="btn"
          disabled={pages.length === 0 || busy}
          onClick={() => setSignOpen((v) => !v)}
        >
          {signOpen ? 'Close signing' : 'Sign &amp; download'}
        </button>
        <button className="btn primary" disabled={pages.length === 0 || busy} onClick={handleDownloadFinal}>
          {busy ? 'Building…' : 'Download final PDF'}
        </button>
      </footer>

      <footer className="footer-note">
        <strong>Not secure redaction.</strong> This utility prepares and signs PDFs locally in your
        browser — nothing is uploaded. DOCX conversion is not implemented yet (Milestone 3).
        Signing uses your local identity certificate; a timestamp authority URL is optional.
      </footer>
    </div>
  );
}

function DropZone({
  dragOver,
  setDragOver,
  onFiles,
  fileInputRef,
}: {
  dragOver: boolean;
  setDragOver: (v: boolean) => void;
  onFiles: (files: File[]) => void;
  fileInputRef: React.RefObject<HTMLInputElement | null>;
}) {
  const preventDefaults = (e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
  };

  return (
    <div
      className={`dropzone${dragOver ? ' over' : ''}`}
      role="button"
      tabIndex={0}
      aria-label="Add PDF files"
      onClick={() => fileInputRef.current?.click()}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') fileInputRef.current?.click();
      }}
      onDragOver={(e) => {
        preventDefaults(e);
        setDragOver(true);
      }}
      onDragLeave={(e) => {
        preventDefaults(e);
        setDragOver(false);
      }}
      onDrop={(e) => {
        preventDefaults(e);
        setDragOver(false);
        const files = Array.from(e.dataTransfer.files ?? []);
        onFiles(files);
      }}
    >
      <p className="drop-title">Add PDF files</p>
      <p className="drop-sub">Drop one or more PDFs here — or click to open a file picker</p>
      <span className="btn primary">Choose PDF files</span>
      <input
        ref={fileInputRef}
        type="file"
        accept="application/pdf,.pdf"
        multiple
        onChange={(e) => {
          const files = Array.from(e.target.files ?? []);
          onFiles(files);
          // Allow re-adding the same file after removing it.
          e.target.value = '';
        }}
      />
      <p className="drop-hint">
        DOCX, images, and other formats are not supported yet. Limits: 50 MB per file, 150 MB total.
      </p>
    </div>
  );
}
