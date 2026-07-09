import { describe, expect, it } from 'vitest';
import type { PositionedItem } from './textExtraction';
import { classifyPage } from './textSourceDetect';

// Letter page in PDF points.
const PAGE_AREA_PT = 612 * 792; // 484,704

function item(x: number, y: number, w: number, h: number, str = 'x'): PositionedItem {
  return { x, y, w, h, str };
}

describe('classifyPage', () => {
  it('classifies a dense, text-rich page as born-digital', () => {
    // 200 word-ish items, each 30x10pt -> 60,000pt^2 coverage, well over the 10-item / 0.5% floors.
    const items: PositionedItem[] = [];
    for (let i = 0; i < 200; i++) {
      items.push(item((i % 20) * 30, 700 - Math.floor(i / 20) * 12, 30, 10, 'word'));
    }
    expect(classifyPage(items, PAGE_AREA_PT)).toBe('born-digital');
  });

  it('classifies an empty page (no items at all) as scanned', () => {
    expect(classifyPage([], PAGE_AREA_PT)).toBe('scanned');
  });

  it('classifies a page with a handful of items but negligible coverage as scanned (e.g. a stamped date)', () => {
    // 15 items (passes the >=10 count floor) but each tiny -> total coverage well under 0.5%.
    const items: PositionedItem[] = [];
    for (let i = 0; i < 15; i++) items.push(item(i * 6, 700, 5, 2, 'x'));
    const totalArea = 15 * 5 * 2; // 150pt^2
    expect(totalArea / PAGE_AREA_PT).toBeLessThan(0.005);
    expect(classifyPage(items, PAGE_AREA_PT)).toBe('scanned');
  });

  it('classifies a page with fewer than 10 items as scanned even if those items are large', () => {
    // 5 large items -> coverage is high, but item count alone trips the scanned heuristic.
    const items: PositionedItem[] = [];
    for (let i = 0; i < 5; i++) items.push(item(i * 100, 700, 90, 90, 'BIG'));
    const totalArea = 5 * 90 * 90;
    expect(totalArea / PAGE_AREA_PT).toBeGreaterThan(0.005);
    expect(classifyPage(items, PAGE_AREA_PT)).toBe('scanned');
  });

  it('treats a non-positive page area as scanned rather than dividing by zero', () => {
    const items: PositionedItem[] = [];
    for (let i = 0; i < 20; i++) items.push(item(i * 10, 700, 30, 10, 'word'));
    expect(classifyPage(items, 0)).toBe('scanned');
  });
});
