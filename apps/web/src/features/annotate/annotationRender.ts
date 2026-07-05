// Canvas draw routines for committed/wet-ink annotation rendering (01-frontend-pdf-engine.md §1.4,
// §6 per-tool render rules). Pure w.r.t. inputs but necessarily touches `CanvasRenderingContext2D`
// (not unit-testable under jsdom, which has no real canvas — §14/§15 "browser-runtime territory").
// Kept isolated here so everything else in the annotate feature stays test-friendly.
import type { ViewportLike } from '@pdfsuite/pdf-engine';
import { rectToViewport, toViewportPoint } from '@pdfsuite/pdf-engine';
import type { Annotation } from '@pdfsuite/shared';

const imageCache = new Map<string, HTMLImageElement>();

/** Returns the cached, already-loaded image for a data URI, or `undefined` while it loads (in
 * which case `onLoaded` fires once decoding completes so the caller can request a redraw). */
export function getOrLoadImage(dataUri: string, onLoaded: () => void): HTMLImageElement | undefined {
  const cached = imageCache.get(dataUri);
  if (cached) return cached.complete && cached.naturalWidth > 0 ? cached : undefined;
  const img = new Image();
  img.onload = () => onLoaded();
  img.src = dataUri;
  imageCache.set(dataUri, img);
  return undefined;
}

function drawCommentGlyph(ctx: CanvasRenderingContext2D, r: { x: number; y: number; width: number; height: number }, color: string): void {
  const cx = r.x + r.width / 2;
  const cy = r.y + r.height / 2;
  const radius = Math.max(4, Math.min(r.width, r.height) / 2);
  ctx.beginPath();
  ctx.fillStyle = color;
  ctx.arc(cx, cy, radius, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = '#ffffff';
  ctx.font = `${Math.round(radius)}px sans-serif`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText('!', cx, cy + 1);
}

function drawPolyline(ctx: CanvasRenderingContext2D, vp: ViewportLike, a: Annotation): void {
  if (a.pointsOrBounds.type !== 'points') return;
  const pts = a.pointsOrBounds.points.map((p) => toViewportPoint(vp, p));
  if (pts.length === 0) return;
  ctx.strokeStyle = a.color;
  ctx.lineWidth = Math.max(0.75, a.thickness * vp.scale);
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  if (pts.length === 1) {
    ctx.beginPath();
    ctx.arc(pts[0].x, pts[0].y, ctx.lineWidth / 2, 0, Math.PI * 2);
    ctx.fillStyle = a.color;
    ctx.fill();
    return;
  }
  ctx.beginPath();
  ctx.moveTo(pts[0].x, pts[0].y);
  for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i].x, pts[i].y);
  ctx.stroke();
}

function drawBounds(ctx: CanvasRenderingContext2D, vp: ViewportLike, a: Annotation, onImageLoaded: () => void): void {
  if (a.pointsOrBounds.type !== 'bounds') return;
  const r = rectToViewport(vp, a.pointsOrBounds);

  if (a.tool === 'comment') {
    drawCommentGlyph(ctx, r, a.color);
    return;
  }
  if (a.tool === 'link') {
    ctx.save();
    ctx.strokeStyle = a.color;
    ctx.setLineDash([4, 3]);
    ctx.lineWidth = 1;
    ctx.strokeRect(r.x, r.y, r.width, r.height);
    ctx.restore();
    return;
  }
  if (a.tool === 'signature' && a.content) {
    const img = getOrLoadImage(a.content, onImageLoaded);
    if (img) ctx.drawImage(img, r.x, r.y, r.width, r.height);
    return;
  }
  // rect (§8.2/A-RECT: `fill===true` -> filled; absent/false -> hollow)
  if (a.fill) {
    ctx.fillStyle = a.color;
    ctx.fillRect(r.x, r.y, r.width, r.height);
    if (a.thickness > 0) {
      ctx.strokeStyle = a.color;
      ctx.lineWidth = Math.max(0.5, a.thickness * vp.scale);
      ctx.strokeRect(r.x, r.y, r.width, r.height);
    }
  } else {
    ctx.strokeStyle = a.color;
    ctx.lineWidth = Math.max(0.75, a.thickness * vp.scale);
    ctx.strokeRect(r.x, r.y, r.width, r.height);
  }
}

function drawQuads(ctx: CanvasRenderingContext2D, vp: ViewportLike, a: Annotation): void {
  if (a.pointsOrBounds.type !== 'quads') return;
  const rects = a.pointsOrBounds.rects.map((q) => rectToViewport(vp, q));
  if (a.tool === 'text-highlight') {
    ctx.fillStyle = a.color;
    for (const r of rects) ctx.fillRect(r.x, r.y, r.width, r.height);
    return;
  }
  ctx.strokeStyle = a.color;
  ctx.lineWidth = Math.max(0.75, a.thickness * vp.scale);
  for (const r of rects) {
    ctx.beginPath();
    if (a.tool === 'text-underline') {
      ctx.moveTo(r.x, r.y + r.height);
      ctx.lineTo(r.x + r.width, r.y + r.height);
    } else {
      const midY = r.y + r.height / 2;
      ctx.moveTo(r.x, midY);
      ctx.lineTo(r.x + r.width, midY);
    }
    ctx.stroke();
  }
}

/** Draws one committed annotation onto `ctx` (viewport-space; caller has already set the
 * outputScale transform, §1.3). `onImageLoaded` is invoked once for signature images that were
 * not yet decoded, so the caller can re-invalidate the committed layer. */
export function drawAnnotation(ctx: CanvasRenderingContext2D, vp: ViewportLike, a: Annotation, onImageLoaded: () => void): void {
  ctx.save();
  ctx.globalAlpha = a.opacity;
  if (a.tool === 'highlighter') ctx.globalCompositeOperation = 'multiply';
  if (a.pointsOrBounds.type === 'points') drawPolyline(ctx, vp, a);
  else if (a.pointsOrBounds.type === 'bounds') drawBounds(ctx, vp, a, onImageLoaded);
  else drawQuads(ctx, vp, a);
  ctx.restore();
}

/** Full committed-layer redraw (§1.4): highlighters first so `multiply` stacking is stable, then
 * everything else in paint order. */
export function drawCommittedLayer(
  ctx: CanvasRenderingContext2D,
  vp: ViewportLike,
  cssWidth: number,
  cssHeight: number,
  outputScale: number,
  annotations: readonly Annotation[],
  onImageLoaded: () => void,
): void {
  ctx.setTransform(outputScale, 0, 0, outputScale, 0, 0);
  ctx.clearRect(0, 0, cssWidth, cssHeight);
  const highlighters = annotations.filter((a) => a.tool === 'highlighter');
  const rest = annotations.filter((a) => a.tool !== 'highlighter');
  for (const a of highlighters) drawAnnotation(ctx, vp, a, onImageLoaded);
  for (const a of rest) drawAnnotation(ctx, vp, a, onImageLoaded);
}

/** Eraser circle cursor (§7), drawn into the wet-ink canvas alongside any in-progress gesture. */
export function drawEraserCursor(ctx: CanvasRenderingContext2D, x: number, y: number, radiusPx: number): void {
  ctx.save();
  ctx.strokeStyle = 'rgba(0,0,0,0.6)';
  ctx.lineWidth = 1;
  ctx.setLineDash([3, 2]);
  ctx.beginPath();
  ctx.arc(x, y, radiusPx, 0, Math.PI * 2);
  ctx.stroke();
  ctx.restore();
}
