// Organizer page grid + slim rail (01-frontend-pdf-engine.md §11.1). Full-overlay `variant='grid'`
// and an always-on slim `variant='rail'` share this same component: thumbnail rendering (§11.2),
// multi-select (click/ctrl/shift/ctrl+A), pointer-based drag-and-drop reorder with a drop
// indicator, and per-cell/bulk page ops delegating to `pageSequence.ts` through
// `organizerStore.applySequenceOp` (snapshot undo, §9.4).
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { deletePages, duplicatePages, movePage, multiMove, rotatePages } from '@pdfsuite/pdf-engine';
import type { DocumentRefDTO } from '@pdfsuite/shared';
import type { EngineContext } from '../../engine/EngineContext';
import { useAnnotationsStore } from '../../stores/annotations';
import { useOrganizerStore } from '../../stores/organizer';
import { useProjectStore } from '../../stores/project';
import { computeDropIndex, isNoopDrop, type CellRect } from './dragReorder';
import { InsertPagesDialog } from './InsertPagesDialog';
import { OrganizerToolbar } from './OrganizerToolbar';
import { ConcurrencyQueue } from './renderQueue';
import { ThumbnailCache } from './thumbnailCache';
import { ThumbnailCell } from './ThumbnailCell';

const GRID_THUMB_W = 140;
const RAIL_THUMB_W = 64;
const DRAG_THRESHOLD_PX = 4;
const SOURCE_PALETTE = ['#2f6fed', '#1f9d55', '#b5791b', '#d9433f', '#8a63d2', '#0ea5a4'];

export interface ThumbnailGridProps {
  engine: EngineContext;
  maxPages?: number | null;
}

function shortFilename(name: string): string {
  const withoutExt = name.replace(/\.pdf$/i, '');
  return withoutExt.length > 22 ? `${withoutExt.slice(0, 21)}…` : withoutExt;
}

export function ThumbnailGrid({ engine, maxPages = null }: ThumbnailGridProps): JSX.Element | null {
  const open = useOrganizerStore((s) => s.open);
  const variant = useOrganizerStore((s) => s.variant);
  const setOpen = useOrganizerStore((s) => s.setOpen);
  const setVariant = useOrganizerStore((s) => s.setVariant);
  const selectedPageIds = useOrganizerStore((s) => s.selectedPageIds);
  const canUndo = useOrganizerStore((s) => s.canUndo());
  const canRedo = useOrganizerStore((s) => s.canRedo());

  const pages = useAnnotationsStore((s) => s.pages);
  const documents = useProjectStore((s) => s.current?.documents ?? []);
  const projectId = useProjectStore((s) => s.current?.id ?? null);

  const [insertOpen, setInsertOpen] = useState(false);
  const [indicator, setIndicator] = useState<{ x: number; y: number; height: number } | null>(null);
  const [draggingIds, setDraggingIds] = useState<string[]>([]);

  const gridRef = useRef<HTMLDivElement | null>(null);
  const cellElsRef = useRef<Map<string, HTMLDivElement>>(new Map());
  const dragRef = useRef<{ pointerId: number; ids: string[]; startX: number; startY: number; active: boolean } | null>(null);
  const dropIndexRef = useRef<number | null>(null);
  const rafRef = useRef<number | null>(null);

  const cacheRef = useRef<ThumbnailCache<ImageBitmap> | null>(null);
  if (!cacheRef.current) cacheRef.current = new ThumbnailCache();
  const queueRef = useRef<ConcurrencyQueue | null>(null);
  if (!queueRef.current) queueRef.current = new ConcurrencyQueue(2);

  useEffect(() => {
    return () => cacheRef.current?.clear();
  }, []);

  const filenameByDoc = useMemo(() => {
    const m = new Map<string, string>();
    for (const d of documents as DocumentRefDTO[]) m.set(d.id, shortFilename(d.filename));
    return m;
  }, [documents]);

  const colorByDoc = useMemo(() => {
    const distinct: string[] = [];
    for (const p of pages) if (!distinct.includes(p.documentId)) distinct.push(p.documentId);
    const m = new Map<string, string | null>();
    for (const [i, docId] of distinct.entries()) {
      m.set(docId, distinct.length > 1 ? SOURCE_PALETTE[i % SOURCE_PALETTE.length] : null);
    }
    return m;
  }, [pages]);

  const registerEl = useCallback((id: string, el: HTMLDivElement | null) => {
    if (el) cellElsRef.current.set(id, el);
    else cellElsRef.current.delete(id);
  }, []);

  // ---- selection (§11.1: click=single, ctrl/cmd=toggle, shift=range, ctrl/cmd+A=all) ----
  const onPointerDownCell = useCallback(
    (e: React.PointerEvent, id: string) => {
      if (e.button !== 0) return;
      const store = useOrganizerStore.getState();
      if (e.shiftKey && store.lastClickedId) {
        store.selectRange(pages, store.lastClickedId, id);
      } else if (e.ctrlKey || e.metaKey) {
        store.toggleOne(id);
      } else if (!store.selectedPageIds.includes(id)) {
        store.setSelection([id]);
        store.setLastClicked(id);
      } else {
        store.setLastClicked(id);
      }
      const ids = useOrganizerStore.getState().selectedPageIds;
      dragRef.current = { pointerId: e.pointerId, ids: ids.length > 0 ? ids : [id], startX: e.clientX, startY: e.clientY, active: false };
      gridRef.current?.setPointerCapture(e.pointerId);
    },
    [pages],
  );

  const computeIndicator = useCallback(
    (clientX: number, clientY: number): void => {
      const grid = gridRef.current;
      if (!grid) return;
      const gridRect = grid.getBoundingClientRect();
      const rects: CellRect[] = pages.map((p) => {
        const el = cellElsRef.current.get(p.id);
        if (!el) return { x: 0, y: 0, width: 0, height: 0 };
        const r = el.getBoundingClientRect();
        return {
          x: r.left - gridRect.left + grid.scrollLeft,
          y: r.top - gridRect.top + grid.scrollTop,
          width: r.width,
          height: r.height,
        };
      });
      const pointer = { x: clientX - gridRect.left + grid.scrollLeft, y: clientY - gridRect.top + grid.scrollTop };
      const dropIndex = computeDropIndex(rects, pointer);
      dropIndexRef.current = dropIndex;
      if (rects.length === 0) {
        setIndicator(null);
        return;
      }
      const ref = dropIndex < rects.length ? rects[dropIndex] : rects[rects.length - 1];
      const x = dropIndex < rects.length ? ref.x : ref.x + ref.width;
      setIndicator({ x, y: ref.y, height: ref.height });
    },
    [pages],
  );

  const onGridPointerMove = useCallback(
    (e: React.PointerEvent) => {
      const d = dragRef.current;
      if (!d) return;
      if (!d.active) {
        const dx = e.clientX - d.startX;
        const dy = e.clientY - d.startY;
        if (Math.hypot(dx, dy) < DRAG_THRESHOLD_PX) return;
        d.active = true;
        setDraggingIds(d.ids);
      }
      const clientX = e.clientX;
      const clientY = e.clientY;
      if (rafRef.current === null) {
        rafRef.current = requestAnimationFrame(() => {
          rafRef.current = null;
          if (dragRef.current?.active) computeIndicator(clientX, clientY);
        });
      }
    },
    [computeIndicator],
  );

  const finishDrag = useCallback(
    (cancel: boolean) => {
      const d = dragRef.current;
      dragRef.current = null;
      const dropIndex = dropIndexRef.current;
      dropIndexRef.current = null;
      if (!cancel && d?.active && dropIndex !== null) {
        const indices = d.ids
          .map((id) => pages.findIndex((p) => p.id === id))
          .filter((i) => i >= 0)
          .sort((a, b) => a - b);
        if (indices.length > 0 && !isNoopDrop(indices, dropIndex)) {
          if (indices.length === 1) {
            useOrganizerStore.getState().applySequenceOp((s) => movePage(s, indices[0], dropIndex));
          } else {
            useOrganizerStore.getState().applySequenceOp((s) => multiMove(s, indices, dropIndex));
          }
        }
      }
      setDraggingIds([]);
      setIndicator(null);
    },
    [pages],
  );

  const onGridPointerUp = useCallback(
    (e: React.PointerEvent) => {
      if (gridRef.current?.hasPointerCapture(e.pointerId)) gridRef.current.releasePointerCapture(e.pointerId);
      finishDrag(false);
    },
    [finishDrag],
  );

  // Escape cancels an in-progress drag (§11.1).
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent): void => {
      if (e.key === 'Escape' && dragRef.current?.active) finishDrag(true);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [finishDrag]);

  const onGridKeyDown = useCallback(
    (e: React.KeyboardEvent) => {
      const mod = e.ctrlKey || e.metaKey;
      if (mod && e.key.toLowerCase() === 'a') {
        e.preventDefault();
        useOrganizerStore.getState().selectAll(pages);
      } else if (e.key === 'Escape') {
        useOrganizerStore.getState().clearSelection();
      }
    },
    [pages],
  );

  const clampMove = useCallback(
    (delta: 90 | 270) => {
      const indices = selectedPageIds.map((id) => pages.findIndex((p) => p.id === id)).filter((i) => i >= 0);
      if (indices.length === 0) return;
      useOrganizerStore.getState().applySequenceOp((s) => rotatePages(s, indices, delta));
    },
    [selectedPageIds, pages],
  );

  const onRotateSelection = useCallback((delta: 90 | 270) => clampMove(delta), [clampMove]);

  const onRotateCell = useCallback(
    (id: string, delta: 90 | 270) => {
      const index = pages.findIndex((p) => p.id === id);
      if (index < 0) return;
      useOrganizerStore.getState().applySequenceOp((s) => rotatePages(s, [index], delta));
    },
    [pages],
  );

  const onDuplicateSelection = useCallback(() => {
    const indices = selectedPageIds.map((id) => pages.findIndex((p) => p.id === id)).filter((i) => i >= 0);
    if (indices.length === 0) return;
    if (maxPages !== null && pages.length + indices.length > maxPages) {
      if (!window.confirm(`This will exceed the ${maxPages}-page plan limit. Continue anyway?`)) return;
    }
    useOrganizerStore.getState().applySequenceOp((s) => duplicatePages(s, indices));
  }, [selectedPageIds, pages, maxPages]);

  const onDuplicateCell = useCallback(
    (id: string) => {
      const index = pages.findIndex((p) => p.id === id);
      if (index < 0) return;
      useOrganizerStore.getState().applySequenceOp((s) => duplicatePages(s, [index]));
    },
    [pages],
  );

  const onDeleteIndices = useCallback(
    (indices: number[]) => {
      if (indices.length === 0) return;
      if (pages.length - indices.length < 1) {
        window.alert('A document must have at least one page.');
        return;
      }
      if (!window.confirm(indices.length > 1 ? `Delete ${indices.length} pages?` : 'Delete this page?')) return;
      useOrganizerStore.getState().applySequenceOp((s) => deletePages(s, indices));
    },
    [pages],
  );

  const onDeleteSelection = useCallback(() => {
    onDeleteIndices(selectedPageIds.map((id) => pages.findIndex((p) => p.id === id)).filter((i) => i >= 0));
  }, [selectedPageIds, pages, onDeleteIndices]);

  const onDeleteCell = useCallback(
    (id: string) => {
      const index = pages.findIndex((p) => p.id === id);
      if (index >= 0) onDeleteIndices([index]);
    },
    [pages, onDeleteIndices],
  );

  const onMoveToPosition = useCallback(
    (position1Based: number) => {
      const indices = selectedPageIds.map((id) => pages.findIndex((p) => p.id === id)).filter((i) => i >= 0).sort((a, b) => a - b);
      if (indices.length === 0) return;
      const insertAt = Math.max(0, Math.min(pages.length, position1Based - 1));
      if (isNoopDrop(indices, insertAt)) return;
      useOrganizerStore.getState().applySequenceOp((s) =>
        indices.length === 1 ? movePage(s, indices[0], insertAt) : multiMove(s, indices, insertAt),
      );
    },
    [selectedPageIds, pages],
  );

  if (!open) return null;

  const thumbWidth = variant === 'rail' ? RAIL_THUMB_W : GRID_THUMB_W;
  const containerClass = variant === 'rail' ? 'organizer-rail' : 'organizer-overlay';

  const body = (
    <>
      <div className="organizer-header">
        <h2>Organize pages</h2>
        <span className="muted">{pages.length} pages</span>
        <span className="navbar-spacer" />
        {/* In the narrow rail, Grid view + Close become large, high-contrast attention buttons
            with a single gentle pulse. Keying on `variant` remounts them when the rail opens so
            the once-per-mount pulse fires exactly then (WS1 S8). */}
        <button
          key={`variant-${variant}`}
          type="button"
          className={variant === 'rail' ? 'btn btn-attention' : 'btn btn-small'}
          onClick={() => setVariant(variant === 'grid' ? 'rail' : 'grid')}
          title={variant === 'grid' ? 'Shrink to the side rail.' : 'Expand to the full-page grid.'}
          data-testid="organizer-variant-toggle"
        >
          {variant === 'grid' ? 'Rail view' : 'Grid view'}
        </button>
        <button
          key={`close-${variant}`}
          type="button"
          className={variant === 'rail' ? 'btn btn-attention' : 'btn btn-small'}
          onClick={() => setOpen(false)}
          title="Close the page organizer."
          data-testid="organizer-close"
        >
          Close
        </button>
      </div>
      <OrganizerToolbar
        selectionCount={selectedPageIds.length}
        totalPages={pages.length}
        canUndo={canUndo}
        canRedo={canRedo}
        onUndo={() => useOrganizerStore.getState().undo()}
        onRedo={() => useOrganizerStore.getState().redo()}
        onRotate={onRotateSelection}
        onDuplicate={onDuplicateSelection}
        onDelete={onDeleteSelection}
        onMoveToPosition={onMoveToPosition}
        onInsertPages={() => setInsertOpen(true)}
        onSelectAll={() => useOrganizerStore.getState().selectAll(pages)}
        onClearSelection={() => useOrganizerStore.getState().clearSelection()}
      />
      <div
        ref={gridRef}
        className={`organizer-grid organizer-grid-${variant}`}
        role="listbox"
        aria-multiselectable="true"
        aria-label="Pages"
        tabIndex={0}
        onKeyDown={onGridKeyDown}
        onPointerMove={onGridPointerMove}
        onPointerUp={onGridPointerUp}
        onPointerCancel={() => finishDrag(true)}
      >
        {pages.map((p, i) => (
          <ThumbnailCell
            key={p.id}
            pageRef={p}
            position={i}
            pageCount={pages.length}
            filename={filenameByDoc.get(p.documentId) ?? 'Document'}
            colorStripe={colorByDoc.get(p.documentId) ?? null}
            selected={selectedPageIds.includes(p.id)}
            dragging={draggingIds.includes(p.id)}
            thumbWidth={thumbWidth}
            engine={engine}
            cache={cacheRef.current!}
            queue={queueRef.current!}
            registerEl={registerEl}
            onPointerDownCell={onPointerDownCell}
            onRotate={onRotateCell}
            onDuplicate={onDuplicateCell}
            onDelete={onDeleteCell}
          />
        ))}
        {indicator && (
          <div
            className="organizer-drop-indicator"
            style={{ left: indicator.x, top: indicator.y, height: indicator.height }}
          />
        )}
      </div>
      {insertOpen && projectId && (
        <InsertPagesDialog
          engine={engine}
          projectId={projectId}
          totalPages={pages.length}
          maxPages={maxPages}
          onClose={() => setInsertOpen(false)}
        />
      )}
    </>
  );

  if (variant === 'rail') {
    return (
      <div className={containerClass} data-testid="organizer-rail">
        {body}
      </div>
    );
  }

  return (
    <div className={containerClass} data-testid="organizer-overlay" role="dialog" aria-modal="true" aria-label="Organize pages">
      {body}
    </div>
  );
}
