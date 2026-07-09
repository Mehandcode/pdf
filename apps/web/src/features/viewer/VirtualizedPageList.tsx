// Virtualized continuous-scroll page list (01-frontend-pdf-engine.md §1–§3). React shell around
// `PageWindowManager` (layout/windowing/render-queue math): mounts page shells for the current
// window, drives pdf.js renders through the ≤2-concurrent queue, releases offscreen canvases,
// resolves fit-mode zoom, applies zoom changes with scroll anchoring (§3.4), consumes the viewer
// store's `scrollRequest` mailbox, and commits text-markup annotations from text-layer selections.
import {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
} from 'react';
import type { MutableRefObject } from 'react';
import type { PDFPageProxy, PageViewport } from 'pdfjs-dist';
import type { PageSize, ViewportLike } from '@pdfsuite/pdf-engine';
import { rectToPdf } from '@pdfsuite/pdf-engine';
import type { Annotation, PageRef, ToolId } from '@pdfsuite/shared';
import type { EngineContext } from '../../engine/EngineContext';
import { useAnnotationsStore } from '../../stores/annotations';
import { useSessionStore } from '../../stores/session';
import { useViewerStore } from '../../stores/viewer';
import { AnnotationLayer } from '../annotate/AnnotationLayer';
import { ObjectLayer } from '../annotate/ObjectLayer';
import { mergeLineFragments } from '../annotate/toolGeometry';
import { EditLayer } from '../text/EditLayer';
import { PageCanvas, type PageCanvasHandle } from './PageCanvas';
import { PageWindowManager } from './PageWindowManager';
import { TextLayer } from './TextLayer';
import {
  FALLBACK_PAGE_SIZE,
  effectiveRotation,
  estimatePageSize,
  fitPageZoom,
  fitWidthZoom,
  rotatedCssSize,
  stepZoomPercent,
} from './pageGeometry';

const SETTLE_MS = 150;

/** pdf.js types `convertToPdfPoint` as `any[]`; our structural `ViewportLike` pins the tuple. */
function asViewportLike(vp: PageViewport): ViewportLike {
  return vp as unknown as ViewportLike;
}

export const TEXT_MARKUP_TOOLS: ReadonlySet<string> = new Set(['text-highlight', 'text-underline', 'text-strikeout']);

export interface ViewerPos {
  page: number;
  scrollFrac: number;
}

export interface PageListHandle {
  scrollByPx(px: number): void;
  focus(): void;
}

interface ShellHandle {
  el: HTMLDivElement;
  render(): Promise<void>;
  release(): void;
  getViewport(): PageViewport | null;
}

export interface VirtualizedPageListProps {
  engine: EngineContext;
  posRef: MutableRefObject<ViewerPos>;
  /** Called on scroll settle (150 ms) when the scroll was user-initiated (not a nav apply). */
  onScrollSettle(): void;
}

export const VirtualizedPageList = forwardRef<PageListHandle, VirtualizedPageListProps>(function VirtualizedPageList(
  { engine, posRef, onScrollSettle },
  ref,
): JSX.Element {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const managerRef = useRef<PageWindowManager | null>(null);
  const shellsRef = useRef<Map<number, ShellHandle>>(new Map());
  const ioRef = useRef<IntersectionObserver | null>(null);
  const applyingRef = useRef(false);
  const settleTimerRef = useRef<number | null>(null);
  const scrollRafRef = useRef<number | null>(null);
  const anchorRef = useRef<{ x: number; y: number } | null>(null);
  const prevZoomRef = useRef<number | null>(null);

  const pages = useAnnotationsStore((s) => s.pages);
  const zoom = useViewerStore((s) => s.zoom);
  const zoomMode = useViewerStore((s) => s.zoomMode);
  const activeTool = useViewerStore((s) => s.activeTool);
  const scrollRequest = useViewerStore((s) => s.scrollRequest);
  const currentPage = useViewerStore((s) => s.currentPage);

  const [sizes, setSizes] = useState<(PageSize | undefined)[]>([]);
  const [mountRange, setMountRange] = useState<[number, number]>([0, -1]);
  const [layoutTick, setLayoutTick] = useState(0);
  const [containerSize, setContainerSize] = useState<{ w: number; h: number }>({ w: 0, h: 0 });

  const markupActive = TEXT_MARKUP_TOOLS.has(activeTool);
  // WS3 — ObjectLayer owns pointer events for all object-model tools (insert-image + the blur/
  // redaction region tools), not just Insert Image.
  const objectMode = activeTool === 'image' || activeTool === 'blur' || activeTool === 'redaction';
  // Task 7 — EditLayer (text objects) is its own interactive mode, deliberately separate from
  // objectMode: text objects are filtered OUT of ObjectLayer entirely (see ObjectLayer.tsx), so
  // AnnotationLayer must also stand down while the text tool owns the page, exactly as it already
  // stands down for markupActive/objectMode.
  const textMode = activeTool === 'text';
  const estimate = useMemo(() => estimatePageSize(sizes), [sizes]);

  const sizeOf = useCallback(
    (i: number): PageSize => sizes[i] ?? engine.docs.sizeOf(pages[i]) ?? estimate,
    [sizes, pages, estimate, engine],
  );

  const computeHeights = useCallback(
    (z: number): number[] => pages.map((p, i) => Math.ceil(rotatedCssSize(sizeOf(i), p, z).height)),
    [pages, sizeOf],
  );

  useImperativeHandle(ref, () => ({
    scrollByPx(px: number) {
      containerRef.current?.scrollBy({ top: px });
    },
    focus() {
      containerRef.current?.focus();
    },
  }));

  // ---- scroll frame -> mount window, current page, posRef (§2.2) ----
  const handleScrollFrame = useCallback(() => {
    const container = containerRef.current;
    const manager = managerRef.current;
    if (!container || !manager) return;
    const range = manager.onScrollFrame(container.scrollTop, container.clientHeight);
    setMountRange((prev) => (prev[0] === range[0] && prev[1] === range[1] ? prev : [range[0], range[1]]));
    const dominant = manager.dominantVisible(container.scrollTop, container.clientHeight);
    const h = manager.heightOf(dominant);
    const frac = h > 0 ? Math.max(0, Math.min(1, (container.scrollTop - manager.offsetOf(dominant)) / h)) : 0;
    posRef.current = { page: dominant, scrollFrac: frac };
    useViewerStore.getState().setCurrentPage(dominant);
  }, [posRef]);

  const onScroll = useCallback(() => {
    if (scrollRafRef.current === null) {
      scrollRafRef.current = requestAnimationFrame(() => {
        scrollRafRef.current = null;
        handleScrollFrame();
      });
    }
    if (settleTimerRef.current !== null) window.clearTimeout(settleTimerRef.current);
    settleTimerRef.current = window.setTimeout(() => {
      settleTimerRef.current = null;
      if (applyingRef.current) {
        applyingRef.current = false;
        return;
      }
      onScrollSettle();
    }, SETTLE_MS);
  }, [handleScrollFrame, onScrollSettle]);

  // ---- manager lifecycle (recreated when the page sequence changes) ----
  useEffect(() => {
    const manager = new PageWindowManager(computeHeights(useViewerStore.getState().zoom), {
      renderPage: async (index) => {
        const shell = shellsRef.current.get(index);
        if (!shell) throw new Error('shell unmounted');
        await shell.render();
      },
      releasePage: (index) => {
        shellsRef.current.get(index)?.release();
      },
    });
    managerRef.current = manager;
    prevZoomRef.current = useViewerStore.getState().zoom;

    const container = containerRef.current;
    const io = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          const idxAttr = (entry.target as HTMLElement).dataset.pageIndex;
          if (idxAttr === undefined) continue;
          manager.onIntersect(Number(idxAttr), entry.isIntersecting);
        }
      },
      { root: container, rootMargin: '100% 0px' },
    );
    ioRef.current = io;
    for (const [, shell] of shellsRef.current) io.observe(shell.el);

    setLayoutTick((t) => t + 1);
    handleScrollFrame();

    return () => {
      io.disconnect();
      ioRef.current = null;
      managerRef.current = null;
    };
    // NOTE: computeHeights/handleScrollFrame are intentionally omitted from the deps —
    // computeHeights changes with sizes/zoom, but the manager must only be recreated when the
    // page *sequence* changes; height updates flow through setHeights below.
  }, [pages, engine]);

  // ---- background page-size resolution (poll DocSourceRegistry, §2.1) ----
  useEffect(() => {
    let stopped = false;
    const readSizes = (): void => {
      const next = pages.map((p) => engine.docs.sizeOf(p));
      setSizes((prev) => {
        if (prev.length === next.length && next.every((s, i) => s === prev[i])) return prev;
        return next;
      });
      if (!stopped && next.some((s) => !s)) {
        window.setTimeout(readSizes, 300);
      }
    };
    readSizes();
    return () => {
      stopped = true;
    };
  }, [pages, engine]);

  // ---- fit-mode zoom resolution (§3.1) ----
  const maxRotatedWidth = useMemo(() => {
    let max = 0;
    for (let i = 0; i < pages.length; i++) {
      const { width } = rotatedCssSize(sizeOf(i), pages[i], 1);
      if (width > max) max = width;
    }
    return max || FALLBACK_PAGE_SIZE.width;
  }, [pages, sizeOf]);

  useEffect(() => {
    if (containerSize.w <= 0) return;
    let next: number;
    if (zoomMode.kind === 'percent') next = zoomMode.value / 100;
    else if (zoomMode.kind === 'fit-width') next = fitWidthZoom(containerSize.w, maxRotatedWidth);
    else {
      const cur = Math.max(0, Math.min(pages.length - 1, currentPage));
      const curH = pages.length > 0 ? rotatedCssSize(sizeOf(cur), pages[cur], 1).height : FALLBACK_PAGE_SIZE.height;
      next = fitPageZoom(containerSize.w, containerSize.h, maxRotatedWidth, curH);
    }
    const store = useViewerStore.getState();
    if (Math.abs(next - store.zoom) > 0.0005) store.setZoom(next);
  }, [zoomMode, containerSize, maxRotatedWidth, pages, currentPage, sizeOf]);

  // ---- layout rebuild on zoom / size-resolution change, with anchoring (§2.1, §3.4) ----
  useEffect(() => {
    const manager = managerRef.current;
    const container = containerRef.current;
    if (!manager || !container) return;
    const heights = computeHeights(zoom);
    const zoomChanged = prevZoomRef.current !== null && Math.abs(zoom - prevZoomRef.current) > 1e-9;

    if (zoomChanged) {
      // Anchor: cursor (ctrl+wheel sets anchorRef) or viewport center (§3.4).
      const anchor = anchorRef.current ?? { x: container.clientWidth / 2, y: container.clientHeight / 2 };
      anchorRef.current = null;
      const docY = container.scrollTop + anchor.y;
      let i = manager.dominantVisible(docY - 1, 2);
      i = Math.max(0, Math.min(pages.length - 1, i));
      const oldH = manager.heightOf(i) || 1;
      const fracY = (docY - manager.offsetOf(i)) / oldH;
      manager.setHeights(heights, 0);
      manager.markAllRenderedStale();
      const newTop = manager.offsetOf(i) + fracY * manager.heightOf(i) - anchor.y;
      applyingRef.current = true;
      container.scrollTop = Math.max(0, newTop);
      prevZoomRef.current = zoom;
      setLayoutTick((t) => t + 1);
      handleScrollFrame();
      // Requeue the now-stale visible pages immediately (IO won't re-fire for unchanged
      // intersection state).
      const [first, last] = manager.mountRange;
      for (let p = first; p <= last; p++) manager.onIntersect(p, true);
    } else {
      // Real page sizes resolved: compensate scroll so content above does not jump (§2.1).
      const delta = manager.setHeights(heights, posRef.current.page);
      if (delta !== 0) container.scrollTop += delta;
      setLayoutTick((t) => t + 1);
      handleScrollFrame();
    }
  }, [zoom, sizes, pages, computeHeights, handleScrollFrame, posRef]);

  // ---- container resize (fit modes re-resolve; §3.1 sticky fits) ----
  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    const ro = new ResizeObserver(() => {
      setContainerSize({ w: container.clientWidth, h: container.clientHeight });
    });
    ro.observe(container);
    setContainerSize({ w: container.clientWidth, h: container.clientHeight });
    return () => ro.disconnect();
  }, []);

  // ---- scrollRequest mailbox (jump/back/forward/sidebar navigation) ----
  useEffect(() => {
    if (!scrollRequest) return;
    const manager = managerRef.current;
    const container = containerRef.current;
    if (!manager || !container) return;
    const page = Math.max(0, Math.min(pages.length - 1, scrollRequest.page));
    applyingRef.current = true;
    container.scrollTop = manager.offsetOf(page) + scrollRequest.scrollFrac * manager.heightOf(page);
    posRef.current = { page, scrollFrac: scrollRequest.scrollFrac };
    useViewerStore.getState().setCurrentPage(page);
    useViewerStore.getState().clearScrollRequest();
    handleScrollFrame();
    // Failsafe: if no scroll event fires (already at target), don't leave the flag stuck.
    window.setTimeout(() => {
      applyingRef.current = false;
    }, SETTLE_MS + 100);
  }, [scrollRequest, pages.length, handleScrollFrame, posRef]);

  // ---- ctrl/cmd + wheel zoom, anchored at the cursor (§3.4) ----
  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    const onWheel = (e: WheelEvent): void => {
      if (!e.ctrlKey && !e.metaKey) return;
      e.preventDefault();
      const rect = container.getBoundingClientRect();
      anchorRef.current = { x: e.clientX - rect.left, y: e.clientY - rect.top };
      const store = useViewerStore.getState();
      const next = stepZoomPercent(store.zoom * 100, e.deltaY < 0 ? 1 : -1);
      store.setZoomMode({ kind: 'percent', value: next });
    };
    container.addEventListener('wheel', onWheel, { passive: false });
    return () => container.removeEventListener('wheel', onWheel);
  }, []);

  // ---- text-markup selection -> quads (§6 text tools) ----
  useEffect(() => {
    if (!markupActive) return;
    const container = containerRef.current;
    if (!container) return;
    const tool = activeTool as ToolId;

    const commitMarkup = (): void => {
      const sel = document.getSelection();
      if (!sel || sel.isCollapsed || sel.rangeCount === 0) return;
      const rects = Array.from(sel.getRangeAt(0).getClientRects()).filter((r) => r.width > 1 && r.height > 0.5);
      if (rects.length === 0) return;
      const store = useAnnotationsStore.getState();
      const style = store.toolStyles[tool];
      const author = useSessionStore.getState().user?.displayName ?? 'Anonymous';
      for (const [index, shell] of shellsRef.current) {
        const vp = shell.getViewport();
        if (!vp) continue;
        const shellRect = shell.el.getBoundingClientRect();
        const local = rects
          .filter((r) => {
            const cx = r.left + r.width / 2;
            const cy = r.top + r.height / 2;
            return cx >= shellRect.left && cx <= shellRect.right && cy >= shellRect.top && cy <= shellRect.bottom;
          })
          .map((r) => ({ x: r.left - shellRect.left, y: r.top - shellRect.top, width: r.width, height: r.height }));
        if (local.length === 0) continue;
        const quads = mergeLineFragments(local)
          .map((r) => rectToPdf(asViewportLike(vp), r))
          .filter((r) => r.width > 0 && r.height > 0);
        if (quads.length === 0) continue;
        const annotation: Annotation = {
          id: crypto.randomUUID(),
          page: index,
          author,
          timestamp: new Date().toISOString(),
          tool,
          pointsOrBounds: { type: 'quads', rects: quads },
          color: style.color,
          thickness: style.thickness,
          opacity: style.opacity,
          content: null,
        };
        store.applyCommand({ kind: 'add', page: index, annotations: [annotation] });
      }
      sel.removeAllRanges();
    };

    const onPointerUp = (): void => {
      // Let the browser finalize the selection first.
      window.setTimeout(commitMarkup, 0);
    };
    container.addEventListener('pointerup', onPointerUp);
    return () => container.removeEventListener('pointerup', onPointerUp);
  }, [markupActive, activeTool]);

  // ---- shell registration ----
  const registerShell = useCallback((index: number, handle: ShellHandle) => {
    shellsRef.current.set(index, handle);
    ioRef.current?.observe(handle.el);
  }, []);

  const unregisterShell = useCallback((index: number) => {
    const shell = shellsRef.current.get(index);
    if (shell) ioRef.current?.unobserve(shell.el);
    shellsRef.current.delete(index);
    managerRef.current?.releaseIfLive(index);
  }, []);

  const manager = managerRef.current;
  const totalHeight = manager?.totalHeight ?? 0;
  const shells: JSX.Element[] = [];
  if (manager) {
    const [first, last] = mountRange;
    for (let i = first; i <= last && i < pages.length; i++) {
      if (i < 0) continue;
      shells.push(
        <PageShell
          key={pages[i].id}
          index={i}
          pageRef={pages[i]}
          pageCount={pages.length}
          size={sizeOf(i)}
          zoom={zoom}
          offsetTop={manager.offsetOf(i)}
          engine={engine}
          register={registerShell}
          unregister={unregisterShell}
          markupActive={markupActive}
          objectMode={objectMode}
          textMode={textMode}
        />,
      );
    }
  }

  return (
    <div
      ref={containerRef}
      className="viewer-scroll"
      tabIndex={0}
      role="group"
      aria-label="Document pages"
      onScroll={onScroll}
      data-testid="viewer-scroll"
    >
      <div className="viewer-canvas-area" style={{ position: 'relative', height: totalHeight, minWidth: '100%' }} data-layout-tick={layoutTick}>
        {shells}
      </div>
    </div>
  );
});

// ---------------------------------------------------------------------------
// PageShell — one page's three-layer stack (§1.1)
// ---------------------------------------------------------------------------

interface PageShellProps {
  index: number;
  pageRef: PageRef;
  pageCount: number;
  size: PageSize;
  zoom: number;
  offsetTop: number;
  engine: EngineContext;
  register(index: number, handle: ShellHandle): void;
  unregister(index: number): void;
  markupActive: boolean;
  objectMode: boolean;
  textMode: boolean;
}

function PageShell({
  index,
  pageRef,
  pageCount,
  size,
  zoom,
  offsetTop,
  engine,
  register,
  unregister,
  markupActive,
  objectMode,
  textMode,
}: PageShellProps): JSX.Element {
  const elRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<PageCanvasHandle | null>(null);
  const [pageProxy, setPageProxy] = useState<PDFPageProxy | null>(null);
  const [renderedZoom, setRenderedZoom] = useState<number | null>(null);

  const rotation = effectiveRotation(size, pageRef);
  const { width: cssW, height: cssH } = rotatedCssSize(size, pageRef, zoom);

  const viewport: PageViewport | null = useMemo(
    () => (pageProxy ? pageProxy.getViewport({ scale: zoom, rotation }) : null),
    [pageProxy, zoom, rotation],
  );
  const viewportRef = useRef<PageViewport | null>(null);
  viewportRef.current = viewport;

  const renderRef = useRef<() => Promise<void>>(async () => {});
  renderRef.current = async () => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const z = useViewerStore.getState().zoom;
    const page = await engine.docs.getPage(pageRef.documentId, pageRef.sourcePageIndex);
    const realSize = engine.docs.sizeOf(pageRef) ?? size;
    const rot = effectiveRotation(realSize, pageRef);
    const vp = page.getViewport({ scale: z, rotation: rot });
    setPageProxy(page);
    await canvas.render(page, asViewportLike(vp) as Parameters<PageCanvasHandle['render']>[1], vp.width, vp.height);
    setRenderedZoom(z);
  };

  useEffect(() => {
    const el = elRef.current;
    if (!el) return;
    const handle: ShellHandle = {
      el,
      render: () => renderRef.current(),
      release: () => {
        canvasRef.current?.release();
        setPageProxy(null);
        setRenderedZoom(null);
      },
      getViewport: () => viewportRef.current,
    };
    register(index, handle);
    return () => {
      canvasRef.current?.cancel();
      unregister(index);
    };
  }, [index, register, unregister]);

  // CSS pre-scale while awaiting the crisp re-render at the new zoom (§3.2 phase 1).
  const preScale = renderedZoom !== null && renderedZoom !== zoom ? zoom / renderedZoom : 1;

  return (
    <div
      ref={elRef}
      className="page-shell-page"
      role="region"
      aria-label={`Page ${index + 1} of ${pageCount}`}
      data-page-index={index}
      style={{
        position: 'absolute',
        top: offsetTop,
        left: '50%',
        width: cssW,
        height: cssH,
        marginLeft: -cssW / 2,
        background: '#fff',
        boxShadow: '0 1px 4px rgba(0,0,0,0.25)',
        overflow: 'hidden',
      }}
    >
      <div
        style={{
          position: 'absolute',
          inset: 0,
          zIndex: 1,
          transform: preScale !== 1 ? `scale(${preScale})` : undefined,
          transformOrigin: '0 0',
        }}
      >
        <PageCanvas ref={canvasRef} />
      </div>
      <TextLayer page={pageProxy} viewport={viewport} zoom={zoom} pointerEventsAuto={markupActive} />
      <ObjectLayer
        pageIndex={index}
        pageSize={size}
        viewport={viewport ? asViewportLike(viewport) : null}
        cssWidth={cssW}
        cssHeight={cssH}
        interactive={objectMode}
      />
      <EditLayer
        pageIndex={index}
        pageSize={size}
        viewport={viewport ? asViewportLike(viewport) : null}
        cssWidth={cssW}
        cssHeight={cssH}
        interactive={textMode}
      />
      <AnnotationLayer
        pageIndex={index}
        pageSize={size}
        viewport={viewport ? asViewportLike(viewport) : null}
        cssWidth={cssW}
        cssHeight={cssH}
        interactive={!markupActive && !objectMode && !textMode}
      />
    </div>
  );
}
