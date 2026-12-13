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
 * space.
 */
export function isValidPlacementRect(
  rect: unknown,
  pageContentWidth: number,
  pageContentHeight: number
): rect is PlacementRect {
  if (!rect || typeof rect !== 'object') return false;
  const r = rect as PlacementRect;
  if (![r.x, r.y, r.width, r.height].every((v) => Number.isFinite(v))) return false;
  if (r.width < 20 || r.height < 20) return false; // tiny rectangles are nonsense
  const tolerance = 2;
  return (
    r.x >= -tolerance &&
    r.y >= -tolerance &&
    r.x + r.width <= pageContentWidth + tolerance &&
    r.y + r.height <= pageContentHeight + tolerance
  );
}
