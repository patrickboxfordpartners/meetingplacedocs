import { useEffect, useRef, useState } from 'react';
import type { PageItem, Rotation, SourceDoc } from './lib/types';
import { pageId, reorderPage, rotatePage, removePages, extractPages, splitPages } from './lib/model';
import { buildPdf, loadSource, clearSourceCache, forgetSource } from './lib/builder';
import { renderPageToImage, clearThumbnails, releaseDocument } from './lib/thumbnails';
import { LIMITS } from './lib/limits';
import { signPdf } from './lib/signing';
import SignOverlay, { type SignPlacement } from './components/SignOverlay';

const SUPPORTED_LABEL = 'PDF';
const MB = 1024 * 1024;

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
  rotation,
}: {
  cacheKey: string;
  bytes: Uint8Array;
  pageIndex: number;
  pageNumber: number;
  rotation: Rotation;
}) {
  const [img, setImg] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);

  // The previous image stays up while a rotated one renders, so rotating
  // does not flash the loading placeholder.
  useEffect(() => {
    let cancelled = false;
    setFailed(false);
    renderPageToImage(cacheKey, bytes, pageIndex, 220, rotation)
      .then((dataUrl) => {
        if (!cancelled) setImg(dataUrl);
      })
      .catch(() => {
        if (cancelled) return;
        setImg(null);
        setFailed(true);
      });
    return () => {
      cancelled = true;
    };
  }, [cacheKey, bytes, pageIndex, rotation]);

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
  const [signError, setSignError] = useState<string | null>(null);
  const [signatureResult, setSignatureResult] = useState<{
    level: string;
    reason?: string;
    location?: string;
    signedAt: Date;
  } | null>(null);
  const [signerName, setSignerName] = useState('');
  const [signaturePng, setSignaturePng] = useState<Uint8Array | null>(null);
  const [signatureDataUrl, setSignatureDataUrl] = useState<string | null>(null);
  const [signatureStrokes, setSignatureStrokes] = useState(0);
  const [placements, setPlacements] = useState<Record<number, SignPlacement>>({});
  const [preparedBytes, setPreparedBytes] = useState<Uint8Array | null>(null);
  const [preparedPageCount, setPreparedPageCount] = useState(0);
  const [buildingPreview, setBuildingPreview] = useState(false);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [previewNonce, setPreviewNonce] = useState(0);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const selectedList = extractPages(pages, selectedIds);

  // A file dropped outside the drop zone would make the browser navigate to
  // it, throwing away the whole working set.
  useEffect(() => {
    const block = (e: DragEvent) => {
      if (e.dataTransfer?.types.includes('Files')) e.preventDefault();
    };
    window.addEventListener('dragover', block);
    window.addEventListener('drop', block);
    return () => {
      window.removeEventListener('dragover', block);
      window.removeEventListener('drop', block);
    };
  }, []);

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
        newErrors.push(`"${name}" is ${(file.size / MB).toFixed(1)} MB — the per-file limit is ${LIMITS.maxFileBytes / MB} MB.`);
        continue;
      }
      // Reject as soon as the combined input would exceed the limit.
      if (projectedBytes + file.size > LIMITS.maxCombinedBytes) {
        newErrors.push(`"${name}" would exceed the combined input limit (${LIMITS.maxCombinedBytes / MB} MB).`);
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
    void releaseDocument(`prepared-${previewNonce}`);
    setSignError(null);
    setSignCertFile(null);
    setSignPassword('');
    setSignReason('');
    setSignLocation('');
    setSignerName('');
    setSignTsaUrl('');
    setSignaturePng(null);
    setSignatureDataUrl(null);
    setSignatureStrokes(0);
    setPlacements({});
    setPreparedBytes(null);
    setPreparedPageCount(0);
    setBuildingPreview(false);
    setPreviewError(null);
  }

  async function openSigning() {
    if (pages.length === 0) return;
    setErrors([]);
    resetSignPanel();
    setPreviewNonce((n) => n + 1);
    setSignOpen(true);
    setBuildingPreview(true);
    try {
      const built = await buildPdf(sources, pages);
      setPreparedBytes(built.bytes);
      setPreparedPageCount(built.pageCount);
    } catch (err) {
      setPreviewError(
        (err as Error)?.message ?? 'Could not build the prepared PDF — try closing and reopening the signing flow.'
      );
    } finally {
      setBuildingPreview(false);
    }
  }

  function closeSigning() {
    // Closing mid-signature would drop the prepared bytes while they are
    // still being signed.
    if (signingBusy) return;
    setSignOpen(false);
    setSignError(null);
    // Clear the prepared-document cache for this build (it is re-built on
    // the next open). The page list itself is untouched.
    void releaseDocument(`prepared-${previewNonce}`);
    setPreparedBytes(null);
    setPreparedPageCount(0);
    setBuildingPreview(false);
    setPreviewError(null);
  }

  async function handleSignAndDownload() {
    if (!signCertFile || Object.keys(placements).length === 0 || !preparedBytes || signingBusy) return;
    if (signatureStrokes === 0) {
      setSignError('Draw your signature before signing.');
      return;
    }
    setSigningBusy(true);
    setSignError(null);
    try {
      const p12Bytes = new Uint8Array(await signCertFile.arrayBuffer());
      const result = await signPdf(preparedBytes, {
        p12Bytes,
        password: signPassword,
        reason: signReason || undefined,
        location: signLocation || undefined,
        tsaUrl: signTsaUrl || undefined,
        signerName: signerName || undefined,
        signaturePng: signaturePng ?? undefined,
        placements: Object.values(placements).map((p) => ({ pageIndex: p.pageIndex, rect: p.rect })),
      });
      downloadBytes(result.bytes, 'pdf-utility-signed.pdf');
      setSignatureResult({
        level: result.level,
        reason: result.reason,
        location: result.location,
        signedAt: result.signedAt,
      });
      setErrors([]);
      // Clear the password and certificate from memory state immediately.
      resetSignPanel();
    } catch (err) {
      // Shown inside the signing dialog: the page-level banner sits behind it.
      setSignError((err as Error)?.message ?? 'Failed to sign the PDF.');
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
    const next = removePages(pages, new Set([id]));
    setPages(next);
    // A source with no pages left is released, so it stops counting toward
    // the combined-size limit and the source count.
    const live = new Set(next.map((p) => p.sourceId));
    const orphaned = sources.filter((s) => !live.has(s.id));
    if (orphaned.length > 0) {
      setSources((prev) => prev.filter((s) => live.has(s.id)));
      for (const s of orphaned) {
        forgetSource(s.id);
        void releaseDocument(s.id);
      }
    }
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

      {signatureResult && (
        <div className="banner ok" role="status">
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
                      rotation={page.rotation}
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

      {signOpen && (
        <SignOverlay
          preparedBytes={preparedBytes}
          pageCount={preparedPageCount}
          nonce={previewNonce}
          building={buildingPreview}
          buildError={previewError}
          signingBusy={signingBusy}
          signError={signError}
          strokes={signatureStrokes}
          signatureDataUrl={signatureDataUrl}
          signCertFile={signCertFile}
          signPassword={signPassword}
          signReason={signReason}
          signLocation={signLocation}
          signerName={signerName}
          signTsaUrl={signTsaUrl}
          placements={placements}
          onCertFile={setSignCertFile}
          onPassword={setSignPassword}
          onReason={setSignReason}
          onLocation={setSignLocation}
          onSignerName={setSignerName}
          onTsaUrl={setSignTsaUrl}
          onSignature={(png, dataUrl, strokeCount) => {
            setSignaturePng(png);
            setSignatureDataUrl(dataUrl);
            setSignatureStrokes(strokeCount);
          }}
          onPlacement={(pageIndex, p) =>
            setPlacements((prev) => {
              const next = { ...prev };
              if (p) next[pageIndex] = p;
              else delete next[pageIndex];
              return next;
            })
          }
          onSign={handleSignAndDownload}
          onCancel={closeSigning}
        />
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
        <button className="btn" disabled={pages.length === 0 || busy} onClick={openSigning}>
          Sign & download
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
        // Moving onto a child element also fires dragleave on the zone.
        if (e.currentTarget.contains(e.relatedTarget as Node | null)) return;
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
        DOCX, images, and other formats are not supported yet. Limits: {LIMITS.maxFileBytes / MB} MB per
        file, {LIMITS.maxCombinedBytes / MB} MB total.
      </p>
    </div>
  );
}
