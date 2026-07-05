// Pure page-layout math (01-frontend-pdf-engine.md §1.3 sizing/DPR, §3.1 zoom/fit modes).
// Framework-free so it's directly unit-testable.
import type { PageSize } from '@pdfsuite/pdf-engine';
import type { PageRef } from '@pdfsuite/shared';

export const MIN_ZOOM = 0.25;
export const MAX_ZOOM = 8;
export const ZOOM_STEPS = [25, 33, 50, 67, 75, 90, 100, 110, 125, 150, 175, 200, 250, 300, 400, 800];
export const MAX_CANVAS_PIXELS = 2 ** 24; // ~16.7 MP (§1.3)
export const FIT_MARGIN = 24;

export function clampZoom(z: number): number {
  return Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, z));
}

/** `(intrinsicRotation + pageRef.rotation) % 360` (§5 render-time viewport). */
export function effectiveRotation(size: PageSize, pageRef: Pick<PageRef, 'rotation'>): 0 | 90 | 180 | 270 {
  return (((size.intrinsicRotation + pageRef.rotation) % 360) as 0 | 90 | 180 | 270);
}

/** CSS-px size of a page shell at a given zoom, accounting for rotation swapping width/height. */
export function rotatedCssSize(
  size: PageSize,
  pageRef: Pick<PageRef, 'rotation'>,
  zoom: number,
): { width: number; height: number } {
  const rotation = effectiveRotation(size, pageRef);
  const swapped = rotation === 90 || rotation === 270;
  return {
    width: (swapped ? size.height : size.width) * zoom,
    height: (swapped ? size.width : size.height) * zoom,
  };
}

/** `outputScale = min(dpr, capFor(page))` (§1.3) — clamps backing-store pixel area to the cap. */
export function computeOutputScale(cssWidth: number, cssHeight: number, dpr: number): number {
  if (cssWidth <= 0 || cssHeight <= 0) return dpr;
  const cap = Math.sqrt(MAX_CANVAS_PIXELS / (cssWidth * cssHeight));
  return Math.min(dpr, cap);
}

/** `zoom = (containerW - 2*MARGIN) / maxRotatedPageWidthPts`, clamped (§3.1 fit-width). */
export function fitWidthZoom(containerWidth: number, maxRotatedPageWidthPts: number, margin = FIT_MARGIN): number {
  if (maxRotatedPageWidthPts <= 0) return 1;
  return clampZoom((containerWidth - 2 * margin) / maxRotatedPageWidthPts);
}

/** `zoom = min(fitWidthZoom, (containerH - 2*MARGIN) / rotatedHeightPts(currentPage))` (§3.1 fit-page). */
export function fitPageZoom(
  containerWidth: number,
  containerHeight: number,
  maxRotatedPageWidthPts: number,
  currentRotatedHeightPts: number,
  margin = FIT_MARGIN,
): number {
  const fw = fitWidthZoom(containerWidth, maxRotatedPageWidthPts, margin);
  if (currentRotatedHeightPts <= 0) return fw;
  return Math.min(fw, clampZoom((containerHeight - 2 * margin) / currentRotatedHeightPts));
}

export const FALLBACK_PAGE_SIZE: PageSize = { width: 612, height: 792, intrinsicRotation: 0 };

/** Most common resolved size — the layout estimate for unresolved pages (§2.1). */
export function estimatePageSize(sizes: readonly (PageSize | undefined)[]): PageSize {
  const counts = new Map<string, { size: PageSize; n: number }>();
  for (const s of sizes) {
    if (!s) continue;
    const key = `${s.width}x${s.height}x${s.intrinsicRotation}`;
    const e = counts.get(key);
    if (e) e.n += 1;
    else counts.set(key, { size: s, n: 1 });
  }
  let best: PageSize = FALLBACK_PAGE_SIZE;
  let bestN = 0;
  for (const { size, n } of counts.values()) {
    if (n > bestN) {
      best = size;
      bestN = n;
    }
  }
  return best;
}

/** Next/previous value in the discrete `%` zoom step ladder (NavBar +/- buttons, §3.1). */
export function stepZoomPercent(currentPercent: number, direction: 1 | -1): number {
  if (direction > 0) {
    const next = ZOOM_STEPS.find((s) => s > currentPercent + 0.001);
    return next ?? ZOOM_STEPS[ZOOM_STEPS.length - 1];
  }
  const steps = [...ZOOM_STEPS].reverse();
  const prev = steps.find((s) => s < currentPercent - 0.001);
  return prev ?? ZOOM_STEPS[0];
}
