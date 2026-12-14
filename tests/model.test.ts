import { describe, expect, it } from 'vitest';
import {
  pageId,
  clampRotation,
  reorderPage,
  rotatePage,
  removePages,
  extractPages,
  splitPages,
  movePageRelative,
  includesCoverText,
} from '../src/lib/model';
import type { PlacedText } from '../src/lib/types';
import type { PageItem } from '../src/lib/types';

function makePage(index: number, rotation: 0 | 90 | 180 | 270 = 0): PageItem {
  return {
    id: `s1|${index}`,
    sourceId: 's1',
    sourceIndex: index,
    rotation,
    originalRotation: rotation,
  };
}

describe('model', () => {
  it('pageId is stable and unique', () => {
    expect(pageId('s1', 0)).toBe('s1|0');
    expect(pageId('s1', 1)).toBe('s1|1');
    expect(pageId('a', 0)).not.toBe(pageId('b', 0));
  });

  it('clampRotation normalizes values', () => {
    expect(clampRotation(0)).toBe(0);
    expect(clampRotation(90)).toBe(90);
    expect(clampRotation(180)).toBe(180);
    expect(clampRotation(270)).toBe(270);
    expect(clampRotation(360)).toBe(0);
    expect(clampRotation(450)).toBe(90);
  });

  it('reorderPage moves a page down and up, without mutating the input', () => {
    const pages = [makePage(0), makePage(1), makePage(2), makePage(3)];
    const before = pages.map((p) => p.id);

    const down = reorderPage(pages, 's1|2', 'down');
    expect(down.map((p) => p.id)).toEqual(['s1|0', 's1|1', 's1|3', 's1|2']);
    // input array untouched
    expect(pages.map((p) => p.id)).toEqual(before);

    const up = reorderPage(down, 's1|2', 'up');
    expect(up.map((p) => p.id)).toEqual(['s1|0', 's1|1', 's1|2', 's1|3']);
  });

  it('reorderPage is a no-op at boundaries and for unknown ids', () => {
    const pages = [makePage(0), makePage(1)];
    expect(reorderPage(pages, 's1|0', 'up')).toBe(pages);
    expect(reorderPage(pages, 's1|1', 'down')).toBe(pages);
    expect(reorderPage(pages, 'nope|0', 'down')).toBe(pages);
  });

  it('rotatePage rotates 90° clockwise and wraps around', () => {
    const pages = [makePage(0, 0), makePage(1, 270)];
    const rotated = rotatePage(pages, 's1|0');
    expect(rotated[0].rotation).toBe(90);
    expect(rotated[1].rotation).toBe(270); // untouched

    const wrapped = rotatePage([makePage(0, 270)], 's1|0');
    expect(wrapped[0].rotation).toBe(0);
  });

  it('removePages drops selected pages and keeps the rest', () => {
    const pages = [makePage(0), makePage(1), makePage(2), makePage(3)];
    const out = removePages(pages, new Set(['s1|1', 's1|3']));
    expect(out.map((p) => p.id)).toEqual(['s1|0', 's1|2']);
  });

  it('removePages with an empty set is a no-op', () => {
    const pages = [makePage(0), makePage(1)];
    expect(removePages(pages, new Set())).toBe(pages);
  });

  it('extractPages returns only selected pages, in order', () => {
    const pages = [makePage(0), makePage(1), makePage(2), makePage(3)];
    const out = extractPages(pages, new Set(['s1|2', 's1|0']));
    expect(out.map((p) => p.id)).toEqual(['s1|0', 's1|2']);
  });

  it('splitPages halves the list into first/second at a proper boundary', () => {
    const pages = [makePage(0), makePage(1), makePage(2), makePage(3)];
    const { first, second } = splitPages(pages, 2);
    expect(first.map((p) => p.id)).toEqual(['s1|0', 's1|1']);
    expect(second.map((p) => p.id)).toEqual(['s1|2', 's1|3']);
  });

  it('splitPages with 0 keeps the second part entire', () => {
    const pages = [makePage(0), makePage(1)];
    const { first, second } = splitPages(pages, 0);
    expect(first).toHaveLength(0);
    expect(second).toHaveLength(2);
  });
});
describe('movePageRelative', () => {
  const list = () => [makePage(0), makePage(1), makePage(2), makePage(3)];
  const ids = (pages: PageItem[]) => pages.map((p) => p.id);

  it('moves a page before another page', () => {
    expect(ids(movePageRelative(list(), 's1|3', 's1|1', 'before'))).toEqual([
      's1|0',
      's1|3',
      's1|1',
      's1|2',
    ]);
  });

  it('moves a page after another page', () => {
    expect(ids(movePageRelative(list(), 's1|0', 's1|2', 'after'))).toEqual([
      's1|1',
      's1|2',
      's1|0',
      's1|3',
    ]);
  });

  it('moves a page to the end', () => {
    expect(ids(movePageRelative(list(), 's1|0', 's1|3', 'after'))).toEqual([
      's1|1',
      's1|2',
      's1|3',
      's1|0',
    ]);
  });

  it('is a no-op for the same page or unknown ids', () => {
    const pages = list();
    expect(movePageRelative(pages, 's1|0', 's1|0', 'before')).toBe(pages);
    expect(movePageRelative(pages, 'nope', 's1|0', 'before')).toBe(pages);
    expect(movePageRelative(pages, 's1|0', 'nope', 'after')).toBe(pages);
  });

  it('does not mutate the input', () => {
    const pages = list();
    movePageRelative(pages, 's1|3', 's1|0', 'before');
    expect(ids(pages)).toEqual(['s1|0', 's1|1', 's1|2', 's1|3']);
  });
});

describe('includesCoverText', () => {
  const placed = (pid: string, cover?: string): PlacedText => ({
    id: `t-${pid}-${cover ?? 'plain'}`,
    pageId: pid,
    text: 'x',
    size: 12,
    rect: { x: 0, y: 0, width: 10, height: 10 },
    cover,
  });

  it('is true only when a cover text sits on an included page', () => {
    expect(includesCoverText([placed('s1|0', '#ffffff')], new Set(['s1|0']))).toBe(true);
    // Cover text on a page that is not part of the export does not trigger it.
    expect(includesCoverText([placed('s1|0', '#ffffff')], new Set(['s1|1']))).toBe(false);
    // Plain placed text never triggers it.
    expect(includesCoverText([placed('s1|0')], new Set(['s1|0']))).toBe(false);
    expect(includesCoverText([], new Set(['s1|0']))).toBe(false);
  });
});

