// L3/L3b/L4 — committed annotation canvas, wet-ink gesture canvas, and the selection widget layer
// (01-frontend-pdf-engine.md §1.1, §1.4, §6, §7, §8). Owns all pointer-gesture interaction for the
// ten ToolIds + eraser + select/edit mode on one page. Coordinates are converted at the surface
// only (coords.ts); everything stored is PDF points.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { PageSize } from '@pdfsuite/pdf-engine';
import { eraseAt, hitTest, rectToPdf, smoothPenStroke, toPdfPoint } from '@pdfsuite/pdf-engine';
import type { ViewportLike } from '@pdfsuite/pdf-engine';
import type { Annotation, Pt, RectPts } from '@pdfsuite/shared';
import { buildAnnotation, type CommitTool } from './commit';
import { useAnnotationsStore } from '../../stores/annotations';
import { useViewerStore } from '../../stores/viewer';
import { useSessionStore } from '../../stores/session';
import { computeOutputScale } from '../viewer/pageGeometry';
import { drawCommittedLayer, drawEraserCursor } from './annotationRender';
import {
  annotationBoundsPdf,
  bboxFromHandleDrag,
  cornerHandlePositions,
  nudgeDelta,
  scaleAnnotationFromBBox,
  translateAnnotation,
  type HandlePoint,
} from './annotationGeometry';
import { clampBoxInsidePage, exceedsDragThreshold, normalizeRect, sampleAlongSegment, snapLineEndpoint } from './toolGeometry';
import { CommentPopover } from './CommentPopover';
import { LinkPopover } from './LinkPopover';

const HANDLE_SIZE = 9;

type Gesture =
  | { kind: 'pen' | 'highlighter'; points: Pt[] }
  | { kind: 'rect'; start: Pt; current: Pt; active: 'rect' | 'highlight' }
  | { kind: 'link'; start: Pt; current: Pt }
  | { kind: 'line'; start: Pt; current: Pt; shift: boolean }
  | { kind: 'eraser'; last: Pt; workingSet: Map<string, Annotation>; removedOriginals: Map<string, Annotation> }
  | { kind: 'move'; ids: string[]; startPdf: Pt; currentPdf: Pt; originals: Annotation[]; linkOpenCandidate?: string }
  | { kind: 'resize'; id: string; handle: HandlePoint['id']; oldBBoxPdf: RectPts; currentPdf: Pt; original: Annotation }
  | { kind: 'marquee'; start: Pt; current: Pt };

function rectsIntersect(a: RectPts, b: RectPts): boolean {
  return a.x < b.x + b.width && a.x + a.width > b.x && a.y < b.y + b.height && a.y + a.height > b.y;
}

export interface AnnotationLayerProps {
  pageIndex: number;
  pageSize: PageSize;
  viewport: ViewportLike | null;
  cssWidth: number;
  cssHeight: number;
  /** Whether this layer currently owns pointer events (§1.2 routing, simplified per final report). */
  interactive: boolean;
}

export function AnnotationLayer({ pageIndex, pageSize, viewport, cssWidth, cssHeight, interactive }: AnnotationLayerProps): JSX.Element {
  const wrapperRef = useRef<HTMLDivElement | null>(null);
  const committedRef = useRef<HTMLCanvasElement | null>(null);
  const wetRef = useRef<HTMLCanvasElement | null>(null);
  const gestureRef = useRef<Gesture | null>(null);
  const rafRef = useRef<number | null>(null);

  const annotations = useAnnotationsStore((s) => s.byPage(pageIndex));
  const selection = useAnnotationsStore((s) => s.selection);
  const toolStyles = useAnnotationsStore((s) => s.toolStyles);
  const applyCommand = useAnnotationsStore((s) => s.applyCommand);
  const setSelection = useAnnotationsStore((s) => s.setSelection);
  const activeTool = useViewerStore((s) => s.activeTool);
  const eraserRadiusPx = useViewerStore((s) => s.eraserRadiusPx);
  const pendingSignature = useViewerStore((s) => s.pendingSignature);
  const clearPendingSignature = useViewerStore((s) => s.clearPendingSignature);
  const displayName = useSessionStore((s) => s.user?.displayName ?? 'Anonymous');

  const [commentDraft, setCommentDraft] = useState<{ id: string | null; bounds: RectPts; text: string } | null>(null);
  const [linkDraft, setLinkDraft] = useState<{ id: string | null; bounds: RectPts; url: string } | null>(null);

  const dpr = typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1;
  const outputScale = computeOutputScale(cssWidth, cssHeight, dpr);

  const selectedOnPage = useMemo(() => annotations.filter((a) => selection.includes(a.id)), [annotations, selection]);

  const paintCommitted = useCallback(
    (overrides?: Annotation[]) => {
      const canvas = committedRef.current;
      if (!canvas || !viewport) return;
      canvas.width = Math.max(1, Math.round(cssWidth * outputScale));
      canvas.height = Math.max(1, Math.round(cssHeight * outputScale));
      canvas.style.width = `${cssWidth}px`;
      canvas.style.height = `${cssHeight}px`;
      const ctx = canvas.getContext('2d');
      if (!ctx) return;
      drawCommittedLayer(ctx, viewport, cssWidth, cssHeight, outputScale, overrides ?? annotations, () => paintCommitted());
    },
    [annotations, viewport, cssWidth, cssHeight, outputScale],
  );

  useEffect(() => {
    paintCommitted();
  }, [paintCommitted]);

  const viewportPointFromClient = useCallback((clientX: number, clientY: number): Pt => {
    const rect = wrapperRef.current?.getBoundingClientRect();
    if (!rect) return { x: 0, y: 0 };
    return { x: clientX - rect.left, y: clientY - rect.top };
  }, []);

  const clearWet = useCallback(() => {
    const canvas = wetRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.setTransform(outputScale, 0, 0, outputScale, 0, 0);
    ctx.clearRect(0, 0, cssWidth, cssHeight);
  }, [outputScale, cssWidth, cssHeight]);

  const paintFrame = useCallback(() => {
    rafRef.current = null;
    const g = gestureRef.current;
    if (!g || !viewport) return;

    if (g.kind === 'move' || g.kind === 'resize') {
      let draft: Annotation[];
      if (g.kind === 'move') {
        const dx = g.currentPdf.x - g.startPdf.x;
        const dy = g.currentPdf.y - g.startPdf.y;
        const movedIds = new Set(g.originals.map((a) => a.id));
        draft = annotations.map((a) => {
          if (!movedIds.has(a.id)) return a;
          const orig = g.originals.find((o) => o.id === a.id)!;
          return translateAnnotation(orig, dx, dy);
        });
      } else {
        const newBBox = bboxFromHandleDrag(g.oldBBoxPdf, g.handle, g.currentPdf.x, g.currentPdf.y);
        draft = annotations.map((a) => (a.id === g.id ? scaleAnnotationFromBBox(g.original, g.oldBBoxPdf, newBBox) : a));
      }
      paintCommitted(draft);
      clearWet();
      return;
    }

    const canvas = wetRef.current;
    if (!canvas) return;
    canvas.width = Math.max(1, Math.round(cssWidth * outputScale));
    canvas.height = Math.max(1, Math.round(cssHeight * outputScale));
    canvas.style.width = `${cssWidth}px`;
    canvas.style.height = `${cssHeight}px`;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.setTransform(outputScale, 0, 0, outputScale, 0, 0);
    ctx.clearRect(0, 0, cssWidth, cssHeight);

    if (g.kind === 'pen' || g.kind === 'highlighter') {
      const style = toolStyles[g.kind];
      ctx.save();
      ctx.globalAlpha = style.opacity;
      if (g.kind === 'highlighter') ctx.globalCompositeOperation = 'multiply';
      ctx.strokeStyle = style.color;
      ctx.lineWidth = Math.max(0.75, style.thickness * viewport.scale);
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      ctx.beginPath();
      g.points.forEach((p, i) => (i === 0 ? ctx.moveTo(p.x, p.y) : ctx.lineTo(p.x, p.y)));
      ctx.stroke();
      ctx.restore();
    } else if (g.kind === 'rect') {
      const style = toolStyles[g.active];
      const r = normalizeRect(g.start, g.current);
      ctx.save();
      ctx.globalAlpha = style.opacity;
      if (style.fill) {
        ctx.fillStyle = style.color;
        ctx.fillRect(r.x, r.y, r.width, r.height);
      } else {
        ctx.strokeStyle = style.color;
        ctx.lineWidth = Math.max(0.75, style.thickness * viewport.scale);
        ctx.strokeRect(r.x, r.y, r.width, r.height);
      }
      ctx.restore();
    } else if (g.kind === 'link') {
      const r = normalizeRect(g.start, g.current);
      ctx.save();
      ctx.setLineDash([4, 3]);
      ctx.strokeStyle = toolStyles.link.color;
      ctx.lineWidth = 1;
      ctx.strokeRect(r.x, r.y, r.width, r.height);
      ctx.restore();
    } else if (g.kind === 'line') {
      const end = g.shift ? snapLineEndpoint(g.start, g.current) : g.current;
      ctx.save();
      ctx.strokeStyle = toolStyles.line.color;
      ctx.lineWidth = Math.max(0.75, toolStyles.line.thickness * viewport.scale);
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(g.start.x, g.start.y);
      ctx.lineTo(end.x, end.y);
      ctx.stroke();
      ctx.restore();
    } else if (g.kind === 'eraser') {
      drawEraserCursor(ctx, g.last.x, g.last.y, eraserRadiusPx);
    } else if (g.kind === 'marquee') {
      const r = normalizeRect(g.start, g.current);
      ctx.save();
      ctx.strokeStyle = '#2f6fed';
      ctx.setLineDash([4, 3]);
      ctx.fillStyle = 'rgba(47,111,237,0.08)';
      ctx.fillRect(r.x, r.y, r.width, r.height);
      ctx.strokeRect(r.x, r.y, r.width, r.height);
      ctx.restore();
    }
  }, [annotations, cssWidth, cssHeight, outputScale, viewport, toolStyles, eraserRadiusPx, paintCommitted, clearWet]);

  const scheduleFrame = useCallback(() => {
    if (rafRef.current !== null) return;
    rafRef.current = requestAnimationFrame(paintFrame);
  }, [paintFrame]);

  const endGesture = useCallback(() => {
    gestureRef.current = null;
    clearWet();
    paintCommitted();
  }, [clearWet, paintCommitted]);

  const commitAnnotation = useCallback(
    (active: CommitTool, pointsOrBounds: Annotation['pointsOrBounds'], contentOverride?: string | null) => {
      const annotation = buildAnnotation(
        active,
        toolStyles[active],
        pointsOrBounds,
        { id: crypto.randomUUID(), page: pageIndex, author: displayName, timestamp: new Date().toISOString() },
        contentOverride ?? null,
      );
      applyCommand({ kind: 'add', page: pageIndex, annotations: [annotation] });
      return annotation;
    },
    [toolStyles, pageIndex, displayName, applyCommand],
  );

  const applyEraserSample = useCallback(
    (pdfPoint: Pt, radiusPdf: number) => {
      const g = gestureRef.current;
      if (!g || g.kind !== 'eraser') return;
      const currentList = Array.from(g.workingSet.values());
      const result = eraseAt(currentList, pdfPoint, radiusPdf);
      if (result.removedIds.length === 0) return;
      for (const id of result.removedIds) {
        const removedAnnotation = g.workingSet.get(id);
        if (!removedAnnotation) continue;
        g.workingSet.delete(id);
        const isOriginal = annotations.some((a) => a.id === id);
        if (isOriginal && !g.removedOriginals.has(id)) {
          g.removedOriginals.set(id, removedAnnotation);
        }
      }
      for (const add of result.added) g.workingSet.set(add.id, add);
    },
    [annotations],
  );

  const onPointerDown = useCallback(
    (e: React.PointerEvent) => {
      if (!interactive || !viewport) return;
      if (e.button !== 0) return;
      const vp = viewportPointFromClient(e.clientX, e.clientY);
      wrapperRef.current?.setPointerCapture(e.pointerId);

      if (activeTool === 'eraser') {
        const radiusPdf = eraserRadiusPx / viewport.scale;
        gestureRef.current = { kind: 'eraser', last: vp, workingSet: new Map(annotations.map((a) => [a.id, a])), removedOriginals: new Map() };
        applyEraserSample(toPdfPoint(viewport, vp), radiusPdf);
        scheduleFrame();
        return;
      }

      if (activeTool === 'select') {
        const pdfPt = toPdfPoint(viewport, vp);
        const tolerance = Math.max(4 / viewport.scale, 0.5);
        const hit = hitTest(annotations, pdfPt, tolerance);
        if (hit) {
          const already = selection.includes(hit.id);
          const nextSelection = e.shiftKey ? (already ? selection.filter((id) => id !== hit.id) : [...selection, hit.id]) : [hit.id];
          setSelection(nextSelection);
          const originals = annotations.filter((a) => nextSelection.includes(a.id));
          gestureRef.current = {
            kind: 'move',
            ids: nextSelection,
            startPdf: pdfPt,
            currentPdf: pdfPt,
            originals,
            linkOpenCandidate: (e.ctrlKey || e.metaKey) && hit.tool === 'link' ? hit.id : undefined,
          };
        } else {
          if (!e.shiftKey) setSelection([]);
          gestureRef.current = { kind: 'marquee', start: vp, current: vp };
        }
        scheduleFrame();
        return;
      }

      if (activeTool === 'signature' && pendingSignature) {
        const pdfPt = toPdfPoint(viewport, vp);
        if (pendingSignature.source === 'upload') {
          const maxW = 200;
          const maxH = 80;
          const ratio = Math.min(maxW / pendingSignature.naturalWidth, maxH / pendingSignature.naturalHeight, 1);
          const w = pendingSignature.naturalWidth * ratio;
          const h = pendingSignature.naturalHeight * ratio;
          const box = clampBoxInsidePage({ x: pdfPt.x - w / 2, y: pdfPt.y - h / 2, width: w, height: h }, pageSize.width, pageSize.height);
          commitAnnotation('signature', { type: 'bounds', ...box }, pendingSignature.dataUri);
        } else {
          const allPoints = pendingSignature.strokes.flat();
          const xs = allPoints.map((p) => p.x);
          const ys = allPoints.map((p) => p.y);
          const minX = Math.min(...xs);
          const minY = Math.min(...ys);
          const dx = pdfPt.x - minX;
          const dy = pdfPt.y - minY;
          const style = toolStyles.signature;
          const stamp: Annotation[] = pendingSignature.strokes
            .filter((s) => s.length >= 2)
            .map((stroke) => ({
              id: crypto.randomUUID(),
              page: pageIndex,
              author: displayName,
              timestamp: new Date().toISOString(),
              tool: 'signature',
              pointsOrBounds: { type: 'points', points: stroke.map((p) => ({ x: p.x + dx, y: p.y + dy })) },
              color: style.color,
              thickness: style.thickness,
              opacity: style.opacity,
              content: null,
            }));
          if (stamp.length > 0) applyCommand({ kind: 'add', page: pageIndex, annotations: stamp });
        }
        clearPendingSignature();
        return;
      }

      if (activeTool === 'comment') {
        const pdfPt = toPdfPoint(viewport, vp);
        const size = 20;
        const box = clampBoxInsidePage({ x: pdfPt.x - size / 2, y: pdfPt.y - size / 2, width: size, height: size }, pageSize.width, pageSize.height);
        setCommentDraft({ id: null, bounds: box, text: '' });
        return;
      }

      if (activeTool === 'pen' || activeTool === 'highlighter') {
        gestureRef.current = { kind: activeTool, points: [vp] };
        scheduleFrame();
        return;
      }
      if (activeTool === 'rect' || activeTool === 'highlight') {
        gestureRef.current = { kind: 'rect', start: vp, current: vp, active: activeTool };
        scheduleFrame();
        return;
      }
      if (activeTool === 'link') {
        gestureRef.current = { kind: 'link', start: vp, current: vp };
        scheduleFrame();
        return;
      }
      if (activeTool === 'line') {
        gestureRef.current = { kind: 'line', start: vp, current: vp, shift: e.shiftKey };
        scheduleFrame();
      }
    },
    [
      interactive,
      viewport,
      activeTool,
      annotations,
      selection,
      setSelection,
      eraserRadiusPx,
      applyEraserSample,
      scheduleFrame,
      viewportPointFromClient,
      pendingSignature,
      pageSize,
      commitAnnotation,
      clearPendingSignature,
      toolStyles,
      pageIndex,
      displayName,
      applyCommand,
    ],
  );

  const onPointerMove = useCallback(
    (e: React.PointerEvent) => {
      const g = gestureRef.current;
      if (!g || !viewport) return;
      const rect = wrapperRef.current?.getBoundingClientRect();
      if (!rect) return;
      const nativeEvent = e.nativeEvent as PointerEvent & { getCoalescedEvents?: () => PointerEvent[] };
      const events = nativeEvent.getCoalescedEvents ? nativeEvent.getCoalescedEvents() : [nativeEvent];
      const toVp = (ev: PointerEvent): Pt => ({ x: ev.clientX - rect.left, y: ev.clientY - rect.top });

      if (g.kind === 'pen' || g.kind === 'highlighter') {
        for (const ev of events) g.points.push(toVp(ev));
      } else if (g.kind === 'rect' || g.kind === 'link') {
        g.current = toVp(nativeEvent);
      } else if (g.kind === 'line') {
        g.current = toVp(nativeEvent);
        g.shift = e.shiftKey;
      } else if (g.kind === 'eraser') {
        const cur = toVp(nativeEvent);
        const radiusPdf = eraserRadiusPx / viewport.scale;
        const samples = sampleAlongSegment(g.last, cur, Math.max(1, radiusPdf / 2));
        for (const s of samples) applyEraserSample(toPdfPoint(viewport, s), radiusPdf);
        g.last = cur;
      } else if (g.kind === 'move') {
        g.currentPdf = toPdfPoint(viewport, toVp(nativeEvent));
      } else if (g.kind === 'resize') {
        g.currentPdf = toPdfPoint(viewport, toVp(nativeEvent));
      } else if (g.kind === 'marquee') {
        g.current = toVp(nativeEvent);
      }
      scheduleFrame();
    },
    [viewport, eraserRadiusPx, applyEraserSample, scheduleFrame],
  );

  const onPointerUp = useCallback(
    (e: React.PointerEvent) => {
      const g = gestureRef.current;
      if (!g || !viewport) {
        gestureRef.current = null;
        return;
      }
      wrapperRef.current?.releasePointerCapture(e.pointerId);

      if (g.kind === 'pen' || g.kind === 'highlighter') {
        if (exceedsDragThreshold(g.points[0], g.points[g.points.length - 1]) || g.points.length > 2) {
          const smoothed = smoothPenStroke(g.points, { streamline: g.kind === 'highlighter' ? 0.8 : 0.5 });
          const pdfPoints = smoothed.map((p) => toPdfPoint(viewport, p));
          commitAnnotation(g.kind, { type: 'points', points: pdfPoints });
        }
        endGesture();
        return;
      }
      if (g.kind === 'rect') {
        if (exceedsDragThreshold(g.start, g.current)) {
          const r = rectToPdf(viewport, normalizeRect(g.start, g.current));
          if (r.width >= 4 && r.height >= 4) commitAnnotation(g.active, { type: 'bounds', ...r });
        }
        endGesture();
        return;
      }
      if (g.kind === 'link') {
        if (exceedsDragThreshold(g.start, g.current)) {
          const r = rectToPdf(viewport, normalizeRect(g.start, g.current));
          if (r.width >= 4 && r.height >= 4) setLinkDraft({ id: null, bounds: r, url: '' });
        }
        endGesture();
        return;
      }
      if (g.kind === 'line') {
        if (exceedsDragThreshold(g.start, g.current)) {
          const end = g.shift ? snapLineEndpoint(g.start, g.current) : g.current;
          const p1 = toPdfPoint(viewport, g.start);
          const p2 = toPdfPoint(viewport, end);
          commitAnnotation('line', { type: 'points', points: [p1, p2] });
        }
        endGesture();
        return;
      }
      if (g.kind === 'eraser') {
        const originalIds = new Set(annotations.map((a) => a.id));
        const added = Array.from(g.workingSet.values()).filter((a) => !originalIds.has(a.id));
        const removed = Array.from(g.removedOriginals.values());
        if (removed.length > 0 || added.length > 0) {
          applyCommand({ kind: 'erase', page: pageIndex, removed, added });
        }
        endGesture();
        return;
      }
      if (g.kind === 'move') {
        if (g.linkOpenCandidate && g.currentPdf.x === g.startPdf.x && g.currentPdf.y === g.startPdf.y) {
          const link = annotations.find((a) => a.id === g.linkOpenCandidate);
          if (link?.content) window.open(link.content, '_blank', 'noopener');
          endGesture();
          return;
        }
        const dx = g.currentPdf.x - g.startPdf.x;
        const dy = g.currentPdf.y - g.startPdf.y;
        if (dx !== 0 || dy !== 0) {
          const before = g.originals;
          const after = g.originals.map((a) => translateAnnotation(a, dx, dy));
          applyCommand({ kind: 'modify', page: pageIndex, before, after });
        }
        endGesture();
        return;
      }
      if (g.kind === 'resize') {
        const newBBox = bboxFromHandleDrag(g.oldBBoxPdf, g.handle, g.currentPdf.x, g.currentPdf.y);
        const after = scaleAnnotationFromBBox(g.original, g.oldBBoxPdf, newBBox);
        if (JSON.stringify(after) !== JSON.stringify(g.original)) {
          applyCommand({ kind: 'modify', page: pageIndex, before: [g.original], after: [after] });
        }
        endGesture();
        return;
      }
      if (g.kind === 'marquee') {
        const pdfRect = rectToPdf(viewport, normalizeRect(g.start, g.current));
        const hitIds = annotations.filter((a) => rectsIntersect(annotationBoundsPdf(a), pdfRect)).map((a) => a.id);
        if (hitIds.length > 0) setSelection(hitIds);
        endGesture();
      }
    },
    [viewport, annotations, commitAnnotation, endGesture, applyCommand, pageIndex, setSelection],
  );

  const onPointerCancel = useCallback(() => {
    endGesture();
  }, [endGesture]);

  // Escape cancels an in-progress gesture (§4.2, §6 common rules).
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent): void => {
      if (e.key === 'Escape' && gestureRef.current) {
        gestureRef.current = null;
        clearWet();
        paintCommitted();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [clearWet, paintCommitted]);

  const onDoubleClick = useCallback(
    (e: React.MouseEvent) => {
      if (activeTool !== 'select' || !viewport) return;
      const vp = viewportPointFromClient(e.clientX, e.clientY);
      const pdfPt = toPdfPoint(viewport, vp);
      const tolerance = Math.max(4 / viewport.scale, 0.5);
      const hit = hitTest(annotations, pdfPt, tolerance);
      if (!hit) return;
      if (hit.tool === 'comment' && hit.pointsOrBounds.type === 'bounds') {
        setCommentDraft({ id: hit.id, bounds: hit.pointsOrBounds, text: hit.content ?? '' });
      } else if (hit.tool === 'link' && hit.pointsOrBounds.type === 'bounds') {
        setLinkDraft({ id: hit.id, bounds: hit.pointsOrBounds, url: hit.content ?? '' });
      }
    },
    [activeTool, viewport, annotations, viewportPointFromClient],
  );

  const saveComment = useCallback(
    (text: string) => {
      if (!commentDraft) return;
      const trimmed = text.trim();
      if (commentDraft.id) {
        const original = annotations.find((a) => a.id === commentDraft.id);
        if (original) {
          applyCommand({
            kind: 'modify',
            page: pageIndex,
            before: [original],
            after: [{ ...original, content: trimmed, timestamp: new Date().toISOString() }],
          });
        }
      } else if (trimmed.length > 0) {
        commitAnnotation('comment', { type: 'bounds', ...commentDraft.bounds }, trimmed);
      }
      setCommentDraft(null);
    },
    [commentDraft, annotations, applyCommand, pageIndex, commitAnnotation],
  );

  const saveLink = useCallback(
    (url: string) => {
      if (!linkDraft) return;
      let normalized = url.trim();
      if (normalized.length === 0) {
        setLinkDraft(null);
        return;
      }
      if (!/^https?:\/\//i.test(normalized)) normalized = `https://${normalized}`;
      try {
        const parsed = new URL(normalized);
        if (parsed.protocol !== 'https:') return; // invalid: keep popover open (caller re-shows error)
      } catch {
        return;
      }
      if (linkDraft.id) {
        const original = annotations.find((a) => a.id === linkDraft.id);
        if (original) {
          applyCommand({
            kind: 'modify',
            page: pageIndex,
            before: [original],
            after: [{ ...original, content: normalized, timestamp: new Date().toISOString() }],
          });
        }
      } else {
        commitAnnotation('link', { type: 'bounds', ...linkDraft.bounds }, normalized);
      }
      setLinkDraft(null);
    },
    [linkDraft, annotations, applyCommand, pageIndex, commitAnnotation],
  );

  const onHandlePointerDown = useCallback(
    (e: React.PointerEvent, annotation: Annotation, handle: HandlePoint['id']) => {
      e.stopPropagation();
      if (!viewport) return;
      wrapperRef.current?.setPointerCapture(e.pointerId);
      const bbox = annotationBoundsPdf(annotation);
      const pdfPt = toPdfPoint(viewport, viewportPointFromClient(e.clientX, e.clientY));
      gestureRef.current = { kind: 'resize', id: annotation.id, handle, oldBBoxPdf: bbox, currentPdf: pdfPt, original: annotation };
      scheduleFrame();
    },
    [viewport, viewportPointFromClient, scheduleFrame],
  );

  return (
    <div
      ref={wrapperRef}
      // §1.2 routing: when a text-markup tool is active the text layer owns pointer events, so
      // this whole layer opts out (widget-layer children opt back in individually).
      style={{ position: 'absolute', inset: 0, zIndex: 3, pointerEvents: interactive ? 'auto' : 'none' }}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerCancel}
      onDoubleClick={onDoubleClick}
    >
      <canvas
        ref={committedRef}
        className="annotation-canvas"
        aria-hidden="true"
        style={{
          position: 'absolute',
          inset: 0,
          zIndex: 1,
          pointerEvents: 'none',
          touchAction: interactive && activeTool !== 'select' ? 'none' : undefined,
        }}
      />
      <canvas ref={wetRef} className="wet-canvas" aria-hidden="true" style={{ position: 'absolute', inset: 0, zIndex: 2, pointerEvents: 'none' }} />
      <div className="widget-layer" style={{ position: 'absolute', inset: 0, zIndex: 3, pointerEvents: 'none' }}>
        {activeTool === 'select' &&
          viewport &&
          selectedOnPage.map((a) => {
            const bboxPdf = annotationBoundsPdf(a);
            const bboxVp = rectPdfToViewportRect(viewport, bboxPdf);
            const showHandles = a.pointsOrBounds.type !== 'quads' && !(a.tool === 'comment');
            return (
              <div key={a.id}>
                <div
                  style={{
                    position: 'absolute',
                    left: bboxVp.x,
                    top: bboxVp.y,
                    width: bboxVp.width,
                    height: bboxVp.height,
                    border: '1.5px dashed #2f6fed',
                    pointerEvents: 'none',
                  }}
                />
                {showHandles &&
                  cornerHandlePositions(bboxVp).map((h) => (
                    <div
                      key={h.id}
                      onPointerDown={(e) => onHandlePointerDown(e, a, h.id)}
                      style={{
                        position: 'absolute',
                        left: h.x - HANDLE_SIZE / 2,
                        top: h.y - HANDLE_SIZE / 2,
                        width: HANDLE_SIZE,
                        height: HANDLE_SIZE,
                        background: '#fff',
                        border: '1.5px solid #2f6fed',
                        borderRadius: 2,
                        cursor: `${h.id}-resize`,
                        pointerEvents: 'auto',
                      }}
                    />
                  ))}
              </div>
            );
          })}
        {commentDraft && (
          <CommentPopover
            draft={commentDraft}
            viewport={viewport}
            onSave={saveComment}
            onCancel={() => setCommentDraft(null)}
          />
        )}
        {linkDraft && <LinkPopover draft={linkDraft} viewport={viewport} onSave={saveLink} onCancel={() => setLinkDraft(null)} />}
      </div>
    </div>
  );
}

function rectPdfToViewportRect(viewport: ViewportLike, r: RectPts): { x: number; y: number; width: number; height: number } {
  const c1 = viewport.convertToViewportPoint(r.x, r.y);
  const c2 = viewport.convertToViewportPoint(r.x + r.width, r.y + r.height);
  return {
    x: Math.min(c1[0], c2[0]),
    y: Math.min(c1[1], c2[1]),
    width: Math.abs(c2[0] - c1[0]),
    height: Math.abs(c2[1] - c1[1]),
  };
}
