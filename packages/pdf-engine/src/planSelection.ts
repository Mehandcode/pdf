// planSelection.ts — page-selection model shared by exportPdf.ts and exportDocx.ts
// (02-export-compare.md §0.2). Additive file (implementer's choice, "module-private" per the
// spec) — kept separate so exportDocx.ts doesn't need to import the pdf-lib-heavy exportPdf.ts
// just for this string/array utility.
import type { Annotation, DocObject, PageRef } from '@pdfsuite/shared';
import { ExportError } from './errors';

export interface OrderedRef {
  ref: PageRef;
  projectIndex: number;
}

export interface SelectionPlan {
  orderedRefs: OrderedRef[]; // output order
  annotationsByOutputIndex: Map<number, Annotation[]>;
  objectsByOutputIndex: Map<number, DocObject[]>; // WS2 — same page→output remap for objects
}

/**
 * A selection is `number[]` of indices into the project `pages: PageRef[]` array (0-based, output
 * order, no duplicates). `undefined` selection => all pages in current order.
 *
 * Annotation.page indexes the FULL pages[]; for a subset export we build
 * outputIndexByProjectIndex and drop/rebind annotations accordingly. Pure derivation — stored
 * project data is never mutated.
 */
export function planSelection(
  pages: readonly PageRef[],
  annotations: readonly Annotation[],
  selection?: readonly number[],
  objects: readonly DocObject[] = [],
): SelectionPlan {
  let indices: readonly number[];
  if (selection === undefined) {
    indices = pages.map((_, i) => i);
  } else {
    const seen = new Set<number>();
    for (const s of selection) {
      if (!Number.isInteger(s) || s < 0 || s >= pages.length || seen.has(s)) {
        throw new ExportError('BAD_SELECTION', `Invalid selection index: ${s}`);
      }
      seen.add(s);
    }
    indices = selection;
  }

  const orderedRefs: OrderedRef[] = indices.map((projectIndex) => ({
    ref: pages[projectIndex],
    projectIndex,
  }));

  const outputIndexByProjectIndex = new Map<number, number>();
  indices.forEach((projectIndex, outputIndex) => outputIndexByProjectIndex.set(projectIndex, outputIndex));

  const annotationsByOutputIndex = new Map<number, Annotation[]>();
  for (const a of annotations) {
    const outIdx = outputIndexByProjectIndex.get(a.page);
    if (outIdx === undefined) continue;
    const list = annotationsByOutputIndex.get(outIdx);
    if (list) list.push(a);
    else annotationsByOutputIndex.set(outIdx, [a]);
  }

  const objectsByOutputIndex = new Map<number, DocObject[]>();
  for (const o of objects) {
    const outIdx = outputIndexByProjectIndex.get(o.page);
    if (outIdx === undefined) continue;
    const list = objectsByOutputIndex.get(outIdx);
    if (list) list.push(o);
    else objectsByOutputIndex.set(outIdx, [o]);
  }

  return { orderedRefs, annotationsByOutputIndex, objectsByOutputIndex };
}
