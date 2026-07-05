// Compare store (Stage 6, 02-export-compare.md). Two-document setup (§6), `consume('comparison')`
// grant BEFORE any engine work (§6.4), the streamed `computeTextDiff` run (§8.7/§11.1), lazy
// per-pair raster mode (§9.4/§10), and hunk navigation via the non-reactive
// `NavigationHistory<{pairIndex,hunkIndex}>` held in `CompareEngineContext` (§9.3).
import { create } from 'zustand';
import {
  ExportError,
  NavigationHistory,
  computeTextDiff,
  parsePageRanges,
  rasterComparePages,
  type DiffResult,
  type PagePairing,
  type RasterCompareResult,
} from '@pdfsuite/pdf-engine';
import { ApiError, entitlementsApi, projectsApi } from '../api/client';
import { destroyCompareEngineContext, getCompareEngineContext, getSidePdf, type CompareNavMeta } from '../engine/CompareEngineContext';
import { buildPagePairing, buildStops } from '../features/compare/pairing';

export type CompareSideKey = 'a' | 'b';
export type CompareStatus = 'setup' | 'granting' | 'running' | 'ready' | 'error';
export type PairViewMode = 'text' | 'raster';

export interface CompareSide {
  sourceKind: 'none' | 'project' | 'local';
  label: string; // display name shown in the picker/header
  documentId: string | null; // registry key ('A'/'B') once loaded
  pageCount: number;
  rangeInput: string;
}

export interface LimitInfo {
  used: number;
  limit: number;
  resetsAt: string | null;
}

const EMPTY_SIDE: CompareSide = { sourceKind: 'none', label: '', documentId: null, pageCount: 0, rangeInput: '' };

interface CompareState {
  a: CompareSide;
  b: CompareSide;
  status: CompareStatus;
  error: string | null;
  limit: LimitInfo | null;
  result: DiffResult | null;
  pairing: PagePairing[];
  stops: number[]; // hunk ids, ordered (§9.2)
  activeStopIndex: number; // index into stops[], -1 = none
  pairMode: Record<number, PairViewMode>;
  viewMode: 'side-by-side' | 'unified';
  navVersion: number;

  loadLocalFile(side: CompareSideKey, file: File): Promise<void>;
  loadProjectDocument(side: CompareSideKey, projectId: string, docId: string, filename: string): Promise<void>;
  setRangeInput(side: CompareSideKey, range: string): void;
  clearSide(side: CompareSideKey): void;
  rangeFor(side: CompareSideKey): { ok: true; pages: number[] } | { ok: false; message: string };
  previewPairing(): PagePairing[] | null;

  runCompare(): Promise<void>;
  cancel(): void;

  setPairMode(pairIndex: number, mode: PairViewMode): void;
  setViewMode(mode: 'side-by-side' | 'unified'): void;

  goToStop(index: number): void;
  next(): void;
  prev(): void;
  navBack(): void;
  navForward(): void;
  canNavBack(): boolean;
  canNavForward(): boolean;

  reset(): void;
}

function parseSideRange(side: CompareSide): { ok: true; pages: number[] } | { ok: false; message: string } {
  if (side.pageCount === 0) return { ok: false, message: 'No document loaded.' };
  const text = side.rangeInput.trim().length > 0 ? side.rangeInput : `1-${side.pageCount}`;
  const result = parsePageRanges(text, side.pageCount);
  if (result.ok) return { ok: true, pages: result.pages };
  const err = result.error;
  const message =
    err.code === 'EMPTY'
      ? 'Enter a page range.'
      : err.code === 'SYNTAX'
        ? 'Could not parse that range.'
        : err.code === 'OUT_OF_BOUNDS'
          ? `Page ${err.page} is out of range (max ${err.max}).`
          : `Range ${err.from}-${err.to} is reversed.`;
  return { ok: false, message };
}

export const useCompareStore = create<CompareState>((set, get) => ({
  a: { ...EMPTY_SIDE },
  b: { ...EMPTY_SIDE },
  status: 'setup',
  error: null,
  limit: null,
  result: null,
  pairing: [],
  stops: [],
  activeStopIndex: -1,
  pairMode: {},
  viewMode: 'side-by-side',
  navVersion: 0,

  async loadLocalFile(side, file) {
    const buf = await file.arrayBuffer();
    const registry = getCompareEngineContext().registry;
    const key = side.toUpperCase();
    const loaded = await registry.load(key, 'primary', buf, file.name);
    const next: CompareSide = { sourceKind: 'local', label: file.name, documentId: key, pageCount: loaded.pageCount, rangeInput: '' };
    if (side === 'a') set({ a: next });
    else set({ b: next });
  },

  async loadProjectDocument(side, projectId, docId, filename) {
    const bytes = await projectsApi.getDocumentContent(projectId, docId);
    const registry = getCompareEngineContext().registry;
    const key = side.toUpperCase();
    const loaded = await registry.load(key, 'primary', bytes, filename);
    const next: CompareSide = { sourceKind: 'project', label: filename, documentId: key, pageCount: loaded.pageCount, rangeInput: '' };
    if (side === 'a') set({ a: next });
    else set({ b: next });
  },

  setRangeInput(side, rangeInput) {
    if (side === 'a') set((s) => ({ a: { ...s.a, rangeInput } }));
    else set((s) => ({ b: { ...s.b, rangeInput } }));
  },

  clearSide(side) {
    if (side === 'a') set({ a: { ...EMPTY_SIDE } });
    else set({ b: { ...EMPTY_SIDE } });
  },

  rangeFor(side) {
    return parseSideRange(get()[side]);
  },

  previewPairing() {
    const s = get();
    const ra = parseSideRange(s.a);
    const rb = parseSideRange(s.b);
    if (!ra.ok || !rb.ok) return null;
    return buildPagePairing(ra.pages, rb.pages);
  },

  async runCompare() {
    const s = get();
    if (!s.a.documentId || !s.b.documentId) return;
    const ra = parseSideRange(s.a);
    const rb = parseSideRange(s.b);
    if (!ra.ok || !rb.ok) {
      set({ status: 'error', error: !ra.ok ? ra.message : (rb as { ok: false; message: string }).message });
      return;
    }
    const pairing = buildPagePairing(ra.pages, rb.pages);
    const ceng = getCompareEngineContext();

    set({ status: 'granting', error: null, limit: null });
    try {
      await entitlementsApi.consume('comparison');
    } catch (err) {
      if (err instanceof ApiError && err.code === 'LIMIT_EXCEEDED') {
        const details = err.details as { limit?: number; used?: number; resetsAt?: string } | undefined;
        set({ status: 'error', limit: { used: details?.used ?? 0, limit: details?.limit ?? 0, resetsAt: details?.resetsAt ?? null } });
        return;
      }
      set({ status: 'error', error: err instanceof Error ? err.message : 'Could not verify your plan.' });
      return;
    }

    const abort = new AbortController();
    ceng.abort = abort;
    set({ status: 'running', pairing, result: null, stops: [], activeStopIndex: -1, pairMode: {} });

    try {
      const aDoc = ceng.registry.get('A');
      const bDoc = ceng.registry.get('B');
      const result = await computeTextDiff({
        a: aDoc.pdf,
        b: bDoc.pdf,
        pairing,
        signal: abort.signal,
        onPairDone: (_pairIndex, partial) => set({ result: partial }),
      });
      const stops = buildStops(result.hunks);
      // Fresh nav stack per comparison run — history entries encode indices into THIS run's
      // `stops[]`, which is only stable for the lifetime of one result.
      ceng.nav = new NavigationHistory<CompareNavMeta>();
      ceng.nav.push({ kind: 'jump', page: 0, scrollFrac: 0, browserSync: false, meta: { pairIndex: 0, hunkIndex: stops.length > 0 ? 0 : -1 } });
      set({ result, stops, activeStopIndex: stops.length > 0 ? 0 : -1, status: 'ready' });
    } catch (err) {
      if (err instanceof ExportError && err.code === 'CANCELLED') {
        set({ status: 'setup' });
        return;
      }
      set({ status: 'error', error: err instanceof Error ? err.message : 'Comparison failed.' });
    }
  },

  cancel() {
    getCompareEngineContext().abort?.abort();
  },

  setPairMode(pairIndex, mode) {
    set((s) => ({ pairMode: { ...s.pairMode, [pairIndex]: mode } }));
  },

  setViewMode(viewMode) {
    set({ viewMode });
  },

  goToStop(index) {
    const s = get();
    if (index < 0 || index >= s.stops.length || !s.result) return;
    const hunkId = s.stops[index];
    const hunk = s.result.hunks.find((h) => h.id === hunkId);
    if (!hunk) return;
    const ceng = getCompareEngineContext();
    ceng.nav.push({ kind: 'diff', page: hunk.pairIndex, scrollFrac: 0, browserSync: false, meta: { pairIndex: hunk.pairIndex, hunkIndex: index } });
    set((prev) => ({ activeStopIndex: index, navVersion: prev.navVersion + 1 }));
  },

  next() {
    const s = get();
    if (s.stops.length === 0) return;
    s.goToStop((s.activeStopIndex + 1) % s.stops.length);
  },

  prev() {
    const s = get();
    if (s.stops.length === 0) return;
    s.goToStop((s.activeStopIndex - 1 + s.stops.length) % s.stops.length);
  },

  navBack() {
    const entry = getCompareEngineContext().nav.back();
    const meta = entry?.meta;
    if (!meta) return;
    set((prev) => ({ activeStopIndex: meta.hunkIndex, navVersion: prev.navVersion + 1 }));
  },

  navForward() {
    const entry = getCompareEngineContext().nav.forward();
    const meta = entry?.meta;
    if (!meta) return;
    set((prev) => ({ activeStopIndex: meta.hunkIndex, navVersion: prev.navVersion + 1 }));
  },

  canNavBack() {
    return getCompareEngineContext().nav.canBack();
  },

  canNavForward() {
    return getCompareEngineContext().nav.canForward();
  },

  reset() {
    destroyCompareEngineContext();
    set({
      a: { ...EMPTY_SIDE },
      b: { ...EMPTY_SIDE },
      status: 'setup',
      error: null,
      limit: null,
      result: null,
      pairing: [],
      stops: [],
      activeStopIndex: -1,
      pairMode: {},
      viewMode: 'side-by-side',
      navVersion: 0,
    });
  },
}));

/** Ensures a pair's raster comparison is computed (lazy, §9.4/§11.1), caching on `PagePair`-adjacent
 * external storage owned by the caller — the store only tracks which mode is active per pair. */
export async function computeRasterForPair(pairIndex: number, aPage: number | null, bPage: number | null): Promise<RasterCompareResult> {
  return rasterComparePages(getSidePdf('A'), aPage, getSidePdf('B'), bPage);
}
