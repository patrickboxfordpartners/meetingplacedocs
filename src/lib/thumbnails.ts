/**
 * Best-effort thumbnail rendering via PDF.js.
 *
 * This module is intentionally isolated: if the PDF.js worker or rendering fails
 * (e.g. the environment lacks canvas), callers should fall back to page-number
 * chips rather than crash. Everything about the app must work without it.
 */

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

/**
 * Render one page to a canvas. Returns a PNG data URL suitable for an <img>.
 * Throws on failure — callers should catch and fall back.
 */
export async function renderPageToImage(
  bytes: Uint8Array,
  pageIndex: number,
  targetWidth: number
): Promise<string> {
  const pdfjs = await loadPdfJs();
  const loadingTask = pdfjs.getDocument({
    data: bytes,
    useSystemFonts: true,
  });
  const pdf = await loadingTask.promise;
  try {
    const page = await pdf.getPage(pageIndex + 1);
    const baseViewport = page.getViewport({ scale: 1 });
    const scale = targetWidth / baseViewport.width;
    const viewport = page.getViewport({ scale });

    const canvas = document.createElement('canvas');
    canvas.width = Math.floor(viewport.width);
    canvas.height = Math.floor(viewport.height);

    // pdfjs-dist 6: RenderParameters requires `canvas` and `viewport`.
    await page.render({ canvas, viewport }).promise;
    return canvas.toDataURL('image/png');
  } finally {
    await loadingTask.destroy();
  }
}
