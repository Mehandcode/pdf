import { describe, expect, it } from 'vitest';
import { boundsToPx, clampDpi } from './bakeGeometry';

describe('boundsToPx', () => {
  it('maps a PDF-point rect to top-left pixel space at scale dpi/72', () => {
    // page 300x400pt, dpi 72 -> scale 1. Rect at (20,300, w=50,h=20) lower-left.
    const rect = boundsToPx({ x: 20, y: 300, width: 50, height: 20 }, 400, 72, 300, 400);
    // yPx = (400 - (300+20)) * 1 = 80
    expect(rect).toEqual({ x: 20, y: 80, width: 50, height: 20 });
  });

  it('scales with dpi', () => {
    const rect = boundsToPx({ x: 10, y: 10, width: 10, height: 10 }, 400, 144, 600, 800); // scale=2
    expect(rect).toEqual({ x: 20, y: (400 - 20) * 2, width: 20, height: 20 });
  });

  it('clamps a rect that overhangs the right/bottom bitmap edge', () => {
    const rect = boundsToPx({ x: 290, y: -5, width: 50, height: 50 }, 400, 72, 300, 400);
    // x: 290..340 clamped to 290..300 (width 10); y (top-left) = (400-(-5+50))=355..405 clamped to 355..400 (height 45)
    expect(rect.x).toBe(290);
    expect(rect.width).toBe(10);
    expect(rect.y).toBe(355);
    expect(rect.height).toBe(45);
  });

  it('clamps a rect that overhangs the left/top bitmap edge to zero-or-more', () => {
    const rect = boundsToPx({ x: -20, y: 390, width: 40, height: 40 }, 400, 72, 300, 400);
    // x: -20..20 clamped to 0..20 (width 20); yPx = (400-(390+40)) = -30..(-30+40=10) clamped 0..10
    expect(rect.x).toBe(0);
    expect(rect.width).toBe(20);
    expect(rect.y).toBe(0);
    expect(rect.height).toBe(10);
  });

  it('collapses to a zero-size rect when fully outside the bitmap', () => {
    const rect = boundsToPx({ x: 1000, y: 1000, width: 10, height: 10 }, 400, 72, 300, 400);
    expect(rect.width).toBe(0);
    expect(rect.height).toBe(0);
  });
});

describe('clampDpi', () => {
  it('defaults to 200', () => {
    expect(clampDpi(undefined)).toBe(200);
  });
  it('clamps below 150 up to 150', () => {
    expect(clampDpi(72)).toBe(150);
  });
  it('clamps above 300 down to 300', () => {
    expect(clampDpi(600)).toBe(300);
  });
  it('passes through an in-range value', () => {
    expect(clampDpi(220)).toBe(220);
  });
});
