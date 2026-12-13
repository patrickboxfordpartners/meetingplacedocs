import { describe, it, expect } from 'vitest';
import {
  rectFromFractions,
  clampChipFractions,
  isValidPlacementRect,
  displayFrame,
  displayToContent,
} from '../src/lib/signature-placement';

/**
 * Pure helpers for the drag-and-drop signature placement. The viewport shape
 * mirrors what pdfjs hands us (width/height + convertToPdfPoint).
 */

function fakeViewport(W: number, H: number, map: (x: number, y: number) => [number, number]) {
  return { width: W, height: H, convertToPdfPoint: map };
}

describe('rectFromFractions', () => {
  it('maps fractions for a 0°-rotated page (origin bottom-left)', () => {
    // Rot 0: viewport 612x792, PDF = (x, H - y)
    const vp = fakeViewport(612, 792, (x, y) => [x, 792 - y]);
    const rect = rectFromFractions(vp, 0.1, 0.2, 0.4, 0.1);
    expect(rect.x).toBeCloseTo(61.2, 5);
    expect(rect.y).toBeCloseTo(792 - 0.3 * 792, 5);
    expect(rect.width).toBeCloseTo(0.4 * 612, 5);
    expect(rect.height).toBeCloseTo(0.1 * 792, 5);
  });

  it('maps fractions for a 90°-rotated page', () => {
    // Rot 90: displayed 792x612, PDF = (dy, dx) with W=792 displayed width = unrotated height 792...
    // Mirror the PoC: displayed (dx, dy) -> unrotated (dy, dx) where unrotated = 612x792.
    const vp = fakeViewport(792, 612, (dx, dy) => [dy, dx]);
    const rect = rectFromFractions(vp, 0.1, 0.1, 0.4, 0.1);
    // displayed rect: x = 0.1*792=79.2..0.5*792=396, y = 0.1*612=61.2..0.2*612=122.4
    // unrotated: x = 61.2..122.4 (height 61.2 wide 61.2...), wait — height = 0.1*612 = 61.2
    expect(rect.x).toBeCloseTo(61.2, 5);
    expect(rect.y).toBeCloseTo(79.2, 5);
    expect(rect.width).toBeCloseTo(122.4 - 61.2, 5);
    expect(rect.height).toBeCloseTo(396 - 79.2, 5);
  });

  it('maps fractions for a 180°-rotated page (mirrored axes)', () => {
    // Rot 180: displayed 612x792 (same dims), PDF = (W - dx, dy)... verify no exceptions and dims swap
    const vp = fakeViewport(612, 792, (dx, dy) => [612 - dx, dy]);
    const rect = rectFromFractions(vp, 0.1, 0.1, 0.4, 0.1);
    // dims must be preserved regardless of mirroring
    expect(rect.width).toBeCloseTo(0.4 * 612, 5);
    expect(rect.height).toBeCloseTo(0.1 * 792, 5);
    // mirrored: displayed top-left -> unrotated right side
    expect(rect.x).toBeCloseTo(612 - (0.1 + 0.4) * 612, 5);
  });

  it('maps fractions for a 270°-rotated page', () => {
    // Rot 270: displayed 792x612, PDF = (W - dx ... -> let me mirror the PoC: displayed (dx,dy) -> unrotated (H_unrot - dy?...)
    // From the PoC: page 4 top-left(10,10) -> pdf(602,782); top-right(782,10) -> pdf(602,10)
    // => unrotated = (612 - dx, 792 - dy) for W=612? (602=612-10, 782=792-10)
    const vp = fakeViewport(792, 612, (dx, dy) => [612 - dx, 792 - dy]);
    const rect = rectFromFractions(vp, 0.1, 0.1, 0.4, 0.1);
    expect(rect.width).toBeCloseTo(0.4 * 792, 5);
    expect(rect.height).toBeCloseTo(0.1 * 612, 5);
    // displayed top-left(10,10) -> bottom-right in unrotated => rect descends
    expect(rect.x).toBeCloseTo(612 - (0.1 + 0.4) * 792 - 0, 5);
  });

  it('normalizes so the rect is axis-aligned regardless of corner order', () => {
    const vp = fakeViewport(100, 100, (x, y) => [x, y]);
    const rect = rectFromFractions(vp, 0.5, 0.5, 0.3, 0.3);
    expect(rect.width).toBeCloseTo(30, 5);
    expect(rect.height).toBeCloseTo(30, 5);
    expect(rect.x).toBeCloseTo(50, 5);
    expect(rect.y).toBeCloseTo(50, 5);
  });
});

describe('clampChipFractions', () => {
  it('keeps a chip inside the page with a small margin', () => {
    const c = clampChipFractions(-0.4, -0.4, 0.4, 0.13, 0.02);
    expect(c.fx).toBeCloseTo(0.02, 5);
    expect(c.fy).toBeCloseTo(0.02, 5);
  });

  it('clamps the far edge so the chip stays inside', () => {
    const c = clampChipFractions(0.95, 0.95, 0.4, 0.13, 0.02);
    expect(c.fx).toBeCloseTo(1 - 0.4 - 0.02, 5);
    expect(c.fy).toBeCloseTo(1 - 0.13 - 0.02, 5);
  });

  it('never exceeds full-page chip size', () => {
    const c = clampChipFractions(0.5, 0.5, 2, 2, 0.02);
    expect(c.fw).toBe(1);
    expect(c.fh).toBe(1);
  });
});

describe('isValidPlacementRect', () => {
  it('accepts a normal rect inside a page', () => {
    expect(isValidPlacementRect({ x: 10, y: 10, width: 200, height: 100 }, 612, 792)).toBe(true);
  });

  it('rejects non-finite rects', () => {
    expect(isValidPlacementRect({ x: NaN, y: 0, width: 100, height: 50 }, 612, 792)).toBe(false);
    expect(isValidPlacementRect({ x: 0, y: 0, width: Infinity, height: 50 }, 612, 792)).toBe(false);
  });

  it('rejects degenerate and tiny rects', () => {
    expect(isValidPlacementRect({ x: 0, y: 0, width: 0, height: 50 }, 612, 792)).toBe(false);
    expect(isValidPlacementRect({ x: 0, y: 0, width: 10, height: 10 }, 612, 792)).toBe(false);
  });

  it('rejects rects poking past the page edge', () => {
    expect(isValidPlacementRect({ x: -5, y: 0, width: 100, height: 50 }, 612, 792)).toBe(false);
    expect(isValidPlacementRect({ x: 0, y: 800, width: 100, height: 50 }, 612, 792)).toBe(false);
  });

  it('accepts edge-touching rects within tolerance', () => {
    expect(isValidPlacementRect({ x: 0, y: 0, width: 612, height: 792 }, 612, 792)).toBe(true);
  });
  it('measures the page from its lower-left corner when that is not the origin', () => {
    // A 400x600 crop box whose lower-left corner sits at (100, 100).
    expect(isValidPlacementRect({ x: 380, y: 600, width: 110, height: 90 }, 400, 600, 100, 100)).toBe(true);
    expect(isValidPlacementRect({ x: 10, y: 10, width: 80, height: 80 }, 400, 600, 100, 100)).toBe(false);
  });
});

describe('displayFrame', () => {
  const rect = { x: 100, y: 200, width: 60, height: 240 };

  it('keeps the rect as it is on an unrotated page', () => {
    expect(displayFrame(rect, 0)).toEqual({ cx: 130, cy: 320, width: 60, height: 240, angle: 0 });
  });

  it('swaps the displayed width and height on quarter turns', () => {
    expect(displayFrame(rect, 90)).toMatchObject({ width: 240, height: 60, angle: 90 });
    expect(displayFrame(rect, 270)).toMatchObject({ width: 240, height: 60, angle: 270 });
    expect(displayFrame(rect, 180)).toMatchObject({ width: 60, height: 240, angle: 180 });
  });

  it('normalizes rotations outside 0..270', () => {
    expect(displayFrame(rect, 450).angle).toBe(90);
    expect(displayFrame(rect, -90).angle).toBe(270);
  });
});

describe('displayToContent', () => {
  const rect = { x: 100, y: 200, width: 60, height: 240 };
  // "Below the frame" as the viewer sees it, per page rotation.
  const below = (rotation: number) => {
    const frame = displayFrame(rect, rotation);
    return displayToContent(frame, 0, -frame.height / 2 - 10);
  };

  it('puts a point under the frame at lower y on an unrotated page', () => {
    expect(below(0)).toEqual({ x: 130, y: 190 });
  });

  it('puts it to the right in content space on a 90° page', () => {
    // A 90° page is shown turned clockwise: content +x points down on screen.
    expect(below(90)).toEqual({ x: 170, y: 320 });
  });

  it('puts it above in content space on a 180° page', () => {
    expect(below(180)).toEqual({ x: 130, y: 450 });
  });

  it('puts it to the left in content space on a 270° page', () => {
    expect(below(270)).toEqual({ x: 90, y: 320 });
  });

  it('maps the displayed left edge onto the matching content edge', () => {
    const frame = displayFrame(rect, 90);
    // Displayed left = content bottom on a 90° page.
    expect(displayToContent(frame, -frame.width / 2, 0)).toEqual({ x: 130, y: 200 });
  });
});
