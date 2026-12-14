/**
 * Signature placement helpers.
 *
 * The user drags a signature chip onto a rendered page. Fractions of the
 * displayed page (top-left origin, 0..1) must become a rectangle in the
 * page's unrotated, PDF-points space so the signature is drawn exactly
 * where the user picked it — whatever the page rotation (0/90/180/270).
 *
 * pdfjs's viewport knows how to invert that mapping, so we ask it — never
 * hand-roll rotation math.
 */

export interface PlacementRect {
  /** Left edge, in unrotated content space (points) */
  x: number;
  /** Bottom edge (origin: bottom-left), in unrotated content space (points) */
  y: number;
  /** Width in points */
  width: number;
  /** Height in points */
  height: number;
}

export interface ViewportLike {
  width: number;
  height: number;
  convertToPdfPoint: (x: number, y: number) => [number, number];
}

/**
 * Convert a rectangle given as fractions of the displayed page to absolute
 * unrotated-content-space points. The two opposite corners are converted
 * through the viewport and normalized, so the result is an axis-aligned
 * rect regardless of how the page is rotated.
 */
export function rectFromFractions(
  viewport: ViewportLike,
  fx: number,
  fy: number,
  fw: number,
  fh: number
): PlacementRect {
  const [ax, ay] = viewport.convertToPdfPoint(fx * viewport.width, fy * viewport.height);
  const [bx, by] = viewport.convertToPdfPoint(
    (fx + fw) * viewport.width,
    (fy + fh) * viewport.height
  );
  return {
    x: Math.min(ax, bx),
    y: Math.min(ay, by),
    width: Math.abs(bx - ax),
    height: Math.abs(by - ay),
  };
}

/** Clamp a chip's fractions so it stays inside the page with a small margin. */
export function clampChipFractions(
  fx: number,
  fy: number,
  fw: number,
  fh: number,
  margin = 0.02
): { fx: number; fy: number; fw: number; fh: number } {
  const safeFw = Math.min(Math.max(fw, 0.05), 1);
  const safeFh = Math.min(Math.max(fh, 0.05), 1);
  const maxFx = 1 - safeFw - margin;
  const maxFy = 1 - safeFh - margin;
  return {
    fx: Math.min(Math.max(fx, margin), maxFx),
    fy: Math.min(Math.max(fy, margin), maxFy),
    fw: safeFw,
    fh: safeFh,
  };
}

/**
 * Validate that a placement rect is finite, non-degenerate, and fully
 * inside the page's unrotated content area (with a small tolerance for
 * sub-pixel rounding at the edges).
 *
 * Page dims here are the unrotated content dimensions (CropBox/MediaBox),
 * NOT the rotation-adjusted displayed dimensions — the rect is in content
 * space. `originX`/`originY` are the box's lower-left corner, which is not
 * (0, 0) on every PDF.
 */
export function isValidPlacementRect(
  rect: unknown,
  pageContentWidth: number,
  pageContentHeight: number,
  originX = 0,
  originY = 0
): rect is PlacementRect {
  if (!rect || typeof rect !== 'object') return false;
  const r = rect as PlacementRect;
  if (![r.x, r.y, r.width, r.height].every((v) => Number.isFinite(v))) return false;
  if (r.width < 20 || r.height < 20) return false; // tiny rectangles are nonsense
  const tolerance = 2;
  return (
    r.x >= originX - tolerance &&
    r.y >= originY - tolerance &&
    r.x + r.width <= originX + pageContentWidth + tolerance &&
    r.y + r.height <= originY + pageContentHeight + tolerance
  );
}

/** A placement rect described the way the viewer sees it on a rotated page. */
export interface DisplayFrame {
  /** Center of the rect, in content space (points) */
  cx: number;
  cy: number;
  /** Size as displayed — width and height swap on 90°/270° pages */
  width: number;
  height: number;
  /**
   * Counter-clockwise angle that makes content read upright on screen. A
   * page with /Rotate r is shown turned r° clockwise, so upright content
   * has to be drawn turned r° the other way.
   */
  angle: 0 | 90 | 180 | 270;
}

export function displayFrame(rect: PlacementRect, pageRotation: number): DisplayFrame {
  const angle = ((((Math.round(pageRotation / 90) * 90) % 360) + 360) % 360) as DisplayFrame['angle'];
  const swapped = angle === 90 || angle === 270;
  return {
    cx: rect.x + rect.width / 2,
    cy: rect.y + rect.height / 2,
    width: swapped ? rect.height : rect.width,
    height: swapped ? rect.width : rect.height,
    angle,
  };
}

/**
 * Content-space point for an offset from the frame's center measured as the
 * viewer sees it: `dx` to the right, `dy` upwards.
 */
export function displayToContent(frame: DisplayFrame, dx: number, dy: number): { x: number; y: number } {
  const cos = frame.angle === 0 ? 1 : frame.angle === 180 ? -1 : 0;
  const sin = frame.angle === 90 ? 1 : frame.angle === 270 ? -1 : 0;
  return {
    x: frame.cx + dx * cos - dy * sin,
    y: frame.cy + dx * sin + dy * cos,
  };
}
