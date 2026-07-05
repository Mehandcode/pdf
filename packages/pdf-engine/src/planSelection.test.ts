import { describe, expect, it } from 'vitest';
import type { Annotation, PageRef } from '@pdfsuite/shared';
import { planSelection } from './planSelection';
import { ExportError } from './errors';

const DOC = '11111111-1111-4111-8111-111111111111';

function pageRef(sourcePageIndex: number): PageRef {
  return { id: `p${sourcePageIndex}`, documentId: DOC, sourcePageIndex, rotation: 0 };
}

function annotation(id: string, page: number): Annotation {
  return {
    id,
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

describe('planSelection', () => {
  const pages = [pageRef(0), pageRef(1), pageRef(2), pageRef(3)];
  const annotations = [annotation('a0', 0), annotation('a1', 1), annotation('a2', 2), annotation('a3', 3)];

  it('undefined selection = all pages in current order', () => {
    const plan = planSelection(pages, annotations);
    expect(plan.orderedRefs.map((r) => r.projectIndex)).toEqual([0, 1, 2, 3]);
    for (let i = 0; i < 4; i++) {
      expect(plan.annotationsByOutputIndex.get(i)?.[0].id).toBe(`a${i}`);
    }
  });

  it('drops annotations whose page is not in the selection', () => {
    const plan = planSelection(pages, annotations, [0, 2]);
    expect(plan.orderedRefs.map((r) => r.projectIndex)).toEqual([0, 2]);
    expect(plan.annotationsByOutputIndex.get(0)?.map((a) => a.id)).toEqual(['a0']);
    expect(plan.annotationsByOutputIndex.get(1)?.map((a) => a.id)).toEqual(['a2']);
    expect(plan.annotationsByOutputIndex.has(2)).toBe(false); // page1/page3 annotations dropped
  });

  it('rebinds kept annotations to their output index (subset + reorder)', () => {
    const plan = planSelection(pages, annotations, [3, 0]);
    expect(plan.orderedRefs.map((r) => r.projectIndex)).toEqual([3, 0]);
    expect(plan.annotationsByOutputIndex.get(0)?.map((a) => a.id)).toEqual(['a3']);
    expect(plan.annotationsByOutputIndex.get(1)?.map((a) => a.id)).toEqual(['a0']);
  });

  it('throws BAD_SELECTION on out-of-range index', () => {
    expect(() => planSelection(pages, annotations, [99])).toThrow(ExportError);
  });

  it('throws BAD_SELECTION on a duplicate index', () => {
    expect(() => planSelection(pages, annotations, [0, 0])).toThrow(ExportError);
  });

  it('never mutates the input pages/annotations arrays', () => {
    const pagesCopy = [...pages];
    const annotationsCopy = [...annotations];
    planSelection(pages, annotations, [1, 0]);
    expect(pages).toEqual(pagesCopy);
    expect(annotations).toEqual(annotationsCopy);
  });
});
