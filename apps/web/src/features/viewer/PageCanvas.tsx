// L1 — raster of the PDF page (01-frontend-pdf-engine.md §1.1, §1.3). Repaints only on first
// render / zoom re-render / rotation change / DPR change — never during annotation activity
// (§1.4). Imperative API so the parent (`VirtualizedPageList`'s `PageWindowManager` render queue)
// controls exactly when a render task starts/cancels/releases.
import { forwardRef, useImperativeHandle, useRef } from 'react';
import type { PDFPageProxy, RenderTask } from 'pdfjs-dist';
import type { ViewportLike } from '@pdfsuite/pdf-engine';
import { computeOutputScale } from './pageGeometry';

export interface PageCanvasHandle {
  /** Sizes the canvas per §1.3 and runs a pdf.js render task; resolves once painted. */
  render(page: PDFPageProxy, viewport: ViewportLike & { convertToViewportPoint: unknown }, cssWidth: number, cssHeight: number): Promise<void>;
  /** Cancels any in-flight render task (page left the render queue before finishing). */
  cancel(): void;
  /** Frees the backing store (§2.3 release-canvas-on-exit): `width = height = 0`. */
  release(): void;
}

export const PageCanvas = forwardRef<PageCanvasHandle, { className?: string }>(function PageCanvas(
  { className },
  ref,
) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const taskRef = useRef<RenderTask | null>(null);

  useImperativeHandle(ref, () => ({
    async render(page, viewport, cssWidth, cssHeight) {
      const canvas = canvasRef.current;
      if (!canvas) return;
      taskRef.current?.cancel();
      const dpr = typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1;
      const outputScale = computeOutputScale(cssWidth, cssHeight, dpr);
      canvas.width = Math.max(1, Math.round(cssWidth * outputScale));
      canvas.height = Math.max(1, Math.round(cssHeight * outputScale));
      canvas.style.width = `${cssWidth}px`;
      canvas.style.height = `${cssHeight}px`;
      const ctx = canvas.getContext('2d');
      if (!ctx) return;
      const task = page.render({
        canvasContext: ctx,
        // pdf.js's real PageViewport (not our structural ViewportLike) is required here; callers
        // always pass the real object, this parameter type only widens for the coords helpers.
        viewport: viewport as unknown as Parameters<PDFPageProxy['render']>[0]['viewport'],
        transform: [outputScale, 0, 0, outputScale, 0, 0],
      });
      taskRef.current = task;
      try {
        await task.promise;
      } finally {
        if (taskRef.current === task) taskRef.current = null;
      }
    },
    cancel() {
      taskRef.current?.cancel();
      taskRef.current = null;
    },
    release() {
      taskRef.current?.cancel();
      taskRef.current = null;
      const canvas = canvasRef.current;
      if (canvas) {
        canvas.width = 0;
        canvas.height = 0;
      }
    },
  }));

  return (
    <canvas
      ref={canvasRef}
      className={className ?? 'pdf-canvas'}
      style={{ position: 'absolute', inset: 0, zIndex: 1 }}
    />
  );
});
