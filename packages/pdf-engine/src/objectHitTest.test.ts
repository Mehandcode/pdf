import { describe, expect, it } from 'vitest';
import type { DocObject } from '@pdfsuite/shared';
import { topmostObjectAt } from './objectHitTest';

function img(id: string, page: number, x: number, y: number, w = 20, h = 20): DocObject {
  return {
    id,
    type: 'image',
    page,
    bounds: { x, y, width: w, height: h },
    rotation: 0,
    opacity: 1,
    asset: { assetId: '00000000-0000-4000-8000-000000000000', sha256: 's', mime: 'image/png', naturalWidth: w, naturalHeight: h },
  };
}

describe('topmostObjectAt', () => {
  it('returns null when nothing is hit', () => {
    expect(topmostObjectAt([img('a', 0, 0, 0)], 0, { x: 100, y: 100 })).toBeNull();
  });

  it('ignores objects on other pages', () => {
    expect(topmostObjectAt([img('a', 1, 0, 0)], 0, { x: 5, y: 5 })).toBeNull();
  });

  it('returns the LAST (topmost) overlapping object', () => {
    const under = img('under', 0, 0, 0, 30, 30);
    const over = img('over', 0, 10, 10, 30, 30);
    const hit = topmostObjectAt([under, over], 0, { x: 15, y: 15 });
    expect(hit?.id).toBe('over');
  });

  it('tolerance grows the footprint so tiny objects stay clickable', () => {
    const tiny = img('tiny', 0, 100, 100, 1, 1); // 1pt box at (100,100)
    expect(topmostObjectAt([tiny], 0, { x: 103, y: 103 })).toBeNull(); // outside without tolerance
    expect(topmostObjectAt([tiny], 0, { x: 103, y: 103 }, 5)?.id).toBe('tiny'); // within +5pt
  });
});
