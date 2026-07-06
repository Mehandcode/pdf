// objectGeometry.ts (WS2) — pure geometry for movable/resizable/rotatable page objects (images
// now; text/blur/redaction later). All in PDF-point space, lower-left origin (§5.2.1). Framework-
// free + Node-unit-testable; the web ObjectLayer converts to/from the viewport via coords.ts.
import type { Pt, RectPts } from '@pdfsuite/shared';

export const MIN_OBJECT_DIM = 4; // PDF points — smallest allowed object edge

export type HandleId = 'nw' | 'ne' | 'sw' | 'se';

export function objectCenter(b: RectPts): Pt {
  return { x: b.x + b.width / 2, y: b.y + b.height / 2 };
}

/** Move: translate the bounds by (dx, dy). */
export function translateBounds(b: RectPts, dx: number, dy: number): RectPts {
  return { ...b, x: b.x + dx, y: b.y + dy };
}

/** The four corner handles in PDF points (the UI maps these to the viewport). */
export function cornerHandlesPdf(b: RectPts): { id: HandleId; x: number; y: number }[] {
  return [
    { id: 'sw', x: b.x, y: b.y },
    { id: 'se', x: b.x + b.width, y: b.y },
    { id: 'nw', x: b.x, y: b.y + b.height },
    { id: 'ne', x: b.x + b.width, y: b.y + b.height },
  ];
}

const OPPOSITE: Record<HandleId, HandleId> = { nw: 'se', ne: 'sw', sw: 'ne', se: 'nw' };

function cornerOf(b: RectPts, id: HandleId): Pt {
  switch (id) {
    case 'sw':
      return { x: b.x, y: b.y };
    case 'se':
      return { x: b.x + b.width, y: b.y };
    case 'nw':
      return { x: b.x, y: b.y + b.height };
    case 'ne':
      return { x: b.x + b.width, y: b.y + b.height };
  }
}

/**
 * New bounds after dragging one corner `handle` to `(newX, newY)` with the opposite corner pinned.
 * Enforces a minimum size; `aspectLock` preserves the original width:height ratio.
 */
export function resizeBounds(
  b: RectPts,
  handle: HandleId,
  newX: number,
  newY: number,
  aspectLock = false,
): RectPts {
  const pinned = cornerOf(b, OPPOSITE[handle]);
  let free: Pt = { x: newX, y: newY };

  if (aspectLock && b.width > 0 && b.height > 0) {
    const ratio = b.height / b.width; // height per unit width
    const w = Math.abs(free.x - pinned.x);
    const h = Math.abs(free.y - pinned.y);
    // Scale to the axis that grew more, preserving ratio.
    const useW = w >= h / ratio ? w : h / ratio;
    const signX = free.x >= pinned.x ? 1 : -1;
    const signY = free.y >= pinned.y ? 1 : -1;
    free = { x: pinned.x + signX * useW, y: pinned.y + signY * useW * ratio };
  }

  const x = Math.min(pinned.x, free.x);
  const y = Math.min(pinned.y, free.y);
  const width = Math.max(MIN_OBJECT_DIM, Math.abs(free.x - pinned.x));
  const height = Math.max(MIN_OBJECT_DIM, Math.abs(free.y - pinned.y));
  return { x, y, width, height };
}

/** Rotate point `p` clockwise by `deg` around center `c` (y-up). */
function rotateCW(p: Pt, c: Pt, deg: number): Pt {
  const r = (deg * Math.PI) / 180;
  const cos = Math.cos(r);
  const sin = Math.sin(r);
  const dx = p.x - c.x;
  const dy = p.y - c.y;
  return { x: c.x + dx * cos + dy * sin, y: c.y - dx * sin + dy * cos };
}

/** Whether `p` is inside a bounds rotated clockwise by `rotationDeg` about its center. */
export function pointInBoundsRotated(b: RectPts, rotationDeg: number, p: Pt): boolean {
  const local = rotationDeg === 0 ? p : rotateCW(p, objectCenter(b), -rotationDeg);
  return local.x >= b.x && local.x <= b.x + b.width && local.y >= b.y && local.y <= b.y + b.height;
}
