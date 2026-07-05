// Compare store — TYPED STUB for Phase 3C (Stage 6, 02-export-compare.md). Two-document diff
// setup + result navigation. `result` will hold a pdf-engine `DiffResult` once Stage 6 lands;
// left as `unknown` here to avoid depending on a type this phase doesn't build against yet.
import { create } from 'zustand';

interface CompareState {
  leftDocumentId: string | null;
  rightDocumentId: string | null;
  /** "1-5,8" syntax — parsed later by @pdfsuite/pdf-engine `pageRange.ts` (A-PAGERANGE). */
  pageRange: string;
  result: unknown | null;

  // TODO(Phase 3C): consume('comparison') grant before running textDiff/rasterCompare;
  // NavigationHistory<{pairIndex, hunkIndex}> reuse for hunk back/forward (A-NAVHIST).

  setDocuments(left: string | null, right: string | null): void;
  setPageRange(range: string): void;
  setResult(result: unknown | null): void;
  reset(): void;
}

export const useCompareStore = create<CompareState>((set) => ({
  leftDocumentId: null,
  rightDocumentId: null,
  pageRange: '',
  result: null,

  setDocuments(leftDocumentId, rightDocumentId) {
    set({ leftDocumentId, rightDocumentId });
  },
  setPageRange(pageRange) {
    set({ pageRange });
  },
  setResult(result) {
    set({ result });
  },
  reset() {
    set({ leftDocumentId: null, rightDocumentId: null, pageRange: '', result: null });
  },
}));
