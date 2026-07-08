// ObjectLayer (WS2) — renders a page's image objects (DOM <img>, below the annotation layer) and,
// when the Insert/Edit-Image tool is active, lets the user place a pending image and select / move /
// resize the objects on the page. Geometry math is the pure engine (objectGeometry/objectHitTest);
// this component only orchestrates DOM + pointer events. Coordinates convert at the surface only.
import { useCallback, useRef, useState } from 'react';
import type { PageSize, ViewportLike } from '@pdfsuite/pdf-engine';
import { cornerHandlesPdf, resizeBounds, toPdfPoint, topmostObjectAt, translateBounds, type HandleId } from '@pdfsuite/pdf-engine';
import type { DocObject, ImageObject, Pt, RectPts } from '@pdfsuite/shared';
import { projectsApi } from '../../api/client';
import { useObjectsStore } from '../../stores/objects';
import { useProjectStore } from '../../stores/project';
import { useViewerStore } from '../../stores/viewer';

const HANDLE_SIZE = 10;

type Gesture =
  | { kind: 'move'; id: string; startPdf: Pt; bounds0: RectPts }
  | { kind: 'resize'; id: string; handle: HandleId; startPdf: Pt; bounds0: RectPts };

export interface ObjectLayerProps {
  pageIndex: number;
  pageSize: PageSize;
  viewport: ViewportLike | null;
  cssWidth: number;
  cssHeight: number;
  /** True while the Insert/Edit-Image tool is active (this layer owns pointer events). */
  interactive: boolean;
}

function rectPdfToViewport(vp: ViewportLike, r: RectPts): { x: number; y: number; width: number; height: number } {
  const c1 = vp.convertToViewportPoint(r.x, r.y);
  const c2 = vp.convertToViewportPoint(r.x + r.width, r.y + r.height);
  return { x: Math.min(c1[0], c2[0]), y: Math.min(c1[1], c2[1]), width: Math.abs(c2[0] - c1[0]), height: Math.abs(c2[1] - c1[1]) };
}

export function ObjectLayer({ pageIndex, pageSize, viewport, cssWidth, cssHeight, interactive }: ObjectLayerProps): JSX.Element | null {
  const objects = useObjectsStore((s) => s.objects);
  const selectedId = useObjectsStore((s) => s.selectedId);
  const projectId = useProjectStore((s) => s.current?.id ?? null);
  const pendingImageAsset = useViewerStore((s) => s.pendingImageAsset);
  const wrapperRef = useRef<HTMLDivElement | null>(null);
  const gestureRef = useRef<Gesture | null>(null);
  // Live drag/resize preview for the object being edited (bounds in PDF points).
  const [preview, setPreview] = useState<{ id: string; bounds: RectPts } | null>(null);

  const pageObjects = objects.filter((o): o is ImageObject => o.page === pageIndex && o.type === 'image');

  const vpPoint = useCallback((clientX: number, clientY: number): Pt => {
    const rect = wrapperRef.current?.getBoundingClientRect();
    if (!rect) return { x: 0, y: 0 };
    return { x: clientX - rect.left, y: clientY - rect.top };
  }, []);

  const boundsFor = (o: DocObject): RectPts => (preview && preview.id === o.id ? preview.bounds : o.bounds);

  const placePending = useCallback(
    (pdf: Pt) => {
      const a = pendingImageAsset;
      if (!a) return;
      const maxW = pageSize.width * 0.5;
      const scale = Math.min(maxW / a.width, 1);
      const w = a.width * scale;
      const h = a.height * scale;
      const obj: DocObject = {
        id: crypto.randomUUID(),
        type: 'image',
        page: pageIndex,
        bounds: { x: pdf.x - w / 2, y: pdf.y - h / 2, width: w, height: h },
        rotation: 0,
        opacity: 1,
        asset: { assetId: a.id, sha256: a.sha256, mime: a.mime, naturalWidth: a.width, naturalHeight: a.height },
      };
      useObjectsStore.getState().add(obj);
      useViewerStore.getState().setPendingImageAsset(null);
    },
    [pendingImageAsset, pageIndex, pageSize.width],
  );

  const onPointerDown = useCallback(
    (e: React.PointerEvent) => {
      if (!interactive || !viewport || e.button !== 0) return;
      const pdf = toPdfPoint(viewport, vpPoint(e.clientX, e.clientY));
      wrapperRef.current?.setPointerCapture(e.pointerId);

      if (pendingImageAsset) {
        placePending(pdf);
        return;
      }
      // ~6 CSS px of slack (converted to PDF points) so small images stay easy to grab.
      const tolerance = 6 / viewport.scale;
      const hit = topmostObjectAt(pageObjects, pageIndex, pdf, tolerance);
      if (hit) {
        useObjectsStore.getState().select(hit.id);
        gestureRef.current = { kind: 'move', id: hit.id, startPdf: pdf, bounds0: hit.bounds };
      } else {
        useObjectsStore.getState().select(null);
      }
    },
    [interactive, viewport, vpPoint, pendingImageAsset, placePending, pageObjects, pageIndex],
  );

  const onHandleDown = useCallback(
    (e: React.PointerEvent, o: DocObject, handle: HandleId) => {
      e.stopPropagation();
      if (!viewport) return;
      wrapperRef.current?.setPointerCapture(e.pointerId);
      gestureRef.current = { kind: 'resize', id: o.id, handle, startPdf: toPdfPoint(viewport, vpPoint(e.clientX, e.clientY)), bounds0: o.bounds };
    },
    [viewport, vpPoint],
  );

  const onPointerMove = useCallback(
    (e: React.PointerEvent) => {
      const g = gestureRef.current;
      if (!g || !viewport) return;
      const pdf = toPdfPoint(viewport, vpPoint(e.clientX, e.clientY));
      if (g.kind === 'move') {
        const bounds = translateBounds(g.bounds0, pdf.x - g.startPdf.x, pdf.y - g.startPdf.y);
        setPreview({ id: g.id, bounds });
      } else {
        const bounds = resizeBounds(g.bounds0, g.handle, pdf.x, pdf.y, true);
        setPreview({ id: g.id, bounds });
      }
    },
    [viewport, vpPoint],
  );

  const endGesture = useCallback((e: React.PointerEvent) => {
    const g = gestureRef.current;
    gestureRef.current = null;
    wrapperRef.current?.releasePointerCapture(e.pointerId);
    if (g && preview && preview.id === g.id) {
      useObjectsStore.getState().update(g.id, { bounds: preview.bounds });
    }
    setPreview(null);
  }, [preview]);

  if (!projectId) return null;

  return (
    <div
      ref={wrapperRef}
      style={{ position: 'absolute', inset: 0, zIndex: 2, pointerEvents: interactive ? 'auto' : 'none' }}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={endGesture}
      onPointerCancel={endGesture}
      data-testid={`object-layer-${pageIndex}`}
    >
      {pageObjects.map((o) => {
        const r = viewport ? rectPdfToViewport(viewport, boundsFor(o)) : { x: 0, y: 0, width: 0, height: 0 };
        const selected = interactive && selectedId === o.id;
        return (
          <div key={o.id}>
            <img
              src={projectsApi.assetContentUrl(projectId, o.type === 'image' ? o.processedAssetId ?? o.asset.assetId : '')}
              alt=""
              draggable={false}
              style={{
                position: 'absolute',
                left: r.x,
                top: r.y,
                width: r.width,
                height: r.height,
                transform: o.rotation ? `rotate(${o.rotation}deg)` : undefined,
                transformOrigin: 'center',
                opacity: o.opacity,
                pointerEvents: 'none',
                userSelect: 'none',
              }}
            />
            {selected && (
              <>
                <div
                  style={{ position: 'absolute', left: r.x, top: r.y, width: r.width, height: r.height, border: '1.5px solid #2f6fed', pointerEvents: 'none' }}
                />
                {viewport &&
                  cornerHandlesPdf(boundsFor(o)).map((h) => {
                    const [hx, hy] = viewport.convertToViewportPoint(h.x, h.y);
                    return (
                      <div
                        key={h.id}
                        onPointerDown={(e) => onHandleDown(e, o, h.id)}
                        style={{
                          position: 'absolute',
                          left: hx - HANDLE_SIZE / 2,
                          top: hy - HANDLE_SIZE / 2,
                          width: HANDLE_SIZE,
                          height: HANDLE_SIZE,
                          background: '#fff',
                          border: '1.5px solid #2f6fed',
                          borderRadius: 2,
                          cursor: 'nwse-resize',
                          pointerEvents: 'auto',
                        }}
                      />
                    );
                  })}
              </>
            )}
          </div>
        );
      })}
    </div>
  );
}
