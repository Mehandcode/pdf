// L2 — selectable text layer (01-frontend-pdf-engine.md §1.1, §1.2, §1.3). pdf.js `TextLayer`
// builds absolutely-positioned spans against the CSS-scale viewport; `--scale-factor` must equal
// `zoom` (pdf.js >=4 requirement). Pointer-event routing (§1.2) is driven by the parent via
// `pointerEventsAuto` (simplified per the final report: `select`-tool = annotation-canvas owns
// clicks, everything else that isn't a text-markup tool disables the text layer).
import { useEffect, useRef } from 'react';
import type { CSSProperties } from 'react';
import { TextLayer as PdfTextLayer } from 'pdfjs-dist';
import type { PDFPageProxy } from 'pdfjs-dist';

export interface TextLayerProps {
  page: PDFPageProxy | null;
  viewport: import('pdfjs-dist').PageViewport | null;
  zoom: number;
  pointerEventsAuto: boolean;
  /** Fired once after render with whether this page has any extractable text (§6 text-tools
   * disable themselves with a tooltip on pages with none, foundation R5). */
  onTextAvailability?: (hasText: boolean) => void;
}

export function TextLayer({ page, viewport, zoom, pointerEventsAuto, onTextAvailability }: TextLayerProps): JSX.Element {
  const containerRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const container = containerRef.current;
    if (!container || !page || !viewport) return;
    let cancelled = false;
    container.replaceChildren();
    const layer = new PdfTextLayer({
      textContentSource: page.streamTextContent(),
      container,
      viewport,
    });
    layer
      .render()
      .then(() => {
        if (cancelled) return;
        onTextAvailability?.(container.childElementCount > 0);
      })
      .catch(() => {
        // Cancelled mid-flight (page recycled) — nothing to clean up beyond the effect teardown.
      });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [page, viewport]);

  const style: CSSProperties & Record<string, string | number> = {
    position: 'absolute',
    inset: 0,
    zIndex: 2,
    pointerEvents: pointerEventsAuto ? 'auto' : 'none',
    '--scale-factor': zoom,
  };

  return <div ref={containerRef} className="text-layer" style={style} />;
}
