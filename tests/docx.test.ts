import { describe, expect, it } from 'vitest';
import { convertedName, findCutRow, isDocName, isDocxName } from '../src/lib/docx';

describe('docx name helpers', () => {
  it('detects .docx and legacy .doc names', () => {
    expect(isDocxName('contract.docx')).toBe(true);
    expect(isDocxName('CONTRACT.DOCX')).toBe(true);
    expect(isDocxName('contract.doc')).toBe(false);
    expect(isDocxName('contract.pdf')).toBe(false);
    expect(isDocName('contract.doc')).toBe(true);
    expect(isDocName('contract.docx')).toBe(false);
  });

  it('builds a converted display name', () => {
    expect(convertedName('Master Services Agreement.docx')).toBe('Master Services Agreement (converted)');
    expect(convertedName('notes.DOCX')).toBe('notes (converted)');
  });
});

describe('findCutRow', () => {
  const WIDTH = 8;

  function makeBuffer(height: number, darkRows: number[] = []): Uint8ClampedArray {
    const data = new Uint8ClampedArray(WIDTH * height * 4).fill(255);
    for (const y of darkRows) {
      for (let x = 0; x < WIDTH; x++) {
        const i = (y * WIDTH + x) * 4;
        data[i] = data[i + 1] = data[i + 2] = 20;
      }
    }
    return data;
  }

  it('returns the ideal row when it is already white', () => {
    const data = makeBuffer(300);
    expect(findCutRow(data, WIDTH, 200, 100)).toBe(200);
  });

  it('nudges upward to the nearest white row past a dark one', () => {
    // Dark rows at 195-205 (a line of text straddling the ideal cut).
    const dark = Array.from({ length: 11 }, (_, i) => 195 + i);
    const data = makeBuffer(300, dark);
    expect(findCutRow(data, WIDTH, 200, 100)).toBe(194);
  });

  it('gives up and cuts at the ideal row when no white row is in range', () => {
    // Entire scan window is dark (e.g. a full-page image).
    const dark = Array.from({ length: 300 }, (_, i) => i);
    const data = makeBuffer(300, dark);
    expect(findCutRow(data, WIDTH, 200, 100)).toBe(200);
  });

  it('never cuts above the scan window', () => {
    // White row exists at row 10, far above the window: it must not be chosen.
    const dark = Array.from({ length: 290 }, (_, i) => 10 + i);
    const data = makeBuffer(300, dark);
    expect(findCutRow(data, WIDTH, 200, 100)).toBe(200);
  });
});
