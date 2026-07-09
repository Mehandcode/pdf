// ObjectLayer (WS2 images; WS3 blur/redaction regions) — renders a page's non-annotation objects
// and, when an object-model tool (Insert-Image / Blur / Redaction) is active, owns pointer events
// for placing images, drawing new regions, and selecting / moving / resizing any object on the
// page. Geometry math is the pure engine (objectGeometry/objectHitTest); this component only
// orchestrates DOM + pointer events. Coordinates convert at the surface only.
import { useCallback, useRef, useState } from 'react';
import type { PageSize, ViewportLike } from '@pdfsuite/pdf-engine';
import { cornerHandlesPdf, resizeBounds, toPdfPoint, topmostObjectAt, translateBounds, type HandleId } from '@pdfsuite/pdf-engine';
import type { DocObject, Pt, RectPts } from '@pdfsuite/shared';
import { projectsApi } from '../../api/client';
import { useObjectsStore } from '../../stores/objects';
import { useProjectStore } from '../../stores/project';
import { useViewerStore } from '../../stores/viewer';

const HANDLE_SIZE = 10;
// WS3 §4.4 — new regions snap up to at least this size (PDF points) so a near-zero drag still
// yields something visible/selectable.
const MIN_REGION_DIM = 6;

type Gesture =
  | { kind: 'move'; id: string; startPdf: Pt; bounds0: RectPts }
  | { kind: 'resize'; id: string; handle: HandleId; startPdf: Pt; bounds0: RectPts; aspectLock: boolean }
  | { kind: 'create'; regionType: 'blur' | 'redaction'; startPdf: Pt };

export interface ObjectLayerProps {
  pageIndex: number;
  pageSize: PageSize;
  viewport: ViewportLike | null;
  cssWidth: number;
  cssHeight: number;
  /** True while an object-model tool (Insert-Image / Blur / Redaction) is active — this layer owns
   * pointer events. */
  interactive: boolean;
}

function rectPdfToViewport(vp: ViewportLike, r: RectPts): { x: number; y: number; width: number; height: number } {
  const c1 = vp.convertToViewportPoint(r.x, r.y);
  const c2 = vp.convertToViewportPoint(r.x + r.width, r.y + r.height);
  return { x: Math.min(c1[0], c2[0]), y: Math.min(c1[1], c2[1]), width: Math.abs(c2[0] - c1[0]), height: Math.abs(c2[1] - c1[1]) };
}

/** Two dragged PDF points -> a normalized rect (positive width/height, anchored at the min corner)
 * regardless of drag direction. */
function normalizeRect(a: Pt, b: Pt): RectPts {
  return { x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), width: Math.abs(b.x - a.x), height: Math.abs(b.y - a.y) };
}

function clampMinRect(r: RectPts, min: number): RectPts {
  return { ...r, width: Math.max(min, r.width), height: Math.max(min, r.height) };
}

export function ObjectLayer({ pageIndex, pageSize, viewport, cssWidth, cssHeight, interactive }: ObjectLayerProps): JSX.Element | null {
  const objects = useObjectsStore((s) => s.objects);
  const selectedId = useObjectsStore((s) => s.selectedId);
  const projectId = useProjectStore((s) => s.current?.id ?? null);
  const activeTool = useViewerStore((s) => s.activeTool);
  const pendingImageAsset = useViewerStore((s) => s.pendingImageAsset);
  const wrapperRef = useRef<HTMLDivElement | null>(null);
  const gestureRef = useRef<Gesture | null>(null);
  // Live drag/resize preview for the object being edited (bounds in PDF points).
  const [preview, setPreview] = useState<{ id: string; bounds: RectPts } | null>(null);
  // Live preview for a brand-new region being dragged out (not in the store until pointer-up).
  const [creating, setCreating] = useState<{ type: 'blur' | 'redaction'; bounds: RectPts } | null>(null);

  // Task 7 — text objects are owned exclusively by EditLayer (features/text/EditLayer.tsx), which
  // renders/selects/moves/edits them on its own layer and only while the text tool is active.
  // Excluding them here means ObjectLayer's hit-testing, selection border, and resize handles never
  // apply to text objects regardless of which object-model tool (image/blur/redaction) is active,
  // so the two layers can never fight over the same object.
  const pageObjects = objects.filter((o) => o.page === pageIndex && o.type !== 'text');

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

      if (activeTool === 'image' && pendingImageAsset) {
        placePending(pdf);
        return;
      }
      // ~6 CSS px of slack (converted to PDF points) so small objects stay easy to grab.
      const tolerance = 6 / viewport.scale;
      const hit = topmostObjectAt(pageObjects, pageIndex, pdf, tolerance);
      if (hit) {
        useObjectsStore.getState().select(hit.id);
        gestureRef.current = { kind: 'move', id: hit.id, startPdf: pdf, bounds0: hit.bounds };
        return;
      }
      useObjectsStore.getState().select(null);
      if (activeTool === 'blur' || activeTool === 'redaction') {
        // Dragging on empty space with a region tool active starts a new region (§4.4); a plain
        // click with no subsequent move is a no-op (nothing committed in endGesture).
        gestureRef.current = { kind: 'create', regionType: activeTool, startPdf: pdf };
      }
    },
    [interactive, viewport, vpPoint, activeTool, pendingImageAsset, placePending, pageObjects, pageIndex],
  );

  const onHandleDown = useCallback(
    (e: React.PointerEvent, o: DocObject, handle: HandleId) => {
      e.stopPropagation();
      if (!viewport) return;
      wrapperRef.current?.setPointerCapture(e.pointerId);
      gestureRef.current = {
        kind: 'resize',
        id: o.id,
        handle,
        startPdf: toPdfPoint(viewport, vpPoint(e.clientX, e.clientY)),
        bounds0: o.bounds,
        // Only images have an intrinsic aspect ratio worth preserving; regions resize freely.
        aspectLock: o.type === 'image',
      };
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
      } else if (g.kind === 'resize') {
        const bounds = resizeBounds(g.bounds0, g.handle, pdf.x, pdf.y, g.aspectLock);
        setPreview({ id: g.id, bounds });
      } else {
        setCreating({ type: g.regionType, bounds: normalizeRect(g.startPdf, pdf) });
      }
    },
    [viewport, vpPoint],
  );

  const endGesture = useCallback(
    (e: React.PointerEvent) => {
      const g = gestureRef.current;
      gestureRef.current = null;
      wrapperRef.current?.releasePointerCapture(e.pointerId);
      if (g?.kind === 'create') {
        if (creating) {
          const bounds = clampMinRect(creating.bounds, MIN_REGION_DIM);
          const obj: DocObject =
            creating.type === 'blur'
              ? { id: crypto.randomUUID(), type: 'blur', page: pageIndex, bounds, radiusPt: 8 }
              : { id: crypto.randomUUID(), type: 'redaction', page: pageIndex, bounds, fill: '#000000' };
          useObjectsStore.getState().add(obj);
        }
        setCreating(null);
        return;
      }
      if (g && preview && preview.id === g.id) {
        useObjectsStore.getState().update(g.id, { bounds: preview.bounds });
      }
      setPreview(null);
    },
    [preview, creating, pageIndex],
  );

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
            {o.type === 'image' && (
              <img
                src={projectsApi.assetContentUrl(projectId, o.processedAssetId ?? o.asset.assetId)}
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
            )}
            {o.type === 'blur' && (
              <div
                data-testid={`region-blur-${o.id}`}
                style={{
                  position: 'absolute',
                  left: r.x,
                  top: r.y,
                  width: r.width,
                  height: r.height,
                  backdropFilter: `blur(${o.radiusPt * (viewport?.scale ?? 1)}px)`,
                  WebkitBackdropFilter: `blur(${o.radiusPt * (viewport?.scale ?? 1)}px)`,
                  // Light fill fallback for browsers without backdrop-filter support.
                  background: 'rgba(255,255,255,0.35)',
                  pointerEvents: 'none',
                }}
              />
            )}
            {o.type === 'redaction' && (
              <div
                data-testid={`region-redaction-${o.id}`}
                style={{
                  position: 'absolute',
                  left: r.x,
                  top: r.y,
                  width: r.width,
                  height: r.height,
                  background: o.fill,
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  overflow: 'hidden',
                  pointerEvents: 'none',
                }}
              >
                {o.label && (
                  <span style={{ color: '#fff', fontSize: 11, textAlign: 'center', padding: '0 2px', wordBreak: 'break-word' }}>
                    {o.label}
                  </span>
                )}
              </div>
            )}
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
      {creating &&
        viewport &&
        (() => {
          const r = rectPdfToViewport(viewport, clampMinRect(creating.bounds, MIN_REGION_DIM));
          return (
            <div
              data-testid="region-create-preview"
              style={{
                position: 'absolute',
                left: r.x,
                top: r.y,
                width: r.width,
                height: r.height,
                border: '1.5px dashed #2f6fed',
                background: creating.type === 'redaction' ? 'rgba(0,0,0,0.35)' : 'rgba(255,255,255,0.35)',
                pointerEvents: 'none',
              }}
            />
          );
        })()}
    </div>
  );
}
