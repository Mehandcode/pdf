// Pure drop-index math for the organizer's pointer-based drag-and-drop reorder
// (01-frontend-pdf-engine.md §11.1). `computeDropIndex` finds the nearest insertion gap in
// reading order (row-major grid or a single-column rail) given the current cell rects and the
// pointer position — the returned index is exactly the `to`/`insertAt` parameter pageSequence.ts's
// `movePage`/`multiMove` expect: "index in the ORIGINAL (pre-removal) array before which the
// moved block should land" (§11.3) — no adjustment needed by the caller.
export interface CellRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/**
 * Finds the cell whose center is nearest the pointer, then decides whether the drop gap is
 * before or after it: primarily by row (pointer above the cell's vertical band -> before its
 * row), then by horizontal position within the row. Clamped to `[0, cells.length]`.
 */
export function computeDropIndex(cells: readonly CellRect[], pointer: { x: number; y: number }): number {
  if (cells.length === 0) return 0;

  let bestIndex = cells.length;
  let bestDist = Infinity;
  for (let i = 0; i < cells.length; i++) {
    const c = cells[i];
    const cx = c.x + c.width / 2;
    const cy = c.y + c.height / 2;
    const dx = pointer.x - cx;
    const dy = pointer.y - cy;
    const dist = dx * dx + dy * dy;
    if (dist < bestDist) {
      bestDist = dist;
      bestIndex = pointer.x < cx ? i : i + 1;
    }
  }
  return Math.max(0, Math.min(cells.length, bestIndex));
}

/** True when a drop at `dropIndex` would be a no-op for the given moved `indices` (dropping a
 * contiguous selection back onto its own span, or any single-item drop onto itself/its neighbour). */
export function isNoopDrop(indices: readonly number[], dropIndex: number): boolean {
  if (indices.length === 0) return true;
  const sorted = [...indices].sort((a, b) => a - b);
  const isContiguous = sorted.every((v, i) => i === 0 || v === sorted[i - 1] + 1);
  if (!isContiguous) return false;
  return dropIndex >= sorted[0] && dropIndex <= sorted[sorted.length - 1] + 1;
}
