/**
 * Build the completed artifact — the visually-marked document the recipient
 * signs. This is a NEW document, not the local PAdES artifact: no
 * cryptographic signature, ever. Frame + drawn signature + meta line,
 * drawn onto the last page of the prepared document.
 *
 * Works in the browser (the signing view produces the artifact) and in
 * node (tests) — the pure-byte shape is shared.
 */
import { PDF } from '@libpdf/core';
import { drawPlacedSignature, type PlacedSignatureSpec } from '../signature-draw';
import { LIMITS } from '../limits';

/** The frame drawn on the last page — centered, like the local flow's defaults. */
export interface CompletedArtifactSpec {
  /** Signer name shown in the meta line (optional). */
  signerName?: string;
  /** Date written in the meta line (defaults to now). */
  signerDate?: Date;
}

/** Frame rect (points) for the last page: centered, 220 x 80, with room for the meta line. */
function frameFor(pageIndex: number, pdf: PDF) {
  const page = pdf.getPage(pageIndex);
  if (!page) throw new Error('The completed artifact could not find its target page.');
  // Placement rects are in the unrotated content space — the same convention
  // the local signing flow uses (getCropBox, NOT rotation-adjusted width/height).
  const rect = page.getCropBox();
  const fw = Math.min(220, rect.width * 0.5);
  const fh = Math.min(80, rect.height * 0.12);
  const fx = (rect.width - fw) / 2;
  const fy = 60; // room for the meta line below the frame
  return { x: fx, y: fy, width: fw, height: fh };
}

/**
 * Produce the completed artifact: the prepared document with the drawn
 * signature + meta line drawn onto the last page. Returns the PDF bytes and
 * the size.
 */
export async function buildCompletedArtifact(
  preparedBytes: Uint8Array,
  signaturePng: Uint8Array,
  options: CompletedArtifactSpec = {}
): Promise<{ bytes: Uint8Array; pageCount: number; sizeBytes: number }> {
  if (!preparedBytes || preparedBytes.byteLength === 0) {
    throw new Error('The prepared document is empty — nothing to sign.');
  }
  if (!signaturePng || signaturePng.byteLength === 0) {
    throw new Error('The signature could not be read — draw the signature again.');
  }

  const pdf = await PDF.load(preparedBytes);
  const pageCount = pdf.getPageCount();
  if (pageCount < 1) {
    throw new Error('The prepared document has no pages.');
  }
  if (pageCount > LIMITS.maxTotalPages) {
    throw new Error(`The document has ${pageCount} pages — the limit is ${LIMITS.maxTotalPages}.`);
  }

  const lastPageIndex = pageCount - 1;
  const spec: PlacedSignatureSpec = {
    pageIndex: lastPageIndex,
    rect: frameFor(lastPageIndex, pdf),
    signerName: options.signerName,
    signerDate: options.signerDate ?? new Date(),
    signaturePng,
  };
  await drawPlacedSignature(pdf, spec);

  const bytes = await pdf.save();
  if (!bytes || bytes.byteLength === 0) {
    throw new Error('The completed artifact could not be saved.');
  }
  return { bytes, pageCount, sizeBytes: bytes.byteLength };
}
