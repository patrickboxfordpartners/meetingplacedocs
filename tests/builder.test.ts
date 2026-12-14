import { describe, expect, it } from 'vitest';
import { randomBytes } from 'node:crypto';
import { crc32, deflateSync } from 'node:zlib';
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

/** An incompressible RGB PNG, so a duplicated copy shows up in the file size. */
function noisePng(width: number, height: number): Uint8Array {
  const chunk = (type: string, data: Buffer): Buffer => {
    const length = Buffer.alloc(4);
    length.writeUInt32BE(data.length, 0);
    const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(body) >>> 0, 0);
    return Buffer.concat([length, body, crc]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8; // bit depth
  header[9] = 2; // color type RGB
  const rows: Buffer[] = [];
  for (let y = 0; y < height; y++) rows.push(Buffer.from([0]), randomBytes(width * 3));
  return new Uint8Array(
    Buffer.concat([
      Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
      chunk('IHDR', header),
      chunk('IDAT', deflateSync(Buffer.concat(rows))),
      chunk('IEND', Buffer.alloc(0)),
    ])
  );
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
  it('keeps the chosen order when pages from two sources are interleaved', async () => {
    // Each page gets its own width, so the output order can be read back.
    const sized = async (widths: number[]): Promise<SourceDoc> => {
      const source = await makeFixture(widths.length);
      const pdf = PDF.create();
      for (const width of widths) pdf.addPage({ width, height: 800 });
      return { ...source, bytes: await pdf.save() };
    };
    const a = await sized([101, 102, 103]);
    const b = await sized([201, 202]);

    const ordered = [makeItem(b, 1), makeItem(a, 2), makeItem(a, 0, 90), makeItem(b, 0), makeItem(a, 1)];
    const { bytes } = await buildPdf([a, b], ordered);

    const pages = (await PDF.load(bytes)).getPages();
    expect(pages.map((p) => p.getMediaBox().width)).toEqual([202, 103, 101, 201, 102]);
    expect(pages.map((p) => p.rotation)).toEqual([0, 0, 90, 0, 0]);
  });

  it('does not duplicate a resource shared by every page', async () => {
    const pageCount = 12;
    const pdf = PDF.create();
    const image = pdf.embedPng(noisePng(64, 64));
    for (let i = 0; i < pageCount; i++) {
      pdf.addPage({ width: 612, height: 800 }).drawImage(image, { x: 50, y: 50, width: 200, height: 200 });
    }
    const source: SourceDoc = {
      ...(await makeFixture(pageCount)),
      bytes: await pdf.save(),
    };

    const ordered = Array.from({ length: pageCount }, (_, i) => makeItem(source, i));
    const { bytes } = await buildPdf([source], ordered);

    // One copy of the image, not one per page.
    expect(bytes.byteLength).toBeLessThan(source.bytes.byteLength * 2);
  });
});
