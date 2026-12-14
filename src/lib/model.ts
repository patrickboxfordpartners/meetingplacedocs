import type { PageItem, PlacedText, Rotation } from './types';

/** Stable id for a (source, page) pair. */
export const pageId = (sourceId: string, sourceIndex: number): string =>
  `${sourceId}|${sourceIndex}`;

export const clampRotation = (value: number): Rotation => {
  const n = ((value % 360) + 360) % 360;
  if (n === 0 || n === 90 || n === 180 || n === 270) return n;
  // Any other value (e.g. 45-degree source rotation) rounds to the nearest 90°.
  const nearest = Math.round(n / 90) * 90;
  const resolved = ((nearest % 360) + 360) % 360;
  return resolved as Rotation;
};

/**
 * Move a page by one position. Returns the input array (same reference) when the
 * move is a no-op at the boundary, otherwise a new array. Input is never mutated.
 */
export function reorderPage(
  pages: PageItem[],
  id: string,
  direction: 'up' | 'down'
): PageItem[] {
  const from = pages.findIndex((p) => p.id === id);
  if (from < 0) return pages;
  const to = direction === 'up' ? from - 1 : from + 1;
  if (to < 0 || to >= pages.length) return pages;
  const next = pages.slice();
  const [item] = next.splice(from, 1);
  next.splice(to, 0, item);
  return next;
}

/**
 * Move a page to just before or after another page. Returns the input array
 * when the move is a no-op. Input is never mutated.
 */
export function movePageRelative(
  pages: PageItem[],
  id: string,
  targetId: string,
  place: 'before' | 'after'
): PageItem[] {
  const from = pages.findIndex((p) => p.id === id);
  const to = pages.findIndex((p) => p.id === targetId);
  if (from < 0 || to < 0 || from === to) return pages;
  const next = pages.slice();
  const [item] = next.splice(from, 1);
  let insert = next.findIndex((p) => p.id === targetId);
  if (place === 'after') insert += 1;
  next.splice(insert, 0, item);
  return next;
}

/** Rotate a page 90° clockwise. */
export function rotatePage(pages: PageItem[], id: string): PageItem[] {
  return pages.map((p) =>
    p.id === id ? { ...p, rotation: ((p.rotation + 90) % 360) as Rotation } : p
  );
}

/** Remove pages by id. Returns a new array; input is not mutated. */
export function removePages(pages: PageItem[], ids: Set<string>): PageItem[] {
  if (ids.size === 0) return pages;
  return pages.filter((p) => !ids.has(p.id));
}

/** Return the pages selected by id, preserving overall order. */
export function extractPages(pages: PageItem[], ids: Set<string>): PageItem[] {
  return pages.filter((p) => ids.has(p.id));
}

/**
 * Split the page list after `splitAfterCount` pages (1-based boundary: `first`
 * holds the first `splitAfterCount` pages, `second` the remainder). Neither part
 * is mutated.
 */
export function splitPages(
  pages: PageItem[],
  splitAfterCount: number
): { first: PageItem[]; second: PageItem[] } {
  const n = Math.max(0, Math.min(splitAfterCount, pages.length));
  return { first: pages.slice(0, n), second: pages.slice(n) };
}

/**
 * True when any placed cover (visual replacement) text sits on one of the
 * given pages — those exports must show the not-redaction warning first.
 */
export function includesCoverText(texts: PlacedText[], pageIds: Set<string>): boolean {
  return texts.some((t) => t.cover !== undefined && pageIds.has(t.pageId));
}
