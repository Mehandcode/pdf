// Viewer store (01-frontend-pdf-engine.md §12.1). Zoom/fit mode, current page, active tool, and
// a `scrollRequest` mailbox that `VirtualizedPageList` consumes to perform jump/back/forward
// scrolls (the actual `NavigationHistory` instance lives in the non-reactive `EngineContext`,
// §12.1 — this store just mirrors what UI needs to re-render for: button enablement via
// `navVersion`, the current page indicator, etc).
import { create } from 'zustand';
import type { AssetRefDTO, Pt, ToolId } from '@pdfsuite/shared';
import { stepIndex, type FindHit } from '../features/viewer/findController';

export type ZoomMode = { kind: 'percent'; value: number } | { kind: 'fit-width' } | { kind: 'fit-page' };

/** A signature captured (uploaded PNG or drawn strokes) and awaiting placement on a page.
 * The AnnotationLayer consumes it on the next click when the signature tool is active
 * (01-frontend-pdf-engine.md §6 signature tool). Drawn strokes are in PDF-point-relative space. */
export type PendingSignature =
  | { source: 'upload'; dataUri: string; naturalWidth: number; naturalHeight: number }
  | { source: 'draw'; strokes: Pt[][] };

export const ZOOM_STEPS = [25, 33, 50, 67, 75, 90, 100, 110, 125, 150, 175, 200, 250, 300, 400, 800];
export const MIN_ZOOM = 0.25;
export const MAX_ZOOM = 8;

// 'highlight' (WS1 S3) is a WEB-ONLY tool id — it never reaches the payload; it commits as a
// canonical filled, border-less rect. See features/annotate/commit.ts (single exit point).
// 'image' (WS2) is the web-only insert/edit-image mode owned by ObjectLayer.
// 'blur'/'redaction' (WS3) are the region-tool modes — also owned by ObjectLayer, gated by
// entitlements.limits.premiumFeatures rather than allowedTools (they aren't ToolIds either).
// 'text' (WS4/Task 7) is the free-plan "Add OCR text" mode owned by EditLayer, not ObjectLayer —
// see the comment in ObjectLayer.tsx explaining why text objects are excluded from its object list.
export type ActiveTool = ToolId | 'select' | 'eraser' | 'highlight' | 'image' | 'blur' | 'redaction' | 'text';

/** WS3/WS4 — object-model modes that own the OBJECTS store (image/blur/redaction/text), as opposed
 * to the annotation tools. Every undo/redo/delete/escape surface (EditorPage keyboard map AND the
 * toolbar buttons) must route through this same predicate so they can never disagree. */
export function isObjectTool(tool: ActiveTool): boolean {
  return tool === 'image' || tool === 'blur' || tool === 'redaction' || tool === 'text';
}

export interface ScrollRequest {
  page: number;
  scrollFrac: number;
  /** Monotonically increasing so effects fire even for repeated jumps to the same page. */
  token: number;
}

interface ViewerState {
  zoomMode: ZoomMode;
  zoom: number; // resolved numeric zoom (1 = 100%)
  currentPage: number; // 0-based, dominant visible page
  pageCount: number;
  navVersion: number; // bumped whenever NavigationHistory changes, to re-render back/forward buttons
  activeTool: ActiveTool;
  eraserRadiusPx: number;
  sidebarOpen: boolean;
  scrollRequest: ScrollRequest | null;
  pendingSignature: PendingSignature | null;
  // WS2 — an uploaded image awaiting placement (ObjectLayer places it on the next page click).
  pendingImageAsset: AssetRefDTO | null;
  // Find (WS1 S6). Matches are ephemeral — never saved; cleared on close.
  findOpen: boolean;
  findQuery: string;
  findMatches: FindHit[];
  findActiveIndex: number;

  setZoomMode(mode: ZoomMode): void;
  setZoom(zoom: number): void;
  setCurrentPage(page: number): void;
  setPageCount(n: number): void;
  setActiveTool(tool: ActiveTool): void;
  setEraserRadiusPx(px: number): void;
  setSidebarOpen(open: boolean): void;
  bumpNavVersion(): void;
  requestScroll(page: number, scrollFrac?: number): void;
  clearScrollRequest(): void;
  setPendingSignature(sig: PendingSignature | null): void;
  clearPendingSignature(): void;
  setPendingImageAsset(asset: AssetRefDTO | null): void;
  openFind(): void;
  closeFind(): void;
  setFindQuery(q: string): void;
  setFindResults(matches: FindHit[]): void;
  stepFind(dir: 1 | -1): void;
  reset(): void;
}

let scrollToken = 0;

const initial = {
  zoomMode: { kind: 'fit-width' } as ZoomMode,
  zoom: 1,
  currentPage: 0,
  pageCount: 0,
  navVersion: 0,
  activeTool: 'select' as ActiveTool,
  eraserRadiusPx: 12,
  sidebarOpen: false,
  scrollRequest: null as ScrollRequest | null,
  pendingSignature: null as PendingSignature | null,
  pendingImageAsset: null as AssetRefDTO | null,
  findOpen: false,
  findQuery: '',
  findMatches: [] as FindHit[],
  findActiveIndex: -1,
};

export const useViewerStore = create<ViewerState>((set) => ({
  ...initial,

  setZoomMode(zoomMode) {
    set({ zoomMode });
  },
  setZoom(zoom) {
    set({ zoom: Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, zoom)) });
  },
  setCurrentPage(currentPage) {
    set({ currentPage });
  },
  setPageCount(pageCount) {
    set({ pageCount });
  },
  setActiveTool(activeTool) {
    set({ activeTool });
  },
  setEraserRadiusPx(eraserRadiusPx) {
    set({ eraserRadiusPx });
  },
  setSidebarOpen(sidebarOpen) {
    set({ sidebarOpen });
  },
  bumpNavVersion() {
    set((s) => ({ navVersion: s.navVersion + 1 }));
  },
  requestScroll(page, scrollFrac = 0) {
    scrollToken += 1;
    set({ scrollRequest: { page, scrollFrac, token: scrollToken } });
  },
  clearScrollRequest() {
    set({ scrollRequest: null });
  },
  setPendingSignature(pendingSignature) {
    set({ pendingSignature });
  },
  clearPendingSignature() {
    set({ pendingSignature: null });
  },
  setPendingImageAsset(pendingImageAsset) {
    set({ pendingImageAsset });
  },
  openFind() {
    set({ findOpen: true });
  },
  closeFind() {
    set({ findOpen: false, findQuery: '', findMatches: [], findActiveIndex: -1 });
  },
  setFindQuery(findQuery) {
    set({ findQuery });
  },
  setFindResults(findMatches) {
    set({ findMatches, findActiveIndex: findMatches.length > 0 ? 0 : -1 });
  },
  stepFind(dir) {
    set((s) => ({ findActiveIndex: stepIndex(s.findActiveIndex, s.findMatches.length, dir) }));
  },
  reset() {
    set({ ...initial, scrollRequest: null, pendingSignature: null, findMatches: [] });
  },
}));
