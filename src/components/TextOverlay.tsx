/**
 * Text placement overlay — the "Add text" flow.
 *
 * A dialog with a left sidebar (text editor, size, placed-item list) and a
 * right-hand preview of the built PDF. The user drags the text pill onto a
 * page, which creates a text box there; boxes can be dragged to move them
 * and edited from the sidebar. Boxes are stored in unrotated content space,
 * so they survive page rotations between sessions with the overlay.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import type { RenderTask } from 'pdfjs-dist';
import { getSharedDocument, renderDensity } from '../lib/thumbnails';
import {
  rectFromFractions,
  clampChipFractions,
  type PlacementRect,
} from '../lib/signature-placement';
import type { PlacedText } from '../lib/types';

interface Props {
  preparedBytes: Uint8Array | null;
  pageCount: number;
  /** Working page ids in prepared-document order, so placed text maps back to pages */
  pageIds: string[];
  nonce: number;
  building: boolean;
  buildError: string | null;
  items: PlacedText[];
  onCommit: (items: PlacedText[]) => void;
  onCancel: () => void;
}

type Drag = {
  kind: 'new' | 'move';
  id?: string;
  fw: number;
  fh: number;
  relX: number;
  relY: number;
};

type Ghost = { pageIndex: number; fx: number; fy: number; fw: number; fh: number };

/** Per-page info registered after render: viewport commit + size in points. */
type PageInfo = {
  commit: (fx: number, fy: number, fw: number, fh: number) => PlacementRect;
  pointsHeight: number;
};

const TARGET_WIDTH = 470;
const NEW_FW = 0.42;
let nextId = 1;

export default function TextOverlay(props: Props) {
  const { preparedBytes, pageCount, nonce, building, buildError, onCancel, onCommit } = props;

  const [draft, setDraft] = useState<PlacedText[]>(() => props.items.map((i) => ({ ...i })));
  const [editorText, setEditorText] = useState('');
  const [editorSize, setEditorSize] = useState(16);
  const [coverMode, setCoverMode] = useState(false);
  const [coverColor, setCoverColor] = useState('#ffffff');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [drag, setDrag] = useState<Drag | null>(null);
  const [ghost, setGhost] = useState<Ghost | null>(null);
  const ghostRef = useRef<Ghost | null>(null);
  const dragRef = useRef<Drag | null>(null);
  const pageInfoRef = useRef<Map<number, PageInfo>>(new Map());
  const editorRef = useRef({ text: '', size: 16, cover: undefined as string | undefined });

  const selected = draft.find((i) => i.id === selectedId) ?? null;

  useEffect(() => {
    editorRef.current = {
      text: selected ? selected.text : editorText,
      size: selected ? selected.size : editorSize,
      cover: selected ? selected.cover : coverMode ? coverColor : undefined,
    };
  });

  // Lock body scroll and support Escape while the overlay is open.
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

  // Window-level drag lifecycle, mirroring the signing overlay.
  useEffect(() => {
    if (!drag) return;
    dragRef.current = drag;
    const move = (e: PointerEvent) => {
      const el = document
        .elementFromPoint(e.clientX, e.clientY)
        ?.closest('[data-text-page]') as HTMLElement | null;
      if (!el) {
        ghostRef.current = null;
        setGhost(null);
        return;
      }
      const d = dragRef.current!;
      const pageIndex = Number(el.dataset.textPage);
      const bounds = el.getBoundingClientRect();
      const fw = d.fw;
      let fh = d.fh;
      if (d.kind === 'new') {
        // Height follows the text: one line-height per line, clamped sane.
        const info = pageInfoRef.current.get(pageIndex);
        const lines = Math.max(1, editorRef.current.text.split('\n').length);
        const est = (lines * editorRef.current.size * 1.35) / (info?.pointsHeight ?? 792);
        fh = Math.min(Math.max(est, 0.05), 0.9);
      }
      const fx = (e.clientX - bounds.left) / bounds.width - fw * d.relX;
      const fy = (e.clientY - bounds.top) / bounds.height - fh * d.relY;
      const c = clampChipFractions(fx, fy, fw, fh, 0.02);
      const g: Ghost = { pageIndex, fx: c.fx, fy: c.fy, fw: c.fw, fh: c.fh };
      ghostRef.current = g;
      setGhost(g);
    };
    const up = () => {
      const g = ghostRef.current;
      const d = dragRef.current;
      ghostRef.current = null;
      dragRef.current = null;
      setDrag(null);
      setGhost(null);
      if (!g || !d) return;
      const info = pageInfoRef.current.get(g.pageIndex);
      if (!info) return;
      const rect = info.commit(g.fx, g.fy, g.fw, g.fh);
      if (d.kind === 'new') {
        const pageId = props.pageIds[g.pageIndex];
        if (!pageId) return;
        const item: PlacedText = {
          id: `t${nextId++}`,
          pageId,
          text: editorRef.current.text,
          size: editorRef.current.size,
          rect,
          cover: editorRef.current.cover,
        };
        setDraft((prev) => [...prev, item]);
        setSelectedId(item.id);
      } else if (d.id) {
        setDraft((prev) => prev.map((i) => (i.id === d.id ? { ...i, rect } : i)));
        setSelectedId(d.id);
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
  }, [drag, props.pageIds]);

  const startNewDrag = useCallback(() => {
    ghostRef.current = null;
    setGhost(null);
    setDrag({ kind: 'new', fw: NEW_FW, fh: 0.08, relX: 0.5, relY: 0.5 });
  }, []);

  const startMoveDrag = useCallback(
    (id: string, fw: number, fh: number, relX: number, relY: number) => {
      ghostRef.current = null;
      setGhost(null);
      setSelectedId(id);
      setDrag({ kind: 'move', id, fw, fh, relX, relY });
    },
    []
  );

  function selectItem(id: string) {
    const item = draft.find((i) => i.id === id);
    if (!item) return;
    setSelectedId(id);
    setEditorText(item.text);
    setEditorSize(item.size);
    setCoverMode(item.cover !== undefined);
    if (item.cover) setCoverColor(item.cover);
  }

  function applyEdits(text: string, size: number) {
    setEditorText(text);
    setEditorSize(size);
    if (selectedId) {
      setDraft((prev) => prev.map((i) => (i.id === selectedId ? { ...i, text, size } : i)));
    }
  }

  function deleteItem(id: string) {
    setDraft((prev) => prev.filter((i) => i.id !== id));
    if (selectedId === id) setSelectedId(null);
  }

  const ready = !building && !buildError && !!preparedBytes;
  let hint: string;
  if (building) hint = 'Preparing the document preview…';
  else if (buildError) hint = 'Preview failed — try closing and reopening.';
  else if (draft.length === 0) hint = 'Write the text, then drag the pill onto the page where it should appear.';
  else hint = `${draft.length} text box${draft.length === 1 ? '' : 'es'} placed — drag to move, click to edit.`;

  return (
    <div className="sign-overlay">
      <div className="sign-modal" role="dialog" aria-modal="true" aria-label="Add text to this PDF">
        <header className="sign-modal-header">
          <div>
            <h2>Add text</h2>
            <p className="sign-modal-sub">
              {building
                ? 'Preparing preview…'
                : `${pageCount} page${pageCount === 1 ? '' : 's'} — drag the text pill onto any page`}
            </p>
          </div>
          <button className="icon-close" onClick={onCancel} aria-label="Close text editor" title="Close">
            ✕
          </button>
        </header>

        <div className="sign-modal-body">
          <aside className="sign-sidebar">
            <label className="sign-field">
              Text
              <textarea
                className="text-input"
                rows={3}
                value={selected ? selected.text : editorText}
                placeholder="Type the text to place…"
                onChange={(e) => applyEdits(e.target.value, selected ? selected.size : editorSize)}
              />
            </label>
            <label className="sign-field">
              Size (points)
              <input
                type="number"
                min={6}
                max={144}
                value={selected ? selected.size : editorSize}
                onChange={(e) => {
                  const size = Math.min(Math.max(Number(e.target.value) || 6, 6), 144);
                  applyEdits(selected ? selected.text : editorText, size);
                }}
              />
            </label>

            <label className="cover-row">
              <input
                type="checkbox"
                checked={selected ? selected.cover !== undefined : coverMode}
                onChange={(e) => {
                  const on = e.target.checked;
                  setCoverMode(on);
                  if (selectedId) {
                    setDraft((prev) =>
                      prev.map((i) => (i.id === selectedId ? { ...i, cover: on ? coverColor : undefined } : i))
                    );
                  }
                }}
              />
              <span>Cover what's underneath</span>
              <input
                type="color"
                value={selected?.cover ?? coverColor}
                aria-label="Cover color"
                onChange={(e) => {
                  const color = e.target.value;
                  setCoverColor(color);
                  if (selectedId) {
                    setDraft((prev) =>
                      prev.map((i) => (i.id === selectedId && i.cover ? { ...i, cover: color } : i))
                    );
                  }
                }}
              />
            </label>
            {(selected ? selected.cover !== undefined : coverMode) && (
              <p className="cover-warn" role="note">
                Visual only — <strong>not redaction</strong>. The covered content stays in the file
                and can still be selected, searched, or extracted.
              </p>
            )}
            <div
              className="text-pill"
              role="button"
              tabIndex={0}
              aria-label="Drag this text onto the page"
              onPointerDown={(e) => {
                e.preventDefault();
                if ((selected ? selected.text : editorText).trim()) startNewDrag();
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && (selected ? selected.text : editorText).trim()) startNewDrag();
              }}
              title="Drag onto the page to place this text"
            >
              <span className="text-pill-icon">T</span>
              <span className="text-pill-preview">
                {(selected ? selected.text : editorText).trim() || 'Type some text first'}
              </span>
            </div>
            <span className="field-hint">
              Drag the pill onto a page to place the text. Drag a placed box to move it.
            </span>

            {draft.length > 0 && (
              <div className="text-items">
                <h4>Placed text</h4>
                {draft.map((item) => (
                  <div
                    key={item.id}
                    className={`text-item${item.id === selectedId ? ' on' : ''}`}
                    role="button"
                    tabIndex={0}
                    onClick={() => selectItem(item.id)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') selectItem(item.id);
                    }}
                  >
                    <span className="text-item-page">p.{props.pageIds.indexOf(item.pageId) + 1}</span>
                    {item.cover && <span className="cover-dot" style={{ background: item.cover }} aria-hidden />}
                    <span className="text-item-snippet">{item.text || '(empty)'}</span>
                    <button
                      className="x"
                      aria-label="Delete text box"
                      onClick={(e) => {
                        e.stopPropagation();
                        deleteItem(item.id);
                      }}
                    >
                      ✕
                    </button>
                  </div>
                ))}
              </div>
            )}
          </aside>

          <div className="sign-preview">
            {building && <p className="preview-note">Preparing preview…</p>}
            {!building && buildError && <p className="preview-error">{buildError}</p>}
            {ready && preparedBytes && (
              <div className="page-stack">
                {Array.from({ length: pageCount }, (_, i) => (
                  <TextPage
                    key={i}
                    bytes={preparedBytes}
                    pageIndex={i}
                    pageNumber={i + 1}
                    nonce={nonce}
                    targetWidth={TARGET_WIDTH}
                    items={draft.filter((item) => item.pageId === props.pageIds[i])}
                    ghost={ghost && ghost.pageIndex === i ? ghost : null}
                    ghostText={drag?.kind === 'new' ? editorText : null}
                    ghostSize={editorSize}
                    ghostCover={
                      drag?.kind === 'new'
                        ? coverMode
                          ? coverColor
                          : undefined
                        : draft.find((item) => item.id === drag?.id)?.cover
                    }
                    selectedId={selectedId}
                    onRegister={(pageIndex, info) => {
                      if (info) pageInfoRef.current.set(pageIndex, info);
                      else pageInfoRef.current.delete(pageIndex);
                    }}
                    onChipDown={(id, fw, fh, relX, relY) => startMoveDrag(id, fw, fh, relX, relY)}
                    onChipClear={deleteItem}
                    onSelect={selectItem}
                  />
                ))}
              </div>
            )}
          </div>
        </div>

        <footer className="sign-modal-footer">
          <span className="footer-hint">{hint}</span>
          <span className="spacer" />
          <button className="btn" onClick={onCancel}>
            Cancel
          </button>
          <button className="btn primary" onClick={() => onCommit(draft)}>
            Done
          </button>
        </footer>
      </div>
    </div>
  );
}

/* ---------- one rendered page with its text boxes ---------- */

function TextPage({
  bytes,
  pageIndex,
  pageNumber,
  nonce,
  targetWidth,
  items,
  ghost,
  ghostText,
  ghostSize,
  ghostCover,
  selectedId,
  onRegister,
  onChipDown,
  onChipClear,
  onSelect,
}: {
  bytes: Uint8Array;
  pageIndex: number;
  pageNumber: number;
  nonce: number;
  targetWidth: number;
  items: PlacedText[];
  ghost: Ghost | null;
  ghostText: string | null;
  ghostSize: number;
  ghostCover?: string;
  selectedId: string | null;
  onRegister: (pageIndex: number, info: PageInfo | null) => void;
  onChipDown: (id: string, fw: number, fh: number, relX: number, relY: number) => void;
  onChipClear: (id: string) => void;
  onSelect: (id: string) => void;
}) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [status, setStatus] = useState<'loading' | 'ready' | 'failed'>('loading');
  const [size, setSize] = useState({ w: 0, h: 0 });
  const [viewport, setViewport] = useState<{
    width: number;
    height: number;
    scale: number;
    convertToViewportPoint: (x: number, y: number) => [number, number];
  } | null>(null);

  useEffect(() => {
    let cancelled = false;
    let task: RenderTask | null = null;
    (async () => {
      setStatus('loading');
      try {
        const doc = await getSharedDocument(`text-${nonce}`, bytes);
        const page = await doc.getPage(pageIndex + 1);
        const canvas = canvasRef.current;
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
        setViewport({
          width: viewport.width,
          height: viewport.height,
          scale: viewport.scale,
          convertToViewportPoint: (x, y) => viewport.convertToViewportPoint(x, y) as [number, number],
        });
        setStatus('ready');
        onRegister(pageIndex, {
          pointsHeight: viewport.height / viewport.scale,
          commit: (fx, fy, fw, fh) =>
            rectFromFractions(
              {
                width: viewport.width,
                height: viewport.height,
                convertToPdfPoint: (x, y) => viewport.convertToPdfPoint(x, y) as [number, number],
              },
              fx, fy, fw, fh
            ),
        });
      } catch {
        if (!cancelled) setStatus('failed');
      }
    })();
    return () => {
      cancelled = true;
      task?.cancel();
      onRegister(pageIndex, null);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bytes, pageIndex, nonce, targetWidth]);

  // Turn a content-space rect into chip fractions of the displayed page.
  const chipStyle = (rect: PlacementRect) => {
    if (!viewport) return null;
    const [ax, ay] = viewport.convertToViewportPoint(rect.x, rect.y + rect.height);
    const [bx, by] = viewport.convertToViewportPoint(rect.x + rect.width, rect.y);
    const left = Math.min(ax, bx) / viewport.width;
    const top = Math.min(ay, by) / viewport.height;
    const width = Math.abs(bx - ax) / viewport.width;
    const height = Math.abs(by - ay) / viewport.height;
    return {
      left: `${left * 100}%`,
      top: `${top * 100}%`,
      width: `${width * 100}%`,
      height: `${height * 100}%`,
      fw: width,
      fh: height,
    };
  };

  const ghostStyle = ghost
    ? {
        left: `${ghost.fx * 100}%`,
        top: `${ghost.fy * 100}%`,
        width: `${ghost.fw * 100}%`,
        height: `${ghost.fh * 100}%`,
      }
    : null;

  return (
    <div className="page-figure">
      <div className="page-label">Page {pageNumber}</div>
      <div
        className={`page-view${status === 'failed' ? ' failed' : ''}`}
        data-text-page={pageIndex}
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
          <div
            className="text-chip ghost"
            style={{ ...ghostStyle, ...(ghostCover ? { background: ghostCover } : {}) }}
          >
            <span
              className="text-chip-content"
              style={viewport ? { fontSize: `${ghostSize * viewport.scale}px` } : undefined}
            >
              {ghostText ?? ''}
            </span>
          </div>
        )}

        {items.map((item) => {
          const style = chipStyle(item.rect);
          if (!style || ghost) return null;
          const { fw, fh, ...css } = style;
          return (
            <div
              key={item.id}
              className={`text-chip${item.id === selectedId ? ' on' : ''}`}
              style={{ ...css, ...(item.cover ? { background: item.cover } : {}) }}
              role="button"
              aria-label={`Move or edit the text "${item.text.slice(0, 30)}"`}
              onPointerDown={(e) => {
                e.preventDefault();
                const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
                const relX = Math.min(Math.max((e.clientX - rect.left) / rect.width, 0), 1);
                const relY = Math.min(Math.max((e.clientY - rect.top) / rect.height, 0), 1);
                onChipDown(item.id, fw, fh, relX, relY);
              }}
              onClick={() => onSelect(item.id)}
            >
              <span
                className="text-chip-content"
                style={viewport ? { fontSize: `${item.size * viewport.scale}px` } : undefined}
              >
                {item.text}
              </span>
              <button
                className="chip-clear"
                onPointerDown={(e) => e.stopPropagation()}
                onClick={(e) => {
                  e.stopPropagation();
                  onChipClear(item.id);
                }}
                aria-label="Delete text box"
                title="Delete"
              >
                ×
              </button>
            </div>
          );
        })}
      </div>
    </div>
  );
}
