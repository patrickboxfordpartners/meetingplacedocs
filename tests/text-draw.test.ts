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

describe('visual replacement (cover + text)', () => {
  async function makeBoilerplateSource(rotation: Rotation): Promise<SourceDoc> {
    counter += 1;
    const pdf = PDF.create();
    const page = pdf.addPage({ width: 612, height: 792 });
    page.drawText('BOILERPLATE-123', { x: 50, y: 700, size: 12 });
    if (rotation) page.setRotation(rotation);
    return {
      id: `t${counter}`,
      name: 'boiler.pdf',
      bytes: await pdf.save(),
      pageCount: 1,
      pageRotations: [rotation],
    };
  }

  it('covers the original visually but leaves it extractable (NOT redaction)', async () => {
    const source = await makeBoilerplateSource(0);
    const { bytes } = await buildPdf([source], [item(source, 0, 0)], {
      texts: [
        {
          id: 'x1',
          pageId: pageId(source.id, 0),
          text: 'Meeting Place',
          size: 14,
          rect: { x: 40, y: 690, width: 300, height: 30 },
          cover: '#ffffff',
        },
      ],
    });
    const text = (await PDF.load(bytes)).getPage(0)?.extractText().text ?? '';
    // The replacement text is drawn...
    expect(text).toContain('Meeting Place');
    // ...and the covered original stays in the content stream: this is a
    // visual cover, not redaction. This assertion documents that contract.
    expect(text).toContain('BOILERPLATE-123');
  });

  it('draws cover and replacement text on a rotated page', async () => {
    const source = await makeBoilerplateSource(90);
    const { bytes } = await buildPdf([source], [item(source, 0, 90)], {
      texts: [
        {
          id: 'x1',
          pageId: pageId(source.id, 0),
          text: 'rotated cover here',
          size: 14,
          rect: { x: 40, y: 690, width: 300, height: 30 },
          cover: '#000000',
        },
      ],
    });
    const page = (await PDF.load(bytes)).getPage(0);
    const raw = page?.extractText().text ?? '';
    // Text drawn with a rotate transform extracts in a scrambled order;
    // assert on character content instead of sequence.
    const counts = (s: string) => {
      const m = new Map<string, number>();
      for (const ch of s.replace(/\s+/g, '')) m.set(ch, (m.get(ch) ?? 0) + 1);
      return m;
    };
    const containsChars = (haystack: string, needle: string) => {
      const h = counts(haystack);
      for (const [ch, n] of counts(needle)) {
        if ((h.get(ch) ?? 0) < n) return false;
      }
      return true;
    };
    expect(containsChars(raw, 'rotated cover here')).toBe(true);
    expect(raw).toContain('BOILERPLATE-123');
  });
});
