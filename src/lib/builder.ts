import { PDF } from '@libpdf/core';
import type { FormValues, PageItem, PlacedText, Rotation, SourceDoc } from './types';
import { clampRotation } from './model';
import { detectFormFields, applyFormToOutput } from './forms';
import { detectSignedSignatureCount } from './signatures';
import { drawPlacedText } from './text-draw';

/**
 * Validate and load a source PDF.
 *
 * Returns the SourceDoc enriched with the per-page absolute rotations. Throws a
 * user-readable Error when the file is not a PDF, is encrypted, or has no pages.
 */
export async function loadSource(fileName: string, bytes: Uint8Array): Promise<SourceDoc> {
  let pdf: PDF;
  try {
    pdf = await PDF.load(bytes);
  } catch {
    throw new Error(
      `Could not open "${fileName}". The file may be malformed, corrupt, or not a PDF at all.`
    );
  }

  if (pdf.isEncrypted) {
    throw new Error(
      `"${fileName}" is encrypted or password-protected. The PDF Utility does not accept protected documents — remove the protection first.`
    );
  }

  let pageCount: number;
  try {
    pageCount = pdf.getPageCount();
  } catch {
    throw new Error(
      `Could not read the page count of "${fileName}". The file may be malformed or corrupt.`
    );
  }
  if (pageCount < 1) {
    throw new Error(`"${fileName}" has no pages.`);
  }

  let pageRotations: Rotation[];
  try {
    pageRotations = [];
    for (let i = 0; i < pageCount; i++) {
      const page = pdf.getPage(i);
      pageRotations.push(page ? clampRotation(page.rotation) : 0);
    }
  } catch {
    throw new Error(
      `Could not read the pages of "${fileName}". The file may be malformed or corrupt.`
    );
  }

  // Fillable AcroForm fields are detected here so the UI can offer them
  // and the build can recreate them. Detection failure must not reject
  // the file — a PDF without a readable form is still a valid input.
  let formFields: SourceDoc['formFields'];
  try {
    const detected = await detectFormFields(pdf);
    formFields = detected.length > 0 ? detected : undefined;
  } catch {
    formFields = undefined;
  }

  // Signed signature fields are detected so the UI can warn that a built
  // output does not carry them over. Like form detection, failure must not
  // reject the file — it only means the warning cannot be shown.
  let signedSignatureCount: number | undefined;
  try {
    const count = await detectSignedSignatureCount(pdf);
    signedSignatureCount = count > 0 ? count : undefined;
  } catch {
    signedSignatureCount = undefined;
  }

  return {
    id: makeSourceId(),
    name: fileName,
    bytes,
    pageCount,
    pageRotations,
    formFields,
    signedSignatureCount,
  };
}

let counter = 0;
function makeSourceId(): string {
  counter += 1;
  return `s${counter}`;
}

const sourceCache = new Map<string, Promise<PDF>>();

async function loadedSource(sources: SourceDoc[], id: string): Promise<PDF> {
  const cached = sourceCache.get(id);
  if (cached) return cached;
  const source = sources.find((s) => s.id === id);
  if (!source) throw new Error(`Input missing source "${id}".`);
  const promise = PDF.load(source.bytes).catch(() => {
    // This should not normally happen — loadSource already verified this file —
    // but if it does, surface a readable message instead of a raw parse error.
    throw new Error(
      `Could not open "${source.name}" while building the output PDF.`
    );
  });
  sourceCache.set(id, promise);
  return promise;
}

/** Clear cached source documents (e.g. when sources are removed from state). */
export function clearSourceCache(): void {
  sourceCache.clear();
}

/** Drop one cached source document, once no page refers to it any more. */
export function forgetSource(id: string): void {
  sourceCache.delete(id);
}

/**
 * Assemble a new PDF from the ordered page list.
 *
 * Never mutates the source files — sources are loaded fresh per build and copied.
 * Each output page is placed with the absolute rotation chosen in the UI.
 *
 * @param sources The loaded source documents (by id).
 * @param ordered The ordered output pages. Order is preserved.
 * @returns The bytes of a new PDF and its page count.
 * @throws If the ordered list is empty or a source page id is unknown.
 */
export interface BuildEdits {
  /** Text placed on working pages; items on excluded pages are skipped. */
  texts?: PlacedText[];
  /** Form values keyed "sourceId|fieldName"; unset fields keep their loaded value. */
  formValues?: FormValues;
}

export async function buildPdf(
  sources: SourceDoc[],
  ordered: PageItem[],
  edits?: BuildEdits
): Promise<{ bytes: Uint8Array; pageCount: number; warnings: string[] }> {
  if (ordered.length === 0) {
    throw new Error('Nothing to build: the page list is empty.');
  }

  // Every copy call duplicates the fonts and images its pages share, so all
  // the pages wanted from one source are copied together and put in order
  // afterwards. Copying page by page made the output many times larger.
  const wanted = new Map<string, number[]>();
  ordered.forEach((page, position) => {
    const positions = wanted.get(page.sourceId);
    if (positions) positions.push(position);
    else wanted.set(page.sourceId, [position]);
  });

  const out = PDF.create();
  // layout[i] is the output position of the page currently at index i.
  const layout: number[] = [];
  for (const [sourceId, positions] of wanted) {
    const source = await loadedSource(sources, sourceId);
    const copied = await out.copyPagesFrom(
      source,
      positions.map((position) => ordered[position].sourceIndex)
    );
    copied.forEach((page, i) => page.setRotation(ordered[positions[i]].rotation));
    layout.push(...positions);
  }

  for (let target = 0; target < layout.length; target++) {
    const current = layout.indexOf(target, target);
    if (current === target) continue;
    out.movePage(current, target);
    layout.splice(target, 0, layout.splice(current, 1)[0]);
  }

  if (edits?.texts && edits.texts.length > 0) {
    const positionById = new Map(ordered.map((page, i) => [page.id, i]));
    for (const text of edits.texts) {
      const position = positionById.get(text.pageId);
      if (position === undefined) continue;
      drawPlacedText(out, {
        pageIndex: position,
        rect: text.rect,
        text: text.text,
        size: text.size,
        cover: text.cover,
      });
    }
  }

  const warnings = await applyFormToOutput(out, sources, ordered, edits?.formValues ?? {});

  const bytes = await out.save();
  return { bytes, pageCount: ordered.length, warnings };
}
