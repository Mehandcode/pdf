import { describe, expect, it } from 'vitest';
import { createManualTextObject, FONT_STACKS, growBoundsForContent } from './textGeometry';

describe('createManualTextObject', () => {
  it('creates a manual text object anchored top-left at the click point', () => {
    const obj = createManualTextObject(2, { x: 100, y: 300 });
    expect(obj.type).toBe('text');
    expect(obj.page).toBe(2);
    expect(obj.source).toBe('manual');
    expect(obj.content).toBe('');
    expect(obj.fontFamily).toBe('sans');
    expect(obj.fontSize).toBe(14);
    expect(obj.color).toBe('#111111');
    // Top-left anchored: bounds.y + bounds.height === click.y (the TOP of a top-down text box).
    expect(obj.bounds.y + obj.bounds.height).toBeCloseTo(300);
    expect(obj.bounds.x).toBeCloseTo(100);
    expect(obj.bounds.width).toBeCloseTo(160);
    expect(obj.bounds.height).toBeCloseTo(20);
  });

  it('generates a fresh uuid per call', () => {
    const a = createManualTextObject(0, { x: 0, y: 0 });
    const b = createManualTextObject(0, { x: 0, y: 0 });
    expect(a.id).not.toBe(b.id);
  });
});

describe('growBoundsForContent', () => {
  const bounds = { x: 10, y: 80, width: 160, height: 20 };

  it('returns the same bounds reference when line count has not grown', () => {
    const result = growBoundsForContent(bounds, 1, 'single line', 14, 1.2);
    expect(result).toBe(bounds);
  });

  it('grows height downward while keeping the top edge fixed', () => {
    const result = growBoundsForContent(bounds, 1, 'line one\nline two', 14, 1.2);
    const top = bounds.y + bounds.height; // 100
    const deltaH = 14 * 1.2; // one extra line
    expect(result.height).toBeCloseTo(bounds.height + deltaH);
    expect(result.y).toBeCloseTo(bounds.y - deltaH);
    expect(result.y + result.height).toBeCloseTo(top); // top stays put
    expect(result.x).toBe(bounds.x);
    expect(result.width).toBe(bounds.width);
  });

  it('accounts for multiple extra lines', () => {
    const result = growBoundsForContent(bounds, 1, 'a\nb\nc\nd', 10, 1.5);
    const deltaH = 3 * 10 * 1.5; // 3 extra lines beyond the initial 1
    expect(result.height).toBeCloseTo(bounds.height + deltaH);
  });

  it('does not shrink below the initial line count baseline (fewer lines than start -> unchanged)', () => {
    const result = growBoundsForContent(bounds, 3, 'only one line now', 14, 1.2);
    expect(result).toBe(bounds);
  });
});

describe('FONT_STACKS', () => {
  it('maps each family to a CSS stack matching the export Standard-14 fonts', () => {
    expect(FONT_STACKS.sans).toContain('Helvetica');
    expect(FONT_STACKS.serif).toContain('Times');
    expect(FONT_STACKS.mono).toContain('Courier');
  });
});
