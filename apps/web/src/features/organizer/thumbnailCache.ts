// Thumbnail LRU cache (01-frontend-pdf-engine.md §11.2). Keyed `${documentId}:${sourcePageIndex}`
// — rotation and position are deliberately NOT in the key (rotation is a CSS transform on the
// rendered element; duplicated pages share the cache entry for free). Cap: 120 entries or 32 MB
// (`bitmap.width*height*4` accounting); evicts least-recently-used, closing evicted bitmaps.
export interface BitmapLike {
  width: number;
  height: number;
  close(): void;
}

export interface ThumbnailCacheOptions {
  maxEntries?: number;
  maxBytes?: number;
}

const DEFAULT_MAX_ENTRIES = 120;
const DEFAULT_MAX_BYTES = 32 * 1024 * 1024;

function sizeOf(b: BitmapLike): number {
  return b.width * b.height * 4;
}

export class ThumbnailCache<B extends BitmapLike = BitmapLike> {
  private readonly map = new Map<string, B>(); // insertion order == recency order
  private bytes = 0;
  private readonly maxEntries: number;
  private readonly maxBytes: number;

  constructor(opts: ThumbnailCacheOptions = {}) {
    this.maxEntries = opts.maxEntries ?? DEFAULT_MAX_ENTRIES;
    this.maxBytes = opts.maxBytes ?? DEFAULT_MAX_BYTES;
  }

  get(key: string): B | undefined {
    const v = this.map.get(key);
    if (v !== undefined) {
      // Bump recency: delete + re-set moves it to the end (Map iteration order).
      this.map.delete(key);
      this.map.set(key, v);
    }
    return v;
  }

  has(key: string): boolean {
    return this.map.has(key);
  }

  set(key: string, bitmap: B): void {
    const existing = this.map.get(key);
    if (existing !== undefined) {
      this.bytes -= sizeOf(existing);
      this.map.delete(key);
      if (existing !== bitmap) existing.close();
    }
    this.map.set(key, bitmap);
    this.bytes += sizeOf(bitmap);
    this.evict();
  }

  private evict(): void {
    while (this.map.size > 0 && (this.map.size > this.maxEntries || this.bytes > this.maxBytes)) {
      const oldestKey = this.map.keys().next().value as string;
      const victim = this.map.get(oldestKey)!;
      this.map.delete(oldestKey);
      this.bytes -= sizeOf(victim);
      victim.close();
    }
  }

  get size(): number {
    return this.map.size;
  }

  get totalBytes(): number {
    return this.bytes;
  }

  clear(): void {
    for (const b of this.map.values()) b.close();
    this.map.clear();
    this.bytes = 0;
  }
}
