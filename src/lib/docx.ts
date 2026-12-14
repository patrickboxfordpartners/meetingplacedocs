/**
 * DOCX intake: convert a .docx file to a PDF entirely in the browser.
 *
 * Pipeline: docx-preview renders the document to styled HTML (honoring the
 * document's own page size, margins, and explicit page breaks). A greedy
 * packer then flows each section's children into fixed-size page divs —
 * measuring real layout, so paragraphs are not split — and each page div is
 * rasterized at 2x and added to the output PDF. A child taller than a whole
 * page (a big image or long table) is rasterized on its own and sliced
 * across pages, with each cut nudged to the nearest fully-white row so
 * lines are not split mid-glyph.
 *
 * Honest scope: pages in the converted PDF are IMAGES. Text is not
 * selectable or extractable, and AcroForm fields do not carry over. For
 * real text, use the print view (a guided browser "Save as PDF") instead.
 * Everything happens locally — the file is never uploaded.
 */

import { checkOutputSize, ProcessingBudget } from './resources';

export interface DocxConversionResult {
  bytes: Uint8Array;
  pageCount: number;
}

export type DocxProgress = (stage: string) => void;

export function isDocxName(name: string): boolean {
  return /\.docx$/i.test(name);
}

export function isDocName(name: string): boolean {
  return /\.doc$/i.test(name);
}

/** Display name for the converted source in the working set. */
export function convertedName(name: string): string {
  return `${name.replace(/\.docx?$/i, '')} (converted)`;
}

const SCALE = 2;
const JPEG_QUALITY = 0.92;
/** How far above the ideal cut to look for a white row (canvas px). */
const MAX_SCAN_UP = 160;
/** Never cut above this fraction of the intended slice height. */
const MIN_SLICE_RATIO = 0.5;
/** CSS px are 1/96in, PDF points are 1/72in. */
const PX_TO_PT = 72 / 96;

/**
 * Find the best cut row at or above idealY (never below minY): the first
 * fully-white row scanning upward. Returns idealY when none is found.
 */
export function findCutRow(
  data: Uint8ClampedArray,
  width: number,
  idealY: number,
  minY: number
): number {
  const scanStart = Math.max(minY, idealY - MAX_SCAN_UP);
  for (let y = idealY; y >= scanStart; y--) {
    let white = true;
    const row = y * width * 4;
    // Sample every fourth pixel; text rows fail fast, white rows scan cheap.
    for (let x = 0; x < width; x += 4) {
      const i = row + x * 4;
      if (data[i] < 250 || data[i + 1] < 250 || data[i + 2] < 250) {
        white = false;
        break;
      }
    }
    if (white) return y;
  }
  return idealY;
}

export async function convertDocxToPdf(
  name: string,
  bytes: Uint8Array,
  onProgress?: DocxProgress,
  budget = new ProcessingBudget(`Converting "${name}"`),
): Promise<DocxConversionResult> {
  const progress = (stage: string) => {
    budget.check();
    onProgress?.(stage);
  };
  progress('Loading the converter…');
  const [{ renderAsync }, { default: html2canvas }, { jsPDF }] = await Promise.all([
    import('docx-preview'),
    import('html2canvas'),
    import('jspdf'),
  ]);

  progress('Rendering the document…');
  const host = document.createElement('div');
  host.style.cssText = 'position:fixed;left:-10000px;top:0;';
  const styleHost = document.createElement('div');
  document.body.append(host, styleHost);

  const pdfRef: { current: InstanceType<typeof jsPDF> | null } = { current: null };
  let pageCount = 0;
  const pageDivs: HTMLDivElement[] = [];

  const addPageFromCanvas = (canvas: HTMLCanvasElement, pageWpx: number, pageHpx: number) => {
    budget.check();
    if (pageCount >= budget.limits.maxTotalPages) {
      throw new Error(`"${name}" exceeds the page-count limit (${budget.limits.maxTotalPages} pages total).`);
    }
    const wPt = pageWpx * PX_TO_PT;
    const hPt = pageHpx * PX_TO_PT;
    const orientation = wPt > hPt ? 'landscape' : 'portrait';
    if (!pdfRef.current) {
      pdfRef.current = new jsPDF({ unit: 'pt', format: [wPt, hPt], orientation });
    } else {
      pdfRef.current.addPage([wPt, hPt], orientation);
    }
    const pdf = pdfRef.current;
    pdf.setFillColor(255, 255, 255);
    pdf.rect(0, 0, wPt, hPt, 'F');
    pdf.addImage(
      canvas.toDataURL('image/jpeg', JPEG_QUALITY),
      'JPEG',
      0,
      0,
      wPt,
      (canvas.height / SCALE) * PX_TO_PT
    );
    pageCount += 1;
  };

  const makePageDiv = (css: CSSStyleDeclaration, pageW: number, pageH: number) => {
    budget.check();
    if (pageCount + pageDivs.filter((page) => page.children.length > 0).length >= budget.limits.maxTotalPages) {
      throw new Error(`"${name}" exceeds the page-count limit (${budget.limits.maxTotalPages} pages total).`);
    }
    const el = document.createElement('div');
    el.style.cssText =
      'position:fixed;left:-10000px;top:0;box-sizing:border-box;overflow:hidden;background:#ffffff;' +
      `width:${pageW}px;height:${pageH}px;padding:${css.padding};font-family:${css.fontFamily};`;
    document.body.appendChild(el);
    pageDivs.push(el);
    return el;
  };

  try {
    const buffer = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
    await renderAsync(buffer, host, styleHost, { inWrapper: true, breakPages: true });
    budget.check();

    const sections = Array.from(host.querySelectorAll('section')) as HTMLElement[];
    if (sections.length === 0) {
      throw new Error('The document rendered no content — it may be empty or corrupt.');
    }

    for (let s = 0; s < sections.length; s++) {
      const section = sections[s];
      const css = getComputedStyle(section);
      const pageW = section.clientWidth;
      const pageH = parseFloat(css.minHeight) || section.clientHeight;
      const padT = parseFloat(css.paddingTop) || 0;
      const padB = parseFloat(css.paddingBottom) || 0;
      const contentH = pageH - padT - padB;
      if (pageW < 10 || contentH < 10) {
        throw new Error('Could not determine the document page size.');
      }

      let page = makePageDiv(css, pageW, pageH);

      const rasterizeOversized = async (child: HTMLElement) => {
        budget.check();
        const canvas = await html2canvas(child, { scale: SCALE, backgroundColor: '#ffffff' });
        budget.check();
        const ctx = canvas.getContext('2d');
        if (!ctx) throw new Error('Canvas is unavailable in this browser.');
        const pixels = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
        const contentHScaled = Math.max(1, Math.round(contentH * SCALE));
        child.remove();
        let y = 0;
        let first = true;
        while (y < canvas.height) {
          budget.check();
          if (!first) page = makePageDiv(css, pageW, pageH);
          const ideal = Math.min(y + contentHScaled, canvas.height);
          const cut =
            ideal === canvas.height
              ? canvas.height
              : findCutRow(pixels, canvas.width, ideal, y + Math.round(contentHScaled * MIN_SLICE_RATIO));
          const sliceH = cut - y;
          const slice = document.createElement('canvas');
          slice.width = canvas.width;
          slice.height = sliceH;
          const sctx = slice.getContext('2d')!;
          sctx.fillStyle = '#ffffff';
          sctx.fillRect(0, 0, slice.width, sliceH);
          sctx.drawImage(canvas, 0, y, canvas.width, sliceH, 0, 0, canvas.width, sliceH);
          slice.style.cssText = 'display:block;width:100%;height:auto;';
          page.appendChild(slice);
          first = false;
          y = cut;
        }
      };

      for (const child of Array.from(section.children) as HTMLElement[]) {
        budget.check();
        page.appendChild(child);
        const bottom = child.getBoundingClientRect().bottom - page.getBoundingClientRect().top - padT;
        if (bottom <= contentH + 1) continue;
        if (page.children.length > 1) {
          // Move to a fresh page and re-measure.
          child.remove();
          page = makePageDiv(css, pageW, pageH);
          page.appendChild(child);
        }
        const alone = child.getBoundingClientRect().bottom - page.getBoundingClientRect().top - padT;
        if (alone > contentH + 1) {
          progress('Splitting an oversized element across pages…');
          await rasterizeOversized(child);
        }
      }

      // Drop a trailing page that ended up empty (can happen after splits).
      const sectionPages = pageDivs.slice();

      for (const pageEl of sectionPages) {
        if (pageEl.children.length === 0) {
          pageEl.remove();
          continue;
        }
        progress(`Converting page ${pageCount + 1}…`);
        const canvas = await html2canvas(pageEl, { scale: SCALE, backgroundColor: '#ffffff' });
        budget.check();
        addPageFromCanvas(canvas, pageW, pageH);
        pageEl.remove();
      }
      pageDivs.length = 0;
    }

    if (!pdfRef.current || pageCount === 0) {
      throw new Error('The document produced no pages.');
    }
    progress('Assembling the PDF…');
    const output = new Uint8Array(pdfRef.current.output('arraybuffer'));
    budget.check();
    checkOutputSize(output, budget.limits);
    return { bytes: output, pageCount };
  } finally {
    host.remove();
    styleHost.remove();
    for (const el of pageDivs) el.remove();
  }
}
