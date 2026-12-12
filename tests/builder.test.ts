import { describe, expect, it } from 'vitest';
import { PDF } from '@libpdf/core';
import { buildPdf, loadSource } from '../src/lib/builder';
import { pageId } from '../src/lib/model';
import type { PageItem, SourceDoc, Rotation } from '../src/lib/types';

let fixtureCounter = 0;

async function makeFixture(pageCount: number, rotations: Rotation[] = []): Promise<SourceDoc> {
  fixtureCounter += 1;
  const id = `fixture-${fixtureCounter}`;
  const pdf = PDF.create();
  for (let i = 0; i < pageCount; i++) {
    const page = pdf.addPage({ width: 612, height: 800 });
    const r = rotations[i];
    if (r) page.setRotation(r);
  }
  const bytes = await pdf.save();
  return {
    id,
    name: `fixture-${fixtureCounter}.pdf`,
    bytes,
    pageCount,
    pageRotations: Array.from({ length: pageCount }, (_, i) => rotations[i] ?? 0),
  };
}

function makeItem(source: SourceDoc, sourceIndex: number, rotation: Rotation = 0): PageItem {
  return {
    id: pageId(source.id, sourceIndex),
    sourceId: source.id,
    sourceIndex,
    rotation,
    originalRotation: rotation,
  };
}

describe('builder', () => {
  it('builds a final PDF with the ordered pages and absolute rotations', async () => {
    const source = await makeFixture(3, [0, 90, 0]);
    const ordered = [
      makeItem(source, 0, 0),
      makeItem(source, 1, 270), // rotated further from the original 90
      makeItem(source, 2, 0),
    ];
    const { bytes, pageCount } = await buildPdf([source], ordered);
    expect(pageCount).toBe(3);

    const reloaded = await PDF.load(bytes);
    expect(reloaded.getPageCount()).toBe(3);
    expect(reloaded.getPages().map((p) => p.rotation)).toEqual([0, 270, 0]);
  });

  it('merges pages from two sources in the chosen order', async () => {
    const sourceA = await makeFixture(2, [0, 90]);
    const sourceB = await makeFixture(2, [0, 0]);

    const ordered: PageItem[] = [
      makeItem(sourceA, 0, 0),
      makeItem(sourceB, 0, 0),
      makeItem(sourceA, 1, 180), // original 90, user rotates to 180
      makeItem(sourceB, 1, 0),
    ];

    const { bytes, pageCount } = await buildPdf([sourceA, sourceB], ordered);
    expect(pageCount).toBe(4);

    const reloaded = await PDF.load(bytes);
    expect(reloaded.getPageCount()).toBe(4);
    expect(reloaded.getPages().map((p) => p.rotation)).toEqual([0, 0, 180, 0]);
  });

  it('extracts only the selected pages, preserving overall order', async () => {
    const source = await makeFixture(4);
    const ordered = [makeItem(source, 1), makeItem(source, 3)];
    const { bytes, pageCount } = await buildPdf([source], ordered);
    expect(pageCount).toBe(2);

    const reloaded = await PDF.load(bytes);
    expect(reloaded.getPageCount()).toBe(2);
  });

  it('split produces two separate PDFs with the boundary held', async () => {
    const source = await makeFixture(4);
    const first = await buildPdf([source], [makeItem(source, 0), makeItem(source, 1)]);
    const second = await buildPdf([source], [makeItem(source, 2), makeItem(source, 3)]);
    expect(first.pageCount).toBe(2);
    expect(second.pageCount).toBe(2);

    const firstLoaded = await PDF.load(first.bytes);
    const secondLoaded = await PDF.load(second.bytes);
    expect(firstLoaded.getPageCount()).toBe(2);
    expect(secondLoaded.getPageCount()).toBe(2);
  });

  it('refuses to build an empty page list', async () => {
    const source = await makeFixture(2);
    await expect(buildPdf([source], [])).rejects.toThrow(/empty/i);
  });

  it('rejects corrupt input with a user-readable error', async () => {
    const junk = new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    await expect(loadSource('junk.pdf', junk)).rejects.toThrow(/could not open/i);
  });

  it('rejects encrypted documents with a user-readable error', async () => {
    const enc = PDF.create();
    enc.addPage({ width: 612, height: 800 });
    enc.setProtection({ userPassword: 'secret' });
    const bytes = await enc.save();

    await expect(loadSource('protected.pdf', bytes)).rejects.toThrow(/encrypted/i);
  });

  it('rejects a file with no pages', async () => {
    const pdf = PDF.create();
    const bytes = await pdf.save();
    await expect(loadSource('empty.pdf', bytes)).rejects.toThrow(/no pages/i);
  });
});
