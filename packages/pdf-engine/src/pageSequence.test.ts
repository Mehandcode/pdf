import { describe, expect, it } from 'vitest';
import type { Annotation, DocObject, PageRef } from '@pdfsuite/shared';
import {
  deletePages,
  duplicatePages,
  insertMerged,
  movePage,
  multiMove,
  rotatePages,
  type SequenceState,
} from './pageSequence';

const DOC = '11111111-1111-4111-8111-111111111111';

function pageRef(sourcePageIndex: number, rotation: 0 | 90 | 180 | 270 = 0): PageRef {
  return {
    id: `page-${sourcePageIndex}-${rotation}-${Math.random().toString(36).slice(2)}`,
    documentId: DOC,
    sourcePageIndex,
    rotation,
  };
}

let annCounter = 0;
function annotation(page: number): Annotation {
  annCounter += 1;
  return {
    id: `ann-${annCounter}`,
    page,
    author: 'Tester',
    timestamp: '2026-01-01T00:00:00.000Z',
    tool: 'pen',
    pointsOrBounds: { type: 'points', points: [{ x: 0, y: 0 }, { x: 1, y: 1 }] },
    color: '#000000',
    thickness: 2,
    opacity: 1,
    content: null,
  };
}

function makeState(pageCount: number, annotationsPerPage: number[]): SequenceState {
  const pages = Array.from({ length: pageCount }, (_, i) => pageRef(i));
  const annotations: Annotation[] = [];
  annotationsPerPage.forEach((page) => annotations.push(annotation(page)));
  return { pages, annotations };
}

describe('movePage', () => {
  it('moves a page and shifts annotations on pages between from and to by 1', () => {
    // 5 pages [0,1,2,3,4], one annotation on each of pages 1,2,3,4
    const s = makeState(5, [1, 2, 3, 4]);
    const result = movePage(s, 1, 4); // move page-index1 to gap-before-old-index4
    // adjustedTo = 4-1=3; order after removing idx1: [0,2,3,4]; insert 1 at pos3: [0,2,3,1,4]
    expect(result.pages.map((p) => p.sourcePageIndex)).toEqual([0, 2, 3, 1, 4]);
    // annotation originally on old-page1 now lives at new position of old-page1 = index3
    const byOldPage = new Map(s.annotations.map((a) => [a.id, a.page]));
    for (const a of result.annotations) {
      const oldPage = byOldPage.get(a.id)!;
      const oldRefIdx = oldPage; // old page index == old array index in this fixture
      const expectedNewIdx = result.pages.findIndex((p) => p.sourcePageIndex === oldRefIdx);
      expect(a.page).toBe(expectedNewIdx);
    }
  });

  it('preserves annotation identity (same object reference) when its page does not move index', () => {
    const s = makeState(3, [0]);
    const result = movePage(s, 1, 2); // page0's index untouched by moving page1
    expect(result.annotations[0]).toBe(s.annotations[0]);
  });
});

describe('multiMove', () => {
  it('preserves relative order of the moved block and its annotations', () => {
    const s = makeState(6, [0, 1, 2, 3, 4, 5]);
    const result = multiMove(s, [1, 3, 5], 0); // move pages 1,3,5 to the front
    expect(result.pages.map((p) => p.sourcePageIndex)).toEqual([1, 3, 5, 0, 2, 4]);
    const pageOfAnnotation = (oldPage: number) => {
      const a = result.annotations.find((x) => s.annotations.find((o) => o.id === x.id)?.page === oldPage);
      return a?.page;
    };
    expect(pageOfAnnotation(1)).toBe(0);
    expect(pageOfAnnotation(3)).toBe(1);
    expect(pageOfAnnotation(5)).toBe(2);
    expect(pageOfAnnotation(0)).toBe(3);
    expect(pageOfAnnotation(2)).toBe(4);
    expect(pageOfAnnotation(4)).toBe(5);
  });

  it('dedupes and sorts unordered indices defensively', () => {
    const s = makeState(4, []);
    const result = multiMove(s, [2, 0, 2], 4);
    expect(result.pages.map((p) => p.sourcePageIndex)).toEqual([1, 3, 0, 2]);
  });
});

describe('rotatePages', () => {
  it('is an annotation no-op: annotations pass through unchanged by reference', () => {
    const s = makeState(3, [0, 1, 2]);
    const result = rotatePages(s, [1], 90);
    expect(result.annotations).toEqual(s.annotations);
    for (let i = 0; i < s.annotations.length; i++) {
      expect(result.annotations[i]).toBe(s.annotations[i]);
    }
  });

  it('applies delta additively mod 360 only to the targeted indices', () => {
    const s = makeState(3, []);
    const result = rotatePages(s, [1], 270);
    expect(result.pages.map((p) => p.rotation)).toEqual([0, 270, 0]);
    const twice = rotatePages(result, [1], 180);
    expect(twice.pages[1].rotation).toBe(90); // (270+180) % 360
  });
});

describe('duplicatePages', () => {
  it('inserts a copy immediately after the source with a new PageRef id', () => {
    const s = makeState(3, []);
    const result = duplicatePages(s, [1]);
    expect(result.pages.map((p) => p.sourcePageIndex)).toEqual([0, 1, 1, 2]);
    expect(result.pages[2].id).not.toBe(s.pages[1].id);
  });

  it('deep-copies annotations with fresh ids landing on the duplicate index, keeping originals in place', () => {
    const s = makeState(3, [1]);
    const result = duplicatePages(s, [1]);
    // original annotation stays on the moved (now index1) page
    const original = result.annotations.find((a) => a.id === s.annotations[0].id);
    expect(original?.page).toBe(1);
    // a fresh-id copy lands on the duplicate's index (2)
    const copy = result.annotations.find((a) => a.id !== s.annotations[0].id);
    expect(copy?.page).toBe(2);
    expect(copy?.timestamp).toBe(s.annotations[0].timestamp); // copies keep original timestamp
    expect(copy?.author).toBe(s.annotations[0].author);
  });
});

describe('deletePages', () => {
  it('drops exactly the deleted pages annotations and shifts the rest', () => {
    const s = makeState(4, [0, 1, 2, 3]);
    const result = deletePages(s, [1]);
    expect(result.pages.map((p) => p.sourcePageIndex)).toEqual([0, 2, 3]);
    expect(result.annotations).toHaveLength(3);
    expect(result.annotations.some((a) => a.id === s.annotations[1].id)).toBe(false);
    const page0Ann = result.annotations.find((a) => a.id === s.annotations[0].id);
    const page2Ann = result.annotations.find((a) => a.id === s.annotations[2].id);
    const page3Ann = result.annotations.find((a) => a.id === s.annotations[3].id);
    expect(page0Ann?.page).toBe(0);
    expect(page2Ann?.page).toBe(1);
    expect(page3Ann?.page).toBe(2);
  });

  it('throws when deleting would leave zero pages', () => {
    const s = makeState(2, []);
    expect(() => deletePages(s, [0, 1])).toThrow();
  });
});

describe('insertMerged', () => {
  it('shifts annotations on pages >= at by srcIdxs.length', () => {
    const s = makeState(3, [0, 1, 2]);
    const result = insertMerged(s, 1, 'doc-2', [5, 6]);
    expect(result.pages.map((p) => `${p.documentId === s.pages[0].documentId ? 'A' : 'B'}${p.sourcePageIndex}`)).toEqual([
      'A0',
      'B5',
      'B6',
      'A1',
      'A2',
    ]);
    const page0Ann = result.annotations.find((a) => a.id === s.annotations[0].id);
    const page1Ann = result.annotations.find((a) => a.id === s.annotations[1].id);
    const page2Ann = result.annotations.find((a) => a.id === s.annotations[2].id);
    expect(page0Ann?.page).toBe(0); // untouched (< at)
    expect(page1Ann?.page).toBe(3); // shifted by 2
    expect(page2Ann?.page).toBe(4);
  });

  it('new PageRefs use rotation 0 and fresh ids', () => {
    const s = makeState(1, []);
    const result = insertMerged(s, 0, 'doc-2', [7]);
    expect(result.pages[0].rotation).toBe(0);
    expect(result.pages[0].sourcePageIndex).toBe(7);
    expect(result.pages[0].documentId).toBe('doc-2');
  });
});

let objCounter = 0;
function imageObject(page: number): DocObject {
  objCounter += 1;
  return {
    id: `obj-${objCounter}`,
    type: 'image',
    page,
    bounds: { x: 0, y: 0, width: 10, height: 10 },
    rotation: 0,
    opacity: 1,
    asset: {
      assetId: '22222222-2222-4222-8222-222222222222',
      sha256: 'x',
      mime: 'image/png',
      naturalWidth: 10,
      naturalHeight: 10,
    },
  };
}

describe('pageSequence object.page remap (WS2)', () => {
  const state = (): SequenceState => ({
    pages: [pageRef(0), pageRef(1), pageRef(2)],
    annotations: [],
    objects: [imageObject(0), imageObject(2)],
  });

  it('remaps object.page when pages move', () => {
    const next = movePage(state(), 0, 3); // page 0 -> end; old 2 -> index 1, old 0 -> index 2
    expect(next.objects).toHaveLength(2);
    expect(next.objects!.map((o) => o.page).sort()).toEqual([1, 2]);
  });

  it('drops objects on a deleted page', () => {
    const next = deletePages(state(), [2]);
    expect(next.objects).toHaveLength(1);
    expect(next.objects![0].page).toBe(0);
  });

  it('duplicates objects with fresh ids when a page is duplicated', () => {
    const next = duplicatePages(state(), [0]);
    expect(next.objects!.filter((o) => o.page === 0)).toHaveLength(1);
    expect(next.objects!.filter((o) => o.page === 1)).toHaveLength(1); // the copy
  });

  it('returns objects:[] for annotations-only callers (backward compatible)', () => {
    const next = movePage({ pages: [pageRef(0), pageRef(1)], annotations: [] }, 0, 2);
    expect(next.objects).toEqual([]);
  });
});
