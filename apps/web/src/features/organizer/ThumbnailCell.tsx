// One organizer grid/rail cell (01-frontend-pdf-engine.md §11.1, §11.2). Renders a cached,
// rotation-independent thumbnail bitmap (keyed `${documentId}:${sourcePageIndex}` — duplicated
// pages share the cache entry for free) and applies ONLY the page's `PageRef.rotation` via a CSS
// transform, so rotating a page in the organizer costs zero re-renders. Provenance label = big
// current-position number + "{file} p.N" + rotation badge + per-source color stripe.
import { useEffect, useRef, useState } from 'react';
import type { PageRef } from '@pdfsuite/shared';
import type { EngineContext } from '../../engine/EngineContext';
import { FALLBACK_PAGE_SIZE } from '../viewer/pageGeometry';
import type { ConcurrencyQueue } from './renderQueue';
import type { ThumbnailCache } from './thumbnailCache';

export interface ThumbnailCellProps {
  pageRef: PageRef;
  position: number; // 0-based current position in the sequence
  pageCount: number;
  filename: string;
  colorStripe: string | null;
  selected: boolean;
  dragging: boolean;
  thumbWidth: number;
  engine: EngineContext;
  cache: ThumbnailCache<ImageBitmap>;
  queue: ConcurrencyQueue;
  registerEl(id: string, el: HTMLDivElement | null): void;
  onPointerDownCell(e: React.PointerEvent, id: string): void;
  onRotate(id: string, delta: 90 | 270): void;
  onDuplicate(id: string): void;
  onDelete(id: string): void;
}

export function ThumbnailCell({
  pageRef,
  position,
  pageCount,
  filename,
  colorStripe,
  selected,
  dragging,
  thumbWidth,
  engine,
  cache,
  queue,
  registerEl,
  onPointerDownCell,
  onRotate,
  onDuplicate,
  onDelete,
}: ThumbnailCellProps): JSX.Element {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [visible, setVisible] = useState(false);
  const [naturalSize, setNaturalSize] = useState<{ w: number; h: number } | null>(null);

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    if (typeof IntersectionObserver === 'undefined') {
      setVisible(true);
      return;
    }
    const io = new IntersectionObserver(
      (entries) => {
        for (const e of entries) if (e.isIntersecting) setVisible(true);
      },
      { rootMargin: '200px 0px' },
    );
    io.observe(el);
    return () => io.disconnect();
  }, []);

  useEffect(() => {
    if (!visible) return;
    let cancelled = false;
    const key = `${pageRef.documentId}:${pageRef.sourcePageIndex}`;

    const draw = (bitmap: ImageBitmap): void => {
      setNaturalSize({ w: bitmap.width, h: bitmap.height });
      const canvas = canvasRef.current;
      if (!canvas) return;
      canvas.width = bitmap.width;
      canvas.height = bitmap.height;
      const ctx = canvas.getContext('2d');
      ctx?.drawImage(bitmap, 0, 0);
    };

    const cached = cache.get(key);
    if (cached) {
      draw(cached);
      return;
    }

    void queue.run(async () => {
      if (cancelled) return;
      const page = await engine.docs.getPage(pageRef.documentId, pageRef.sourcePageIndex);
      const size = engine.docs.sizeOf(pageRef) ?? FALLBACK_PAGE_SIZE;
      const thumbScale = thumbWidth / (size.width || FALLBACK_PAGE_SIZE.width);
      const vp = page.getViewport({ scale: thumbScale, rotation: size.intrinsicRotation });
      if (typeof document === 'undefined') return;
      const off = document.createElement('canvas');
      off.width = Math.max(1, Math.round(vp.width));
      off.height = Math.max(1, Math.round(vp.height));
      const ctx = off.getContext('2d');
      if (!ctx || cancelled) return;
      await page.render({ canvasContext: ctx, viewport: vp }).promise;
      if (cancelled) return;
      const bitmap = typeof createImageBitmap === 'function' ? await createImageBitmap(off) : null;
      if (!bitmap || cancelled) return;
      cache.set(key, bitmap);
      draw(bitmap);
    });

    return () => {
      cancelled = true;
    };
  }, [visible, pageRef, cache, queue, engine, thumbWidth]);

  const w = naturalSize?.w ?? thumbWidth;
  const h = naturalSize?.h ?? thumbWidth * 1.3;
  const rotation = pageRef.rotation;
  const swapped = rotation === 90 || rotation === 270;
  const boxW = swapped ? h : w;
  const boxH = swapped ? w : h;

  return (
    <div
      ref={(el) => {
        containerRef.current = el;
        registerEl(pageRef.id, el);
      }}
      className={`organizer-cell${selected ? ' organizer-cell-selected' : ''}${dragging ? ' organizer-cell-dragging' : ''}`}
      role="option"
      aria-selected={selected}
      aria-label={`Page ${position + 1} of ${pageCount}, ${filename} page ${pageRef.sourcePageIndex + 1}${rotation ? `, rotated ${rotation} degrees` : ''}`}
      data-page-id={pageRef.id}
      style={{ width: boxW + 16, minHeight: boxH + 44 }}
      onPointerDown={(e) => onPointerDownCell(e, pageRef.id)}
    >
      {colorStripe && <span className="organizer-cell-stripe" style={{ background: colorStripe }} />}
      <div className="organizer-cell-canvas-wrap" style={{ width: boxW, height: boxH }}>
        <canvas
          ref={canvasRef}
          style={{
            position: 'absolute',
            top: '50%',
            left: '50%',
            width: w,
            height: h,
            transform: `translate(-50%, -50%) rotate(${rotation}deg)`,
          }}
        />
      </div>
      <div className="organizer-cell-label" title={`${filename} — page ${pageRef.sourcePageIndex + 1}`}>
        <span className="organizer-cell-position">{position + 1}</span>
        <span className="organizer-cell-provenance">
          {filename} p.{pageRef.sourcePageIndex + 1}
        </span>
        {rotation !== 0 && <span className="badge organizer-rotation-badge">{rotation}°</span>}
      </div>
      <div className="organizer-cell-actions">
        <button type="button" className="btn btn-small" title="Rotate counter-clockwise" onPointerDown={(e) => e.stopPropagation()} onClick={() => onRotate(pageRef.id, 270)}>
          ⟲
        </button>
        <button type="button" className="btn btn-small" title="Rotate clockwise" onPointerDown={(e) => e.stopPropagation()} onClick={() => onRotate(pageRef.id, 90)}>
          ⟳
        </button>
        <button type="button" className="btn btn-small" title="Duplicate" onPointerDown={(e) => e.stopPropagation()} onClick={() => onDuplicate(pageRef.id)}>
          ⧉
        </button>
        <button type="button" className="btn btn-small btn-danger" title="Delete" onPointerDown={(e) => e.stopPropagation()} onClick={() => onDelete(pageRef.id)}>
          🗑
        </button>
      </div>
    </div>
  );
}
