import { describe, expect, it } from 'vitest';
import { PDF } from '@libpdf/core';
import { executePdfTask } from '../src/lib/pdf-task';
import { LIMITS } from '../src/lib/limits';
import type { SourceDoc } from '../src/lib/types';

async function fixture() {
  const pdf = PDF.create();
  pdf.addPage({ width: 612, height: 792 });
  const bytes = await pdf.save();
  const source: SourceDoc = { id: 'resource-fixture', name: 'fixture.pdf', bytes, pageCount: 1, pageRotations: [0] };
  const pages = [{ id: 'page', sourceId: source.id, sourceIndex: 0, rotation: 0 as const, originalRotation: 0 as const }];
  return { bytes, source, pages };
}

describe('PDF worker tasks', () => {
  it('loads real PDF metadata and rejects a page count over the configured cap', async () => {
    const { bytes } = await fixture();
    await expect(executePdfTask({ kind: 'load', name: 'fixture.pdf', bytes, limits: LIMITS }))
      .resolves.toMatchObject({ pageCount: 1, pageRotations: [0] });
    await expect(executePdfTask({ kind: 'load', name: 'fixture.pdf', bytes, limits: { ...LIMITS, maxTotalPages: 0 } }))
      .rejects.toThrow(/page-count limit/);
  });

  it('builds a real PDF without changing input bytes and rejects oversized output', async () => {
    const { source, pages } = await fixture();
    const original = source.bytes.slice();
    const result = await executePdfTask({ kind: 'build', sources: [source], pages, limits: LIMITS });
    expect((await PDF.load(result.bytes)).getPageCount()).toBe(1);
    expect(source.bytes).toEqual(original);
    await expect(executePdfTask({
      kind: 'build', sources: [source], pages, limits: { ...LIMITS, maxOutputBytes: 1 },
    })).rejects.toThrow(/output-size limit/);
  });
});
