import { describe, expect, it } from 'vitest';
import { PDF } from '@libpdf/core';
import { buildPdf } from '../src/lib/builder';
import { pageId } from '../src/lib/model';
import type { PageItem, Rotation, SourceDoc } from '../src/lib/types';

let counter = 0;

async function makeSource(rotations: Rotation[]): Promise<SourceDoc> {
  counter += 1;
  const pdf = PDF.create();
  for (const rotation of rotations) {
    const page = pdf.addPage({ width: 612, height: 792 });
    if (rotation) page.setRotation(rotation);
  }
  return {
    // Unique per fixture: the builder caches loaded documents by source id.
    id: `t${counter}`,
    name: 'text.pdf',
    bytes: await pdf.save(),
    pageCount: rotations.length,
    pageRotations: rotations,
  };
}

function item(source: SourceDoc, sourceIndex: number, rotation: Rotation): PageItem {
  return {
    id: pageId(source.id, sourceIndex),
    sourceId: source.id,
    sourceIndex,
    rotation,
    originalRotation: rotation,
  };
}

describe('buildPdf with placed text', () => {
  it('draws text that can be extracted from the output page', async () => {
    const source = await makeSource([0]);
    const { bytes } = await buildPdf([source], [item(source, 0, 0)], {
      texts: [
        {
          id: 'x1',
          pageId: pageId(source.id, 0),
          text: 'Hello placed text',
          size: 18,
          rect: { x: 50, y: 600, width: 300, height: 60 },
        },
      ],
    });
    const page = (await PDF.load(bytes)).getPage(0);
    expect(page?.extractText().text).toContain('Hello placed text');
  });

  it('draws text on rotated pages and skips pages not in the output', async () => {
    const source = await makeSource([90, 0]);
    const { bytes } = await buildPdf([source], [item(source, 0, 90), item(source, 1, 0)], {
      texts: [
        {
          id: 'x1',
          pageId: pageId(source.id, 0),
          text: 'rotated words here',
          size: 16,
          rect: { x: 100, y: 100, width: 200, height: 300 },
        },
        {
          id: 'x2',
          pageId: pageId(source.id, 1),
          text: 'upright words here',
          size: 16,
          rect: { x: 100, y: 500, width: 300, height: 80 },
        },
        {
          id: 'x3',
          pageId: 's999|0', // page that does not exist in the output
          text: 'should be skipped',
          size: 16,
          rect: { x: 0, y: 0, width: 100, height: 40 },
        },
      ],
    });
    const reloaded = await PDF.load(bytes);
    // Rotated text extracts in reverse reading order; compare whitespace-free.
    const compact = (s: string) => s.replace(/\s+/g, '');
    const reversed = (s: string) => [...s].reverse().join('');
    const rotatedText = compact(reloaded.getPage(0)?.extractText().text ?? '');
    expect(
      rotatedText.includes('rotatedwordshere') || rotatedText.includes(reversed('rotatedwordshere'))
    ).toBe(true);
    expect(reloaded.getPage(1)?.extractText().text).toContain('upright words here');
    expect(rotatedText).not.toContain('shouldbeskipped');
  });
});
