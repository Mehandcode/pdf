import { describe, expect, it, vi } from 'vitest';
import { ThumbnailCache, type BitmapLike } from './thumbnailCache';

function fakeBitmap(width: number, height: number): BitmapLike & { closed: boolean } {
  const b = { width, height, closed: false, close: vi.fn() };
  b.close = vi.fn(() => {
    b.closed = true;
  });
  return b;
}

describe('ThumbnailCache', () => {
  it('stores and retrieves by key', () => {
    const cache = new ThumbnailCache();
    const bmp = fakeBitmap(10, 10);
    cache.set('doc:0', bmp);
    expect(cache.get('doc:0')).toBe(bmp);
    expect(cache.size).toBe(1);
  });

  it('evicts least-recently-used entries beyond maxEntries', () => {
    const cache = new ThumbnailCache({ maxEntries: 2, maxBytes: Number.MAX_SAFE_INTEGER });
    const a = fakeBitmap(1, 1);
    const b = fakeBitmap(1, 1);
    const c = fakeBitmap(1, 1);
    cache.set('a', a);
    cache.set('b', b);
    cache.set('c', c); // evicts 'a' (oldest, never re-touched)
    expect(cache.has('a')).toBe(false);
    expect(a.closed).toBe(true);
    expect(cache.has('b')).toBe(true);
    expect(cache.has('c')).toBe(true);
    expect(cache.size).toBe(2);
  });

  it('touching an entry via get() protects it from LRU eviction', () => {
    const cache = new ThumbnailCache({ maxEntries: 2, maxBytes: Number.MAX_SAFE_INTEGER });
    const a = fakeBitmap(1, 1);
    const b = fakeBitmap(1, 1);
    const c = fakeBitmap(1, 1);
    cache.set('a', a);
    cache.set('b', b);
    cache.get('a'); // bump 'a' to most-recently-used
    cache.set('c', c); // now 'b' is the oldest -> evicted
    expect(cache.has('a')).toBe(true);
    expect(cache.has('b')).toBe(false);
    expect(b.closed).toBe(true);
  });

  it('evicts by byte budget', () => {
    const cache = new ThumbnailCache({ maxEntries: 100, maxBytes: 300 }); // 300-byte budget
    const big = fakeBitmap(10, 10); // 10*10*4 = 400 bytes > 300-byte budget
    cache.set('big', big);
    expect(cache.has('big')).toBe(false);
    expect(big.closed).toBe(true);
  });

  it('keeps entries within the byte budget', () => {
    const cache = new ThumbnailCache({ maxEntries: 100, maxBytes: 1000 });
    const a = fakeBitmap(10, 10); // 400 bytes
    const b = fakeBitmap(10, 10); // 400 bytes, total 800 <= 1000
    cache.set('a', a);
    cache.set('b', b);
    expect(cache.has('a')).toBe(true);
    expect(cache.has('b')).toBe(true);
  });

  it('re-setting the same key closes the previous bitmap', () => {
    const cache = new ThumbnailCache();
    const a1 = fakeBitmap(1, 1);
    const a2 = fakeBitmap(1, 1);
    cache.set('a', a1);
    cache.set('a', a2);
    expect(a1.closed).toBe(true);
    expect(cache.get('a')).toBe(a2);
  });

  it('clear() closes everything', () => {
    const cache = new ThumbnailCache();
    const a = fakeBitmap(1, 1);
    const b = fakeBitmap(1, 1);
    cache.set('a', a);
    cache.set('b', b);
    cache.clear();
    expect(a.closed).toBe(true);
    expect(b.closed).toBe(true);
    expect(cache.size).toBe(0);
  });
});
