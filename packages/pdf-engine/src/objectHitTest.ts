// objectHitTest.ts (WS2) — pick the topmost page object under a point. Objects paint in array
// order (later = on top), so we scan in reverse and return the first hit. Pure + Node-testable.
import type { DocObject, Pt } from '@pdfsuite/shared';
import { pointInBoundsRotated } from './objectGeometry';

/** Bounds of any DocObject variant (all current variants carry `bounds`). */
export function objectBounds(o: DocObject): DocObject['bounds'] {
  return o.bounds;
}

/**
 * Topmost object on `page` whose (rotation-aware) footprint contains `pt`, or null. `tolerancePdf`
 * grows each object's footprint outward (PDF points) so small objects stay clickable.
 */
export function topmostObjectAt(
  objects: readonly DocObject[],
  page: number,
  pt: Pt,
  tolerancePdf = 0,
): DocObject | null {
  for (let i = objects.length - 1; i >= 0; i--) {
    const o = objects[i];
    if (o.page !== page) continue;
    const b =
      tolerancePdf > 0
        ? { x: o.bounds.x - tolerancePdf, y: o.bounds.y - tolerancePdf, width: o.bounds.width + 2 * tolerancePdf, height: o.bounds.height + 2 * tolerancePdf }
        : o.bounds;
    // Only image objects carry a rotation; regions (blur/redaction) are axis-aligned.
    const rotation = 'rotation' in o ? o.rotation : 0;
    if (pointInBoundsRotated(b, rotation, pt)) return o;
  }
  return null;
}
