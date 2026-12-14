import { useEffect, useRef, useState } from 'react';
import type { FormValues, PageItem, PlacedText, Rotation, SourceDoc } from './lib/types';
import { pageId, reorderPage, rotatePage, removePages, extractPages, splitPages, movePageRelative, includesCoverText } from './lib/model';
import { buildPdf, loadSource, signPdf } from './lib/processing';
import { renderPageToImage, clearThumbnails, releaseDocument } from './lib/thumbnails';
import { loadLimits, saveLimits, type LimitsConfig } from './lib/limits';
import { ProcessingBudget } from './lib/resources';
import SignOverlay, { type SignPlacement } from './components/SignOverlay';
import TextOverlay from './components/TextOverlay';
import PrintOverlay from './components/PrintOverlay';
import LimitsDialog from './components/LimitsDialog';
import ReviewOverlay from './components/ReviewOverlay';
import ConfirmExportDialog from './components/ConfirmExportDialog';
import SignaturesDialog from './components/SignaturesDialog';
import SendDialog from './components/SendDialog';
import { convertDocxToPdf, convertedName, isDocName, isDocxName } from './lib/docx';

const MB = 1024 * 1024;

function formatSize(bytes: number): string {
  return bytes >= MB ? `${(bytes / MB).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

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
  const [failedKey, setFailedKey] = useState<string | null>(null);
  const [visible, setVisible] = useState(() => typeof IntersectionObserver === 'undefined');
  const hostRef = useRef<HTMLDivElement>(null);

  // Only pages near the viewport render: drawing every page of a large,
  // image-heavy package at once locks the main thread for minutes.
  useEffect(() => {
    const el = hostRef.current;
    if (!el || typeof IntersectionObserver === 'undefined') return;
    const observer = new IntersectionObserver(
      (entries) => setVisible(entries.some((e) => e.isIntersecting)),
      { rootMargin: '300px 0px' }
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  // Failure is derived per render input, so a rotation or source change
  // resets it without a synchronous setState inside the effect.
  const renderKey = cacheKey + '|' + pageIndex + '|' + rotation;
  const failed = failedKey === renderKey;

  // The previous image stays up while a rotated one renders, so rotating
  // does not flash the loading placeholder.
  useEffect(() => {
    if (!visible) return;
    let cancelled = false;
    const controller = new AbortController();
    renderPageToImage(cacheKey, bytes, pageIndex, 260, rotation, controller.signal)
      .then((dataUrl) => {
        if (!cancelled) setImg(dataUrl);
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
  }, [visible, cacheKey, bytes, pageIndex, rotation, renderKey]);

  return (
    <div className="thumb" ref={hostRef}>
      {img ? (
        <img src={img} alt={`Thumbnail of page ${pageNumber}`} draggable={false} />
      ) : (
        <div className="thumb-fallback">
          <span className="glyph">📄</span>
          <span>{failed ? 'Thumbnail unavailable' : 'Loading…'}</span>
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
  const [fileDrag, setFileDrag] = useState(false);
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
    bytes: Uint8Array;
    fileName: string;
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
  const [dragPageId, setDragPageId] = useState<string | null>(null);
  const [texts, setTexts] = useState<PlacedText[]>([]);
  const [textOpen, setTextOpen] = useState(false);
  const [textBytes, setTextBytes] = useState<Uint8Array | null>(null);
  const [textCount, setTextCount] = useState(0);
  const [textBuilding, setTextBuilding] = useState(false);
  const [textError, setTextError] = useState<string | null>(null);
  const [textNonce, setTextNonce] = useState(0);
  const [formValues, setFormValues] = useState<FormValues>({});
  const [notes, setNotes] = useState<string[]>([]);
  const [converting, setConverting] = useState<string | null>(null);
  const [printDoc, setPrintDoc] = useState<{ name: string; bytes: Uint8Array } | null>(null);
  const [limits, setLimits] = useState<LimitsConfig>(() => loadLimits());
  const [limitsOpen, setLimitsOpen] = useState(false);
  const [reviewOpen, setReviewOpen] = useState(false);
  const [verifySource, setVerifySource] = useState<SourceDoc | null>(null);
  const [sendOpen, setSendOpen] = useState(false);
  const [reviewBytes, setReviewBytes] = useState<Uint8Array | null>(null);
  const [reviewCount, setReviewCount] = useState(0);
  const [reviewBuilding, setReviewBuilding] = useState(false);
  const [reviewError, setReviewError] = useState<string | null>(null);
  const [reviewNonce, setReviewNonce] = useState(0);
  const [reviewWarnings, setReviewWarnings] = useState<string[]>([]);
  const [pendingExport, setPendingExport] = useState<{ label: string; run: () => void } | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const printInputRef = useRef<HTMLInputElement>(null);
  const dragPageRef = useRef<string | null>(null);
  const dragDepth = useRef(0);
  const intakeBusyRef = useRef(false);

  const selectedList = extractPages(pages, selectedIds);
  const edits = { texts, formValues };

  function setFormValue(key: string, value: string | boolean | string[]) {
    setFormValues((prev) => ({ ...prev, [key]: value }));
    // Changed output invalidates the signature banner.
    setSignatureResult(null);
  }

  async function openText() {
    if (pages.length === 0 || busy) return;
    setErrors([]);
    setTextNonce((n) => n + 1);
    setTextOpen(true);
    setTextBuilding(true);
    setTextBytes(null);
    setTextError(null);
    try {
      const built = await buildPdf(sources, pages, edits, limits);
      setTextBytes(built.bytes);
      setTextCount(built.pageCount);
      if (built.warnings.length > 0) setNotes(built.warnings);
    } catch (err) {
      setTextError((err as Error)?.message ?? 'Could not build the preview — try closing and reopening.');
    } finally {
      setTextBuilding(false);
    }
  }

  const currentSplitTargets = (() => {
    if (pages.length < 2) return null;
    const n = Math.max(1, Math.min(splitAfter, pages.length - 1));
    const { first, second } = splitPages(pages, n);
    return { first, second };
  })();

  async function addFiles(files: File[]) {
    if (files.length === 0 || busy || intakeBusyRef.current) return;

    intakeBusyRef.current = true;
    setBusy(true);
    setErrors([]);
    const newErrors: string[] = [];
    const newSources: SourceDoc[] = [];
    const newPages: PageItem[] = [];
    const conversionNotes: string[] = [];
    let projectedBytes = sources.reduce((sum, s) => sum + s.bytes.byteLength, 0);
    let projectedPages = pages.length;

    for (const file of files) {
      const name = file.name;
      const lower = name.toLowerCase();

      if (isDocName(lower)) {
        newErrors.push(`"${name}" is an old-format .doc file — save it as .docx or PDF first.`);
        continue;
      }
      const isDocx = isDocxName(lower);
      if (!lower.endsWith('.pdf') && !isDocx) {
        newErrors.push(`"${name}" is not a PDF or DOCX. Only those formats are accepted for now.`);
        continue;
      }
      if (file.size > limits.maxFileBytes) {
        newErrors.push(`"${name}" is ${(file.size / MB).toFixed(1)} MB — the per-file limit is ${limits.maxFileBytes / MB} MB.`);
        continue;
      }
      // Reject as soon as the combined input would exceed the limit.
      if (projectedBytes + file.size > limits.maxCombinedBytes) {
        newErrors.push(`"${name}" would exceed the combined input limit (${limits.maxCombinedBytes / MB} MB).`);
        continue;
      }

      try {
        const budget = new ProcessingBudget(`Loading "${name}"`, limits);
        const bytes = new Uint8Array(await file.arrayBuffer());
        budget.check();
        let source: SourceDoc;
        if (isDocx) {
          setConverting(`Converting "${name}"…`);
          try {
            const converted = await convertDocxToPdf(name, bytes, (stage) =>
              setConverting(`"${name}" — ${stage}`),
              budget,
            );
            source = await loadSource(convertedName(name), converted.bytes, limits, budget);
          } finally {
            setConverting(null);
          }
        } else {
          source = await loadSource(name, bytes, limits, budget);
        }
        if (projectedBytes + source.bytes.byteLength > limits.maxCombinedBytes) {
          newErrors.push(`"${name}" would exceed the combined input limit (${limits.maxCombinedBytes / MB} MB) after conversion.`);
          continue;
        }
        if (projectedPages + source.pageCount > limits.maxTotalPages) {
          newErrors.push(`"${name}" would exceed the page-count limit (${limits.maxTotalPages} pages total).`);
          continue;
        }
        newSources.push(source);
        if (isDocx) conversionNotes.push(
          `"${name}" was converted to PDF in your browser. Pages are images — text is not selectable and form fields do not carry over. For real text, use the DOCX print view.`
        );
        newPages.push(
          ...source.pageRotations.map((rotation, i) => ({
            id: pageId(source.id, i),
            sourceId: source.id,
            sourceIndex: i,
            rotation,
            originalRotation: rotation,
          }))
        );
        projectedBytes += source.bytes.byteLength;
        projectedPages += source.pageCount;
      } catch (err) {
        newErrors.push((err as Error).message ?? `Could not load "${name}".`);
      }
    }

    if (conversionNotes.length > 0) {
      setNotes((prev) => [...prev, ...conversionNotes]);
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
    intakeBusyRef.current = false;
  }

  // Files dropped anywhere on the window add to the working set; without the
  // preventDefault the browser would navigate to the file and lose everything.
  const addFilesRef = useRef(addFiles);
  useEffect(() => {
    addFilesRef.current = addFiles;
  });
  useEffect(() => {
    const hasFiles = (e: DragEvent) => !!e.dataTransfer?.types.includes('Files');
    const enter = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      dragDepth.current += 1;
      setFileDrag(true);
    };
    const over = (e: DragEvent) => {
      if (hasFiles(e)) e.preventDefault();
    };
    const leave = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      dragDepth.current = Math.max(0, dragDepth.current - 1);
      if (dragDepth.current === 0) setFileDrag(false);
    };
    const drop = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      dragDepth.current = 0;
      setFileDrag(false);
      const files = Array.from(e.dataTransfer?.files ?? []);
      if (files.length > 0) void addFilesRef.current(files);
    };
    window.addEventListener('dragenter', enter);
    window.addEventListener('dragover', over);
    window.addEventListener('dragleave', leave);
    window.addEventListener('drop', drop);
    return () => {
      window.removeEventListener('dragenter', enter);
      window.removeEventListener('dragover', over);
      window.removeEventListener('dragleave', leave);
      window.removeEventListener('drop', drop);
    };
  }, []);

  /** Release a source once no page refers to it: size limit, count, caches. */
  function releaseOrphanedSources(next: PageItem[]) {
    const live = new Set(next.map((p) => p.sourceId));
    setSources((prev) => {
      const orphaned = prev.filter((s) => !live.has(s.id));
      for (const s of orphaned) {
        void releaseDocument(s.id);
      }
      return prev.filter((s) => live.has(s.id));
    });
  }

  function clearAll() {
    setSources([]);
    setPages([]);
    setSelectedIds(new Set());
    void clearThumbnails();
    setErrors([]);
    setSignatureResult(null);
    setSignOpen(false);
    setTexts([]);
    setFormValues({});
    setNotes([]);
    setPrintDoc(null);
    setConverting(null);
    setReviewOpen(false);
    setPendingExport(null);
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
      const built = await buildPdf(sources, pages, edits, limits);
      setPreparedBytes(built.bytes);
      setPreparedPageCount(built.pageCount);
      if (built.warnings.length > 0) setNotes(built.warnings);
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
      }, limits);
      downloadBytes(result.bytes, 'counterpart-signed.pdf');
      setSignatureResult({
        level: result.level,
        reason: result.reason,
        location: result.location,
        signedAt: result.signedAt,
        bytes: result.bytes,
        fileName: 'counterpart-signed.pdf',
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
    releaseOrphanedSources(next);
    setSignatureResult(null);
    const live = new Set(next.map((p) => p.id));
    setTexts((prev) => prev.filter((t) => live.has(t.pageId)));
    setSelectedIds((prev) => {
      const nextSel = new Set(prev);
      nextSel.delete(id);
      return nextSel;
    });
  }

  function handleRemoveSource(sourceId: string) {
    const doomed = new Set(pages.filter((p) => p.sourceId === sourceId).map((p) => p.id));
    const next = removePages(pages, doomed);
    setPages(next);
    releaseOrphanedSources(next);
    setSignatureResult(null);
    const live = new Set(next.map((p) => p.id));
    setTexts((prev) => prev.filter((t) => live.has(t.pageId)));
    setFormValues((prev) =>
      Object.fromEntries(Object.entries(prev).filter(([k]) => !k.startsWith(`${sourceId}|`)))
    );
    setSelectedIds((prev) => {
      const nextSel = new Set(prev);
      for (const id of doomed) nextSel.delete(id);
      return nextSel;
    });
  }

  // --- Page drag-to-reorder ---
  function handleTileDragStart(e: React.DragEvent, id: string) {
    e.dataTransfer.setData('text/plain', id);
    e.dataTransfer.effectAllowed = 'move';
    dragPageRef.current = id;
    setDragPageId(id);
    // Any completed reorder invalidates a previous signed artifact.
    setSignatureResult(null);
  }

  function handleTileDragOver(e: React.DragEvent, targetId: string) {
    if (!dragPageRef.current) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
    const rect = e.currentTarget.getBoundingClientRect();
    const place = e.clientX - rect.left < rect.width / 2 ? 'before' : 'after';
    const id = dragPageRef.current;
    setPages((prev) => movePageRelative(prev, id, targetId, place));
  }

  function handleTileDragEnd() {
    dragPageRef.current = null;
    setDragPageId(null);
  }

  // --- Review before download (the brief's preview step) ---
  async function openReview() {
    if (pages.length === 0 || busy) return;
    setErrors([]);
    setReviewNonce((n) => n + 1);
    setReviewOpen(true);
    setReviewBuilding(true);
    setReviewBytes(null);
    setReviewError(null);
    try {
      const built = await buildPdf(sources, pages, edits, limits);
      setReviewBytes(built.bytes);
      setReviewCount(built.pageCount);
      setReviewWarnings(built.warnings);
    } catch (err) {
      setReviewError((err as Error)?.message ?? 'Could not build the review — try closing and reopening.');
    } finally {
      setReviewBuilding(false);
    }
  }

  function closeReview() {
    setReviewOpen(false);
    void releaseDocument(`review-${reviewNonce}`);
    setReviewBytes(null);
    setReviewCount(0);
    setReviewBuilding(false);
    setReviewError(null);
  }

  function handleReviewDownload() {
    if (!reviewBytes) return;
    downloadBytes(reviewBytes, 'counterpart-final.pdf');
    if (reviewWarnings.length > 0) setNotes(reviewWarnings);
    closeReview();
  }

  /** Route an export through the not-redaction confirmation when its pages include cover text. */
  function guardExport(pagesToExport: PageItem[], label: string, run: () => void) {
    const ids = new Set(pagesToExport.map((p) => p.id));
    if (includesCoverText(texts, ids)) setPendingExport({ label, run });
    else run();
  }

  function handleExtract() {
    if (selectedList.length === 0 || busy) return;
    guardExport(selectedList, `extract ${selectedList.length} page${selectedList.length === 1 ? '' : 's'}`, runExtract);
  }

  async function runExtract() {
    setBusy(true);
    setErrors([]);
    try {
      const built = await buildPdf(sources, selectedList, edits, limits);
      downloadBytes(built.bytes, `counterpart-extract-${selectedList.length}p.pdf`);
      setNotes(built.warnings);
    } catch (err) {
      setErrors([(err as Error).message ?? 'Failed to extract the selected pages.']);
    } finally {
      setBusy(false);
    }
  }

  function handleExtractOne(page: PageItem, displayNumber: number) {
    if (busy) return;
    guardExport([page], `extract page ${displayNumber}`, () => void runExtractOne(page, displayNumber));
  }

  async function runExtractOne(page: PageItem, displayNumber: number) {
    setBusy(true);
    setErrors([]);
    try {
      const built = await buildPdf(sources, [page], edits, limits);
      downloadBytes(built.bytes, `counterpart-page-${displayNumber}.pdf`);
      setNotes(built.warnings);
    } catch (err) {
      setErrors([(err as Error).message ?? 'Failed to extract the page.']);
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
    guardExport(pages, 'split the package', () => void runSplit(first, second));
  }

  async function runSplit(first: PageItem[], second: PageItem[]) {
    setBusy(true);
    setErrors([]);
    try {
      const a = await buildPdf(sources, first, edits, limits);
      const b = await buildPdf(sources, second, edits, limits);
      downloadBytes(a.bytes, 'counterpart-part-1.pdf');
      downloadBytes(b.bytes, 'counterpart-part-2.pdf');
      setNotes([...a.warnings, ...b.warnings]);
    } catch (err) {
      setErrors([(err as Error).message ?? 'Failed to split the PDF.']);
    } finally {
      setBusy(false);
    }
  }

  function handleSaveLimits(next: LimitsConfig) {
    setLimits(next);
    saveLimits(next);
    setLimitsOpen(false);
  }

  const sourceById = new Map(sources.map((s) => [s.id, s]));
  const totalFields = sources.reduce((n, s) => n + (s.formFields?.length ?? 0), 0);
  const signedSources = sources.filter((s) => (s.signedSignatureCount ?? 0) > 0);
  const signedTotal = signedSources.reduce((n, s) => n + (s.signedSignatureCount ?? 0), 0);

  return (
    <div className="app">
      <header className="appbar">
        <span className="mark" aria-hidden>
          📄
        </span>
        <div className="doc-title">
          <strong>Untitled package</strong>
          <small>
            {pages.length} page{pages.length === 1 ? '' : 's'} · {sources.length} source
            {sources.length === 1 ? '' : 's'} · edited locally
          </small>
        </div>
        <div className="appbar-right">
          <span className="lock">🔒 Local-first</span>
          <button className="btn" disabled={pages.length === 0 || busy} onClick={clearAll}>
            Clear all
          </button>
          <button className="btn" disabled={pages.length === 0 || busy} onClick={openSigning}>
            ✎ Sign &amp; download
          </button>
          <button className="btn primary" disabled={pages.length === 0 || busy} onClick={openReview}>
            {busy ? 'Building…' : '⬇ Review & download'}
          </button>
        </div>
      </header>

      {signedSources.length > 0 && (
        <div className="banner warn" role="note">
          <span className="icon">⚠</span>
          <span>
            <strong>
              {signedSources.map((s) => `"${s.name}"`).join(', ')}{' '}
              {signedSources.length === 1 ? 'carries' : 'carry'} {signedTotal} digital{' '}
              {signedTotal === 1 ? 'signature' : 'signatures'}
            </strong>{' '}
            — any PDF built here is a new file, and those signatures do not carry over to it. The
            source files are never modified. Sign the output again if you need a signed document.
          </span>
        </div>
      )}

      {errors.length > 0 && (
        <div className="banner error" role="alert">
          <span className="icon">✕</span>
          <span>
            {errors.map((e, i) => (
              <span key={i}>
                {i > 0 && ' · '}
                {e}
              </span>
            ))}
          </span>
          <button className="banner-dismiss" aria-label="Dismiss errors" onClick={() => setErrors([])}>
            ✕
          </button>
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
          <button className="banner-action" onClick={() => setSendOpen(true)}>
            Send by email…
          </button>
        </div>
      )}

      {converting && (
        <div className="banner note" role="status">
          <span className="icon">⏳</span>
          <span>{converting} The file stays in your browser — long documents can take a moment.</span>
        </div>
      )}

      {notes.length > 0 && (
        <div className="banner note" role="note">
          <span className="icon">ℹ</span>
          <span>
            {notes.map((n, i) => (
              <span key={i}>
                {i > 0 && ' · '}
                {n}
              </span>
            ))}
          </span>
          <button className="banner-dismiss" aria-label="Dismiss notices" onClick={() => setNotes([])}>
            ✕
          </button>
        </div>
      )}

      <div className="body">
        <aside className="side">
          <h3>Sources</h3>
          {sources.map((s) => (
            <div className="src" key={s.id}>
              <span className="fico" aria-hidden>
                PDF
              </span>
              <span className="src-info">
                <b title={s.name}>
                  {s.name}
                  {(s.signedSignatureCount ?? 0) > 0 && (
                    <button
                      className="src-signed signed-btn"
                      title="Check the digital signatures in this file"
                      onClick={() => setVerifySource(s)}
                    >
                      signed
                    </button>
                  )}
                </b>
                <span>
                  {s.pageCount} page{s.pageCount === 1 ? '' : 's'} · {formatSize(s.bytes.byteLength)}
                </span>
              </span>
              <button
                className="x"
                aria-label={`Remove ${s.name} and its pages`}
                title="Remove this source and its pages"
                onClick={() => handleRemoveSource(s.id)}
              >
                ✕
              </button>
            </div>
          ))}
          <button className="add" onClick={() => fileInputRef.current?.click()}>
            ＋ Add PDF files…
          </button>
          <input
            ref={fileInputRef}
            type="file"
            accept="application/pdf,.pdf,.docx,application/vnd.openxmlformats-officedocument.wordprocessingml.document"
            multiple
            hidden
            onChange={(e) => {
              void addFiles(Array.from(e.target.files ?? []));
              // Allow re-adding the same file after removing it.
              e.target.value = '';
            }}
          />
          <button className="add" onClick={() => printInputRef.current?.click()}>
            ⎙ DOCX print view (perfect fidelity)
          </button>
          <input
            ref={printInputRef}
            type="file"
            accept=".docx,application/vnd.openxmlformats-officedocument.wordprocessingml.document"
            hidden
            onChange={(e) => {
              const file = e.target.files?.[0];
              e.target.value = '';
              if (!file) return;
              void file.arrayBuffer().then((buf) => {
                setPrintDoc({ name: file.name, bytes: new Uint8Array(buf) });
              });
            }}
          />
          <p className="side-hint">
            or drop files anywhere on the window — PDF or DOCX (auto-converted to image pages),{' '}
            {limits.maxFileBytes / MB} MB per file, {limits.maxCombinedBytes / MB} MB total
          </p>
          <button className="limits-link" onClick={() => setLimitsOpen(true)}>
            Resource limits…
          </button>

          <h3>Actions</h3>
          <button className="act on">
            <span className="i">▦</span> Organize pages
          </button>
          <button className="act" disabled={selectedList.length === 0 || busy} onClick={handleExtract}>
            <span className="i">⧉</span> Extract selected ({selectedList.length})
          </button>
          {pages.length > 1 && (
            <div className="act-split">
              <span className="i">✂</span>
              <label>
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
              <button className="btn sm" disabled={busy} onClick={handleSplit}>
                Split
              </button>
            </div>
          )}
          <button className="act" disabled={pages.length === 0 || busy} onClick={openSigning}>
            <span className="i">✎</span> Sign document
          </button>
          <button className="act" disabled={pages.length === 0 || busy} onClick={openText}>
            <span className="i">T</span> Add text{texts.length > 0 ? ` (${texts.length})` : ''}
          </button>

          {totalFields > 0 && (
            <>
              <h3>Form fields</h3>
              {sources
                .filter((s) => (s.formFields?.length ?? 0) > 0)
                .map((s) => (
                  <div className="form-file" key={s.id}>
                    <h4>{s.name}</h4>
                    {(s.formFields ?? []).map((field) => {
                      const key = `${s.id}|${field.name}`;
                      if (field.type === 'text') {
                        return (
                          <label key={field.name} className="form-field">
                            {field.name}
                            {field.multiline ? (
                              <textarea
                                rows={2}
                                value={String(formValues[key] ?? field.value ?? '')}
                                onChange={(e) => setFormValue(key, e.target.value)}
                              />
                            ) : (
                              <input
                                value={String(formValues[key] ?? field.value ?? '')}
                                onChange={(e) => setFormValue(key, e.target.value)}
                              />
                            )}
                          </label>
                        );
                      }
                      if (field.type === 'checkbox') {
                        return (
                          <label key={field.name} className="form-check">
                            <input
                              type="checkbox"
                              checked={
                                formValues[key] !== undefined ? formValues[key] === true : field.value === true
                              }
                              onChange={(e) => setFormValue(key, e.target.checked)}
                            />
                            <span>{field.name}</span>
                          </label>
                        );
                      }
                      if (field.type === 'radio') {
                        return (
                          <fieldset key={field.name} className="form-field">
                            <legend>{field.name}</legend>
                            {(field.options ?? []).map((opt) => (
                              <label key={opt} className="form-check">
                                <input
                                  type="radio"
                                  name={key}
                                  checked={(formValues[key] ?? field.value) === opt}
                                  onChange={() => setFormValue(key, opt)}
                                />
                                <span>{opt}</span>
                              </label>
                            ))}
                          </fieldset>
                        );
                      }
                      if (field.type === 'listbox' && field.multiSelect) {
                        const current = Array.isArray(formValues[key])
                          ? (formValues[key] as string[])
                          : Array.isArray(field.value)
                            ? field.value
                            : [];
                        return (
                          <fieldset key={field.name} className="form-field">
                            <legend>{field.name}</legend>
                            {(field.options ?? []).map((opt) => (
                              <label key={opt} className="form-check">
                                <input
                                  type="checkbox"
                                  checked={current.includes(opt)}
                                  onChange={(e) =>
                                    setFormValue(
                                      key,
                                      e.target.checked ? [...current, opt] : current.filter((v) => v !== opt)
                                    )
                                  }
                                />
                                <span>{opt}</span>
                              </label>
                            ))}
                          </fieldset>
                        );
                      }
                      // dropdown (and single-select listbox)
                      return (
                        <label key={field.name} className="form-field">
                          {field.name}
                          <select
                            value={String(formValues[key] ?? field.value ?? '')}
                            onChange={(e) => setFormValue(key, e.target.value)}
                          >
                            <option value="">—</option>
                            {(field.options ?? []).map((opt) => (
                              <option key={opt} value={opt}>
                                {opt}
                              </option>
                            ))}
                          </select>
                        </label>
                      );
                    })}
                  </div>
                ))}
              <p className="side-hint">Values are embedded when you download — the form stays fillable.</p>
            </>
          )}
          <div className="note">
            <span className="icon">⚠</span>
            <span>
              <strong>Signatures may be invalidated</strong> by merging or editing. Sources are never
              altered — every action makes a new PDF.
            </span>
          </div>
          <p className="foot">
            <strong>Not secure redaction.</strong> This utility prepares and signs PDFs locally in your
            browser — nothing is uploaded. DOCX files are converted locally (image pages; the print view keeps text real). Signing
            uses your local identity certificate; a timestamp authority URL is optional.
          </p>
        </aside>

        <main className="canvas">
          <div className="crumb">
            <b>Organize pages</b>
            <span className="crumb-sub">drag to reorder · click a page to select it · hover for actions</span>
            {selectedIds.size > 0 && <span className="pill">{selectedIds.size} selected</span>}
          </div>

          {pages.length === 0 ? (
            <div className="empty-panel">
              <div className="glyph">🗂️</div>
              <h2>Nothing loaded yet</h2>
              <p>
                Drop PDF or DOCX files anywhere on this window, or pick them with the button below. Everything
                is read in your browser and never uploaded — nothing is saved until you choose to
                download a new PDF.
              </p>
              <button className="btn primary" onClick={() => fileInputRef.current?.click()}>
                Choose PDF files
              </button>
            </div>
          ) : (
            <div className="pages">
              {pages.map((page, index) => {
                const source = sourceById.get(page.sourceId);
                const srcName = source?.name ?? 'unknown source';
                const selected = selectedIds.has(page.id);
                return (
                  <div
                    key={page.id}
                    className={`tile${selected ? ' sel' : ''}${dragPageId === page.id ? ' dragging' : ''}`}
                    role="checkbox"
                    aria-checked={selected}
                    aria-label={`Page ${index + 1} from ${srcName}`}
                    tabIndex={0}
                    draggable
                    onClick={() => handleToggleSelect(page.id)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        handleToggleSelect(page.id);
                      }
                    }}
                    onDragStart={(e) => handleTileDragStart(e, page.id)}
                    onDragEnd={handleTileDragEnd}
                    onDragOver={(e) => handleTileDragOver(e, page.id)}
                    onDrop={(e) => e.preventDefault()}
                  >
                    <span className="handle" aria-hidden>
                      ⠿
                    </span>
                    <div className="check" aria-hidden>
                      ✓
                    </div>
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
                    <div className="hover">
                      <button
                        title="Move up"
                        aria-label={`Move page ${index + 1} up`}
                        disabled={index === 0}
                        onClick={(e) => {
                          e.stopPropagation();
                          handleReorder(page.id, 'up');
                        }}
                      >
                        ▲
                      </button>
                      <button
                        title="Move down"
                        aria-label={`Move page ${index + 1} down`}
                        disabled={index === pages.length - 1}
                        onClick={(e) => {
                          e.stopPropagation();
                          handleReorder(page.id, 'down');
                        }}
                      >
                        ▼
                      </button>
                      <button
                        title="Rotate 90° clockwise"
                        aria-label={`Rotate page ${index + 1} 90 degrees clockwise`}
                        onClick={(e) => {
                          e.stopPropagation();
                          handleRotate(page.id);
                        }}
                      >
                        ⟳
                      </button>
                      <button
                        title="Extract this page"
                        aria-label={`Extract page ${index + 1}`}
                        onClick={(e) => {
                          e.stopPropagation();
                          void handleExtractOne(page, index + 1);
                        }}
                      >
                        ⧉
                      </button>
                      <button
                        title="Remove page"
                        aria-label={`Remove page ${index + 1}`}
                        onClick={(e) => {
                          e.stopPropagation();
                          handleRemove(page.id);
                        }}
                      >
                        ✕
                      </button>
                    </div>
                    <div className="meta">
                      <span className="num">#{index + 1}</span>
                      <span className="srcn" title={srcName}>
                        {srcName} · p.{page.sourceIndex + 1}
                      </span>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </main>
      </div>

      {fileDrag && (
        <div className="drop-overlay">
          <div className="drop-card">
            <span className="glyph">⬆</span>
            <b>Drop PDFs to add them</b>
            <span>They stay in your browser — nothing is uploaded</span>
          </div>
        </div>
      )}

      {printDoc && (
        <PrintOverlay fileName={printDoc.name} bytes={printDoc.bytes} onClose={() => setPrintDoc(null)} />
      )}

      {sendOpen && signatureResult && (
        <SendDialog
          fileName={signatureResult.fileName}
          bytes={signatureResult.bytes}
          onClose={() => setSendOpen(false)}
        />
      )}
      {verifySource && (
        <SignaturesDialog
          sourceName={verifySource.name}
          bytes={verifySource.bytes}
          onClose={() => setVerifySource(null)}
        />
      )}
      {reviewOpen && (
        <ReviewOverlay
          bytes={reviewBytes}
          pageCount={reviewCount}
          building={reviewBuilding}
          buildError={reviewError}
          nonce={reviewNonce}
          coverWarning={includesCoverText(texts, new Set(pages.map((p) => p.id)))}
          onDownload={handleReviewDownload}
          onCancel={closeReview}
        />
      )}

      {pendingExport && (
        <ConfirmExportDialog
          label={pendingExport.label}
          onConfirm={() => {
            const run = pendingExport.run;
            setPendingExport(null);
            run();
          }}
          onCancel={() => setPendingExport(null)}
        />
      )}

      {limitsOpen && (
        <LimitsDialog
          limits={limits}
          currentBytes={sources.reduce((n, s) => n + s.bytes.byteLength, 0)}
          currentPageCount={pages.length}
          onSave={handleSaveLimits}
          onClose={() => setLimitsOpen(false)}
        />
      )}

      {textOpen && (
        <TextOverlay
          preparedBytes={textBytes}
          pageCount={textCount}
          pageIds={pages.map((p) => p.id)}
          nonce={textNonce}
          building={textBuilding}
          buildError={textError}
          items={texts}
          onCommit={(items) => {
            setTexts(items);
            setSignatureResult(null);
            setTextOpen(false);
            void releaseDocument(`text-${textNonce}`);
          }}
          onCancel={() => {
            setTextOpen(false);
            void releaseDocument(`text-${textNonce}`);
          }}
        />
      )}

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
          coverWarning={texts.some((t) => t.cover !== undefined)}
        />
      )}
    </div>
  );
}
