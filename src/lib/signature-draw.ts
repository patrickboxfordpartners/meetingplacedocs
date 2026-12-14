/**
 * Draw the visible signature appearance onto the placed page of the prepared
 * PDF (before the PAdES signature is applied).
 *
 * The drawn appearance shows exactly the spot the user chose — a framed box
 * with the user's drawn signature (or their typed name), and a small meta
 * line below it — so the artifact reads like a DocuSign-style signed document
 * while the actual PAdES signature lives in the file itself.
 *
 * The content here is honest: it is a visible marker. The security comes from
 * the cryptographic signature applied by signing.ts afterwards.
 */
import { PDF, StandardFonts, rgb } from '@libpdf/core';
import { displayFrame, displayToContent, type PlacementRect } from './signature-placement';

export interface PlacedSignatureSpec {
  /** 0-based page index within the prepared PDF */
  pageIndex: number;
  /** Unrotated content-space rect (points) */
  rect: PlacementRect;
  /** Signer name shown in the meta line (optional) */
  signerName?: string;
  /** Date written in the meta line (defaults to now) */
  signerDate?: Date;
  /** Drawn signature image (PNG bytes, transparent) — preferred */
  signaturePng?: Uint8Array;
}

const FRAME_BORDER = rgb(0.16, 0.28, 0.42);
const FRAME_FILL = rgb(1, 1, 1);
const META_COLOR = rgb(0.42, 0.47, 0.45);
const SIGNER_COLOR = rgb(0.13, 0.2, 0.28);

const META_SIZE = 7.5;
/** Gap between the frame's lower edge and the meta line's baseline. */
const META_OFFSET = 14;
/** Room the meta line needs below the frame before it is drawn at all. */
const META_ROOM = 18;

const MONTHS = [
  'Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun',
  'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec',
];

/** `Dec 12, 2026` — locale-independent. */
export function formatPlacedDate(d: Date): string {
  return `${MONTHS[d.getMonth()]} ${d.getDate()}, ${d.getFullYear()}`;
}

/**
 * Draw the signature appearance on a page. Throws if the page is missing or
 * the rect is nonsense.
 */
export async function drawPlacedSignature(pdf: PDF, spec: PlacedSignatureSpec): Promise<void> {
  const page = pdf.getPage(spec.pageIndex);
  if (!page) {
    throw new Error(`Signature placement targets page ${spec.pageIndex + 1}, which does not exist.`);
  }

  const { x, y, width, height } = spec.rect;
  if (width < 5 || height < 5) {
    throw new Error('Signature placement is too small — pick a larger area on the page.');
  }

  // Frame — white fill so the signature is legible over any content, plus a
  // clean border.
  page.drawRectangle({ x, y, width, height, color: FRAME_FILL, cornerRadius: 4 });
  page.drawRectangle({
    x, y, width, height,
    borderColor: FRAME_BORDER,
    borderWidth: 2,
    cornerRadius: 4,
  });

  // Everything inside and under the frame is laid out as the viewer sees the
  // page and then turned about the frame's center, so it reads upright on
  // rotated pages too.
  const frame = displayFrame(spec.rect, page.rotation);
  const rotate = frame.angle
    ? { angle: frame.angle, origin: { x: frame.cx, y: frame.cy } }
    : undefined;

  const pad = Math.min(10, frame.height * 0.12);
  if (spec.signaturePng && spec.signaturePng.byteLength > 0) {
    // Embed the user's drawn signature and center it inside the frame.
    let image;
    try {
      image = pdf.embedPng(spec.signaturePng);
    } catch {
      throw new Error('Could not read the signature image — clear your drawing and draw it again.');
    }
    const iw = frame.width - 2 * pad;
    const ih = frame.height - 2 * pad;
    const aspect = image.width / image.height;
    let dw = iw;
    let dh = dw / aspect;
    if (dh > ih) {
      dh = ih;
      dw = dh * aspect;
    }
    page.drawImage(image, {
      x: frame.cx - dw / 2,
      y: frame.cy - dh / 2,
      width: dw,
      height: dh,
      rotate,
    });
  } else {
    // Fallback: the signer's typed name, set in italic serif.
    const name = (spec.signerName ?? '').trim();
    if (name) {
      const size = Math.min(22, frame.height * 0.42);
      page.drawText(name, {
        x: frame.cx - frame.width / 2,
        y: frame.cy - size / 2,
        maxWidth: frame.width,
        font: StandardFonts.TimesBoldItalic,
        size,
        color: SIGNER_COLOR,
        alignment: 'center',
        lineHeight: size * 1.15,
        rotate,
      });
    }
  }

  // Meta line below the frame (skipped if there is no room — the signed
  // file still carries reason/location/date in its signature dictionary).
  const date = formatPlacedDate(spec.signerDate ?? new Date());
  const box = page.getCropBox();
  const lowest = displayToContent(frame, -frame.width / 2, -frame.height / 2 - META_ROOM);
  const hasRoom =
    lowest.x > box.x &&
    lowest.x < box.x + box.width &&
    lowest.y > box.y &&
    lowest.y < box.y + box.height;
  if (hasRoom) {
    const meta = spec.signerName?.trim() ? `Signed by ${spec.signerName.trim()} · ${date}` : `Signed on ${date}`;
    page.drawText(meta, {
      x: frame.cx - frame.width / 2,
      y: frame.cy - frame.height / 2 - META_OFFSET,
      size: META_SIZE,
      font: StandardFonts.Helvetica,
      color: META_COLOR,
      rotate,
    });
  }
}
