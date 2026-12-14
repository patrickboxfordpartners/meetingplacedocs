/**
 * Draw user-placed text onto the built PDF.
 *
 * The rect is in unrotated content space (what the placement overlay
 * recorded), so the text is laid out as the viewer sees the page and
 * turned about the box's center — it reads upright on rotated pages,
 * exactly like the placed signature appearance.
 *
 * A `cover` color fills the box before the text is drawn. This is a
 * VISUAL cover only: the underlying content stays in the content stream
 * and remains selectable and extractable. It is not redaction.
 */
import { PDF, StandardFonts, rgb } from '@libpdf/core';
import { displayFrame, displayToContent, type PlacementRect } from './signature-placement';

export interface PlacedTextSpec {
  /** 0-based page index within the output PDF */
  pageIndex: number;
  /** Unrotated content-space rect (points) */
  rect: PlacementRect;
  text: string;
  /** Font size in points */
  size: number;
  /**
   * CSS hex color ('#rgb' or '#rrggbb'). When set, the box is filled with
   * this color before the text is drawn, visually covering what is
   * underneath. NOT redaction — the covered content is still in the file.
   */
  cover?: string;
}

const TEXT_COLOR = rgb(0.09, 0.11, 0.14);
const FALLBACK_COVER = rgb(1, 1, 1);

function hexToRgb(hex: string) {
  const m = /^#(?:([0-9a-f]{3})|([0-9a-f]{6}))$/i.exec(hex.trim());
  if (!m) return null;
  const h = m[1] ? [...m[1]].map((c) => c + c).join('') : m[2];
  const n = parseInt(h, 16);
  return rgb(((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255);
}

export function drawPlacedText(pdf: PDF, spec: PlacedTextSpec): void {
  const page = pdf.getPage(spec.pageIndex);
  if (!page) {
    throw new Error(`Text targets page ${spec.pageIndex + 1}, which does not exist.`);
  }
  const { width, height } = spec.rect;
  if (width < 5 || height < 5) {
    throw new Error('Text box is too small — draw a larger area on the page.');
  }

  const frame = displayFrame(spec.rect, page.rotation);
  const rotate = frame.angle
    ? { angle: frame.angle, origin: { x: frame.cx, y: frame.cy } }
    : undefined;
  const size = Math.min(Math.max(Math.round(spec.size), 6), 144);

  if (spec.cover) {
    // Fill the displayed box first so it covers the content underneath.
    const corner = displayToContent(frame, -frame.width / 2, -frame.height / 2);
    page.drawRectangle({
      x: corner.x,
      y: corner.y,
      width: frame.width,
      height: frame.height,
      color: hexToRgb(spec.cover) ?? FALLBACK_COVER,
      rotate,
    });
  }

  // First baseline sits one font size below the box's displayed top edge.
  const baseline = displayToContent(frame, -frame.width / 2, frame.height / 2 - size);
  page.drawText(spec.text, {
    x: baseline.x,
    y: baseline.y,
    maxWidth: frame.width,
    font: StandardFonts.Helvetica,
    size,
    color: TEXT_COLOR,
    lineHeight: size * 1.25,
    rotate,
  });
}
