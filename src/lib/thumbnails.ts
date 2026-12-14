/**
 * Best-effort thumbnail rendering via PDF.js.
 *
 * This module is intentionally isolated: if the PDF.js worker or rendering fails
 * (e.g. the environment lacks canvas), callers should fall back to page-number
 * chips rather than crash. Everything about the app must work without it.
 *
 * Two rules keep this safe:
 *  - PDF.js transfers (detaches) the `ArrayBuffer` it is handed — never pass the
 *    stored source bytes directly, or every later read of the source goes empty.
 *  - One PDF.js document per source, shared across its pages, instead of one
 *    document per page (which is both slow and detaches the buffer).
 */

import type { PDFDocumentLoadingTask, PDFDocumentProxy } from 'pdfjs-dist';

let workerConfigured = false;

async function loadPdfJs() {
  const pdfjs = await import('pdfjs-dist');
  if (!workerConfigured) {
    pdfjs.GlobalWorkerOptions.workerSrc = new URL(
      'pdfjs-dist/build/pdf.worker.min.mjs',
      import.meta.url
    ).href;
    workerConfigured = true;
  }
  return pdfjs;
}

type CachedDoc = {
  doc: PDFDocumentProxy;
  loadingTask: PDFDocumentLoadingTask;
};

const docCache = new Map<string, Promise<CachedDoc>>();

async function loadDoc(cacheKey: string, bytes: Uint8Array): Promise<CachedDoc> {
  const pdfjs = await loadPdfJs();
  // Make a private copy of the bytes BEFORE handing anything to PDF.js.
  // TypedArray data is transferred to the worker/loopback port, which would
  // detach the shared source buffer and poison every later use of it.
  const data = new Uint8Array(bytes);
  const loadingTask = pdfjs.getDocument({ data, useSystemFonts: true });
  const doc = await loadingTask.promise;
  return { doc, loadingTask };
}

async function getDoc(cacheKey: string, bytes: Uint8Array): Promise<PDFDocumentProxy> {
  let pending = docCache.get(cacheKey);
  if (!pending) {
    pending = loadDoc(cacheKey, bytes);
    docCache.set(cacheKey, pending);
    // If the document cannot be loaded, drop the cached entry so a retry is
    // possible. Identity check guards against deleting a newer entry.
    pending.catch(() => {
      if (docCache.get(cacheKey) === pending) docCache.delete(cacheKey);
    });
  }
  const { doc } = await pending;
  return doc;
}

/**
 * Get (or load) the shared PDF.js document for `cacheKey`. The overlay uses
 * this to render the prepared PDF; callers must not pass a key that collides
 * with per-source keys (e.g. a source id).
 */
export async function getSharedDocument(cacheKey: string, bytes: Uint8Array): Promise<PDFDocumentProxy> {
  return getDoc(cacheKey, bytes);
}

/**
 * Destroy the cached PDF.js document stored under `cacheKey` and drop its
 * cache entry. Safe to call with a key that matches nothing.
 */
export async function releaseDocument(cacheKey: string): Promise<void> {
  const pending = docCache.get(cacheKey);
  if (!pending) return;
  docCache.delete(cacheKey);
  try {
    const { loadingTask } = await pending;
    await loadingTask.destroy();
  } catch {
    // Already rejected/destroyed — nothing to clean up.
  }
}

/** Device pixels per CSS pixel to render at, capped so large pages stay cheap. */
export function renderDensity(): number {
  return Math.min(Math.max(globalThis.devicePixelRatio || 1, 1), 2);
}

export interface RenderQueue {
  /** Run `job` once a slot is free; rejects with an AbortError if `signal` fires first. */
  run<T>(job: () => Promise<T>, signal?: AbortSignal): Promise<T>;
}

function abortError(): Error {
  return new DOMException('Thumbnail render cancelled.', 'AbortError');
}

export function createRenderQueue(concurrency: number): RenderQueue {
  type Entry = {
    job: () => Promise<unknown>;
    resolve: (value: unknown) => void;
    reject: (error: unknown) => void;
    signal?: AbortSignal;
    onAbort?: () => void;
  };
  const pending: Entry[] = [];
  let active = 0;

  const pump = () => {
    while (active < concurrency && pending.length > 0) {
      const entry = pending.shift()!;
      if (entry.onAbort) entry.signal?.removeEventListener('abort', entry.onAbort);
      active += 1;
      Promise.resolve()
        .then(entry.job)
        .then(entry.resolve, entry.reject)
        .finally(() => {
          active -= 1;
          // Painting runs on the main thread; yielding between jobs lets input
          // and other messages through instead of rendering back to back.
          setTimeout(pump, 0);
        });
    }
  };

  return {
    run<T>(job: () => Promise<T>, signal?: AbortSignal): Promise<T> {
      if (signal?.aborted) return Promise.reject(abortError());
      return new Promise<T>((resolve, reject) => {
        const entry: Entry = { job, resolve: resolve as (value: unknown) => void, reject, signal };
        if (signal) {
          entry.onAbort = () => {
            const i = pending.indexOf(entry);
            if (i >= 0) {
              pending.splice(i, 1);
              reject(abortError());
            }
          };
          signal.addEventListener('abort', entry.onAbort, { once: true });
        }
        pending.push(entry);
        pump();
      });
    },
  };
}

const thumbnailQueue = createRenderQueue(2);

/**
 * Render one page to a data URL. Throws on failure — callers should catch and
 * fall back to a page-number chip.
 *
 * @param cacheKey Stable key for the source (e.g. source.id) — enables the
 *   per-source document cache.
 * @param bytes Source bytes. Never detached, never destroyed.
 * @param pageIndex Zero-based page index.
 * @param targetWidth Approximate target render width in CSS pixels.
 * @param rotation Absolute rotation to render at. Defaults to the rotation
 *   stored in the source page.
 * @param signal Cancels the render if it has not started yet.
 */
export async function renderPageToImage(
  cacheKey: string,
  bytes: Uint8Array,
  pageIndex: number,
  targetWidth: number,
  rotation?: number,
  signal?: AbortSignal
): Promise<string> {
  return thumbnailQueue.run(() => renderNow(cacheKey, bytes, pageIndex, targetWidth, rotation), signal);
}

async function renderNow(
  cacheKey: string,
  bytes: Uint8Array,
  pageIndex: number,
  targetWidth: number,
  rotation?: number
): Promise<string> {
  const doc = await getDoc(cacheKey, bytes);
  const page = await doc.getPage(pageIndex + 1);
  try {
    const turn = rotation === undefined ? {} : { rotation };
    const baseViewport = page.getViewport({ scale: 1, ...turn });
    const scale = (targetWidth * renderDensity()) / baseViewport.width;
    const viewport = page.getViewport({ scale, ...turn });

    const canvas = document.createElement('canvas');
    canvas.width = Math.floor(viewport.width);
    canvas.height = Math.floor(viewport.height);

    // pdfjs-dist 6: RenderParameters requires `canvas` and `viewport`.
    await page.render({ canvas, viewport }).promise;
    const url = canvas.toDataURL('image/png');
    canvas.width = canvas.height = 0;
    return url;
  } finally {
    // Decoded images on one page can take tens of megabytes; the thumbnail
    // keeps only the small PNG, so free them right away.
    page.cleanup();
  }
}
/** Destroy every cached PDF.js document (e.g. when all sources are cleared). */
export async function clearThumbnails(): Promise<void> {
  const entries = [...docCache.values()];
  docCache.clear();
  await Promise.allSettled(
    entries.map(async (pending) => {
      try {
        const { loadingTask } = await pending;
        await loadingTask.destroy();
      } catch {
        // Already rejected/destroyed — nothing to clean up.
      }
    })
  );
}
