import { describe, expect, it } from 'vitest';
import { boundsToPx, clampDpi, clampRectToPage, normalizePageRotation } from './bakeGeometry';

// The four-rotation expected px rects below were derived EMPIRICALLY from pdf.js itself
// (viewport.convertToViewportPoint on a 300x400pt page with /Rotate 0/90/180/270 at scale 1):
//   rect x=30, y=50, w=100, h=20 (PDF points, lower-left) maps to
//   r=0   (300x400 bitmap): x=30,  y=330, w=100, h=20
//   r=90  (400x300 bitmap): x=50,  y=30,  w=20,  h=100
//   r=180 (300x400 bitmap): x=170, y=50,  w=100, h=20
//   r=270 (400x300 bitmap): x=330, y=170, w=20,  h=100
// These constants are what PROVE bake placement matches what the rasterizer actually rendered.
const W = 300;
const H = 400;
const RECT = { x: 30, y: 50, width: 100, height: 20 };

describe('boundsToPx — rotation-aware (pdf.js viewport convention, empirically verified)', () => {
  it('rotation 0: xPx=x, yPx=H-y-h', () => {
    expect(boundsToPx(RECT, W, H, 0, 72, 300, 400)).toEqual({ x: 30, y: 330, width: 100, height: 20 });
  });

  it('rotation 90: xPx=y, yPx=x, w/h swap', () => {
    expect(boundsToPx(RECT, W, H, 90, 72, 400, 300)).toEqual({ x: 50, y: 30, width: 20, height: 100 });
  });

  it('rotation 180: xPx=W-x-w, yPx=y', () => {
    expect(boundsToPx(RECT, W, H, 180, 72, 300, 400)).toEqual({ x: 170, y: 50, width: 100, height: 20 });
  });

  it('rotation 270: xPx=H-y-h, yPx=W-x-w, w/h swap', () => {
    expect(boundsToPx(RECT, W, H, 270, 72, 400, 300)).toEqual({ x: 330, y: 170, width: 20, height: 100 });
  });

  it('scales every rotation by dpi/72', () => {
    // dpi=144 -> scale 2; bitmap dims double too.
    expect(boundsToPx(RECT, W, H, 0, 144, 600, 800)).toEqual({ x: 60, y: 660, width: 200, height: 40 });
    expect(boundsToPx(RECT, W, H, 90, 144, 800, 600)).toEqual({ x: 100, y: 60, width: 40, height: 200 });
    expect(boundsToPx(RECT, W, H, 180, 144, 600, 800)).toEqual({ x: 340, y: 100, width: 200, height: 40 });
    expect(boundsToPx(RECT, W, H, 270, 144, 800, 600)).toEqual({ x: 660, y: 340, width: 40, height: 200 });
  });

  it('returns integer px rects at a fractional scale (dpi 200), covering the fractional rect', () => {
    const r = boundsToPx({ x: 10, y: 10, width: 10, height: 10 }, W, H, 0, 200, 834, 1112);
    // scale = 200/72 = 2.777…: x=27.78 -> floor 27; right edge 55.56 -> ceil 56
    expect(r).toEqual({ x: 27, y: 1055, width: 29, height: 29 });
  });

  it('clamps a rect that overhangs the bitmap edges (rotation 0)', () => {
    const r = boundsToPx({ x: 290, y: -5, width: 50, height: 50 }, W, H, 0, 72, 300, 400);
    expect(r).toEqual({ x: 290, y: 355, width: 10, height: 45 });
  });

  it('clamps a rect that overhangs the bitmap edges (rotation 90)', () => {
    // Raw rect sticking past the top of the page (y+h > H): rendered at r=90 it sticks past the
    // RIGHT edge of the 400x300 bitmap (xPx spans y..y+h).
    const r = boundsToPx({ x: 10, y: 380, width: 20, height: 40 }, W, H, 90, 72, 400, 300);
    expect(r).toEqual({ x: 380, y: 10, width: 20, height: 20 });
  });

  it('collapses to a zero-size rect when fully outside the bitmap', () => {
    const r = boundsToPx({ x: 1000, y: 1000, width: 10, height: 10 }, W, H, 0, 72, 300, 400);
    expect(r.width).toBe(0);
    expect(r.height).toBe(0);
  });
});

describe('clampRectToPage', () => {
  it('passes through an interior rect unchanged', () => {
    expect(clampRectToPage(RECT, W, H)).toEqual(RECT);
  });
  it('clamps each overhanging edge', () => {
    expect(clampRectToPage({ x: -10, y: -20, width: 50, height: 60 }, W, H)).toEqual({ x: 0, y: 0, width: 40, height: 40 });
    expect(clampRectToPage({ x: 280, y: 390, width: 50, height: 60 }, W, H)).toEqual({ x: 280, y: 390, width: 20, height: 10 });
  });
  it('collapses a fully-outside rect to zero size', () => {
    const r = clampRectToPage({ x: 500, y: 500, width: 10, height: 10 }, W, H);
    expect(r.width).toBe(0);
    expect(r.height).toBe(0);
  });
});

describe('normalizePageRotation', () => {
  it('normalizes any multiple of 90 (incl. negatives/overshoots) into 0|90|180|270', () => {
    expect(normalizePageRotation(0)).toBe(0);
    expect(normalizePageRotation(90)).toBe(90);
    expect(normalizePageRotation(450)).toBe(90);
    expect(normalizePageRotation(-90)).toBe(270);
    expect(normalizePageRotation(720)).toBe(0);
  });
  it('coerces non-multiples of 90 to 0 (defensive)', () => {
    expect(normalizePageRotation(45)).toBe(0);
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
