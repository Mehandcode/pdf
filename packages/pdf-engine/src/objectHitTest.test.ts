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

function text(id: string, page: number, x: number, y: number, w = 20, h = 20): DocObject {
  return {
    id,
    type: 'text',
    page,
    bounds: { x, y, width: w, height: h },
    content: 'hi',
    fontFamily: 'sans',
    fontSize: 12,
    bold: false,
    italic: false,
    color: '#000000',
    align: 'left',
    lineHeight: 1.2,
    opacity: 1,
    source: 'manual',
  };
}

describe('topmostObjectAt', () => {
  it('hit-tests text objects axis-aligned like other bounds variants (no rotation field)', () => {
    const t = text('t', 0, 10, 10, 30, 30);
    expect(topmostObjectAt([t], 0, { x: 15, y: 15 })?.id).toBe('t');
    expect(topmostObjectAt([t], 0, { x: 200, y: 200 })).toBeNull();
  });

  it('a text object on top of an image wins the hit-test', () => {
    const under = img('under-img', 0, 0, 0, 40, 40);
    const over = text('over-text', 0, 5, 5, 40, 40);
    expect(topmostObjectAt([under, over], 0, { x: 20, y: 20 })?.id).toBe('over-text');
  });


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
