// Pure per-tool gesture geometry (01-frontend-pdf-engine.md §6, §7.1). Framework-free helpers used
// by `AnnotationLayer.tsx`'s pointer handlers; kept separate so the math is Node-unit-testable
// without a DOM/canvas.
import type { Pt } from '@pdfsuite/shared';
import type { DOMRectLike } from '@pdfsuite/pdf-engine';

/** Two arbitrary drag corners -> a normalized top-left-anchored rect (viewport space). */
export function normalizeRect(a: Pt, b: Pt): DOMRectLike {
  return {
    x: Math.min(a.x, b.x),
    y: Math.min(a.y, b.y),
    width: Math.abs(b.x - a.x),
    height: Math.abs(b.y - a.y),
  };
}

/** §6 common rule: drag gestures shorter than 3 CSS px are discarded as accidental taps. */
export function exceedsDragThreshold(start: Pt, cur: Pt, thresholdPx = 3): boolean {
  return Math.hypot(cur.x - start.x, cur.y - start.y) > thresholdPx;
}

/**
 * Line tool Shift-constraint (§6 `line`): snap the endpoint to the nearest 45° multiple around
 * `start`, preserving the drag length.
 */
export function snapLineEndpoint(start: Pt, cur: Pt): Pt {
  const dx = cur.x - start.x;
  const dy = cur.y - start.y;
  const theta = Math.atan2(dy, dx);
  const snapped = Math.round(theta / (Math.PI / 4)) * (Math.PI / 4);
  const len = Math.hypot(dx, dy);
  return { x: start.x + len * Math.cos(snapped), y: start.y + len * Math.sin(snapped) };
}

/**
 * Merge `getClientRects()`-derived line-fragment rects that overlap vertically by >= 60% of the
 * shorter rect's height into a single union rect (§6 text-highlight/underline/strikeout).
 */
export function mergeLineFragments(rects: readonly DOMRectLike[]): DOMRectLike[] {
  const filtered = rects.filter((r) => r.width > 0 && r.height > 0);
  const sorted = [...filtered].sort((a, b) => a.y - b.y);
  const merged: DOMRectLike[] = [];
  for (const r of sorted) {
    const last = merged[merged.length - 1];
    if (last) {
      const overlapTop = Math.max(last.y, r.y);
      const overlapBottom = Math.min(last.y + last.height, r.y + r.height);
      const overlap = Math.max(0, overlapBottom - overlapTop);
      const minHeight = Math.min(last.height, r.height);
      if (minHeight > 0 && overlap / minHeight >= 0.6) {
        const x = Math.min(last.x, r.x);
        const y = Math.min(last.y, r.y);
        const right = Math.max(last.x + last.width, r.x + r.width);
        const bottom = Math.max(last.y + last.height, r.y + r.height);
        merged[merged.length - 1] = { x, y, width: right - x, height: bottom - y };
        continue;
      }
    }
    merged.push({ ...r });
  }
  return merged;
}

/**
 * Continuous eraser drag sampling (§7.1): linearly interpolate circle centers between successive
 * pointer positions at spacing `<= radius/2` so `eraseAt` sees no gaps larger than half the radius.
 */
export function sampleAlongSegment(a: Pt, b: Pt, spacing: number): Pt[] {
  const dist = Math.hypot(b.x - a.x, b.y - a.y);
  if (dist === 0) return [b];
  const safeSpacing = Math.max(spacing, 1e-6);
  const steps = Math.max(1, Math.ceil(dist / safeSpacing));
  const pts: Pt[] = [];
  for (let i = 1; i <= steps; i++) {
    const t = i / steps;
    pts.push({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });
  }
  return pts;
}

/** Clamp a fixed-size anchor box (comment) so it stays inside the page bounds. */
export function clampBoxInsidePage(
  box: DOMRectLike,
  pageWidth: number,
  pageHeight: number,
): DOMRectLike {
  const x = Math.min(Math.max(box.x, 0), Math.max(0, pageWidth - box.width));
  const y = Math.min(Math.max(box.y, 0), Math.max(0, pageHeight - box.height));
  return { x, y, width: box.width, height: box.height };
}
