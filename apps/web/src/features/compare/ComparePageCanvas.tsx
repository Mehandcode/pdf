// Renders one page of a compare side (02-export-compare.md §9.1): the PDF raster as the base
// layer, plus a diff-overlay canvas — green fills for insertions, red fills (+ strike-through
// rule) for deletions, or a raster pixel-delta mask when the pair's mode is 'raster' (§10.5).
// Overlay rects are PDF points (page content-stream space, same convention as annotations); the
// SAME viewport used to render the base page converts them via `rectToViewport` (coords.ts), so
// zoom/rotation correctness falls out of pdf.js's transform exactly like the annotation layer.
import { useEffect, useRef } from 'react';
import type { PDFDocumentProxy } from 'pdfjs-dist';
import { rectToViewport, type DiffRect, type RasterCompareResult, type ViewportLike } from '@pdfsuite/pdf-engine';

export interface OverlayGroup {
  rects: DiffRect[];
  fill: string; // rgba(...) fill color
  strike?: string; // solid color for a strike-through rule (deletions)
}

export interface ComparePageCanvasProps {
  pdf: PDFDocumentProxy | null;
  pageIndex: number | null;
  overlays?: OverlayGroup[];
  raster?: RasterCompareResult | null;
  targetWidth?: number;
  label?: string;
}

const FALLBACK_ASPECT = 792 / 612;

export function ComparePageCanvas({
  pdf,
  pageIndex,
  overlays = [],
  raster = null,
  targetWidth = 460,
  label,
}: ComparePageCanvasProps): JSX.Element {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const overlayRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    let cancelled = false;

    async function render(): Promise<void> {
      const canvas = canvasRef.current;
      const overlayCanvas = overlayRef.current;
      if (!canvas || !overlayCanvas) return;

      if (!pdf || pageIndex === null) {
        canvas.width = targetWidth;
        canvas.height = Math.round(targetWidth * FALLBACK_ASPECT);
        const ctx = canvas.getContext('2d');
        if (ctx) {
          ctx.fillStyle = '#f2f3f6';
          ctx.fillRect(0, 0, canvas.width, canvas.height);
        }
        overlayCanvas.width = canvas.width;
        overlayCanvas.height = canvas.height;
        overlayCanvas.getContext('2d')?.clearRect(0, 0, overlayCanvas.width, overlayCanvas.height);
        return;
      }

      const page = await pdf.getPage(pageIndex + 1);
      const naturalVp = page.getViewport({ scale: 1 });
      const scale = targetWidth / naturalVp.width;
      const vp = page.getViewport({ scale });
      if (cancelled) return;

      canvas.width = Math.max(1, Math.round(vp.width));
      canvas.height = Math.max(1, Math.round(vp.height));
      const ctx = canvas.getContext('2d');
      if (ctx) await page.render({ canvasContext: ctx, viewport: vp }).promise;
      if (cancelled) return;

      overlayCanvas.width = canvas.width;
      overlayCanvas.height = canvas.height;
      const octx = overlayCanvas.getContext('2d');
      if (!octx) return;
      octx.clearRect(0, 0, overlayCanvas.width, overlayCanvas.height);

      if (raster) {
        const off = document.createElement('canvas');
        off.width = raster.width;
        off.height = raster.height;
        const offCtx = off.getContext('2d');
        if (offCtx) {
          offCtx.putImageData(raster.mask, 0, 0);
          octx.drawImage(off, 0, 0, overlayCanvas.width, overlayCanvas.height);
        }
      }

      const vpLike = vp as unknown as ViewportLike;
      for (const group of overlays) {
        octx.save();
        octx.fillStyle = group.fill;
        for (const r of group.rects) {
          const vr = rectToViewport(vpLike, r);
          octx.fillRect(vr.x, vr.y, vr.width, vr.height);
          if (group.strike) {
            octx.strokeStyle = group.strike;
            octx.lineWidth = 1.5;
            octx.beginPath();
            octx.moveTo(vr.x, vr.y + vr.height / 2);
            octx.lineTo(vr.x + vr.width, vr.y + vr.height / 2);
            octx.stroke();
          }
        }
        octx.restore();
      }
    }

    void render();
    return () => {
      cancelled = true;
    };
  }, [pdf, pageIndex, overlays, raster, targetWidth]);

  return (
    <div className="compare-page-canvas-wrap">
      {label && <div className="muted compare-page-label">{label}</div>}
      <div className="compare-page-canvas-inner">
        <canvas ref={canvasRef} className="compare-page-canvas" />
        <canvas ref={overlayRef} className="compare-page-overlay" />
      </div>
    </div>
  );
}
