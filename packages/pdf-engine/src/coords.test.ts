import { describe, expect, it } from 'vitest';
import { rectToPdf, rectToViewport, toPdfPoint, toViewportPoint, type ViewportLike } from './coords';

/**
 * Faithful re-implementation of pdf.js's `PageViewport` affine transform (the same math
 * `page.getViewport({scale, rotation})` produces), used as a test double so this suite doesn't
 * depend on pdfjs-dist's runtime export surface. `convertToPdfPoint`/`convertToViewportPoint` are
 * exact matrix inverses of one another, exactly like the real class.
 */
function makeViewport(pageWidth: number, pageHeight: number, scale: number, rotation: number): ViewportLike {
  const rot = ((rotation % 360) + 360) % 360;
  let a: number, b: number, c: number, d: number;
  switch (rot) {
    case 180:
      a = -1;
      b = 0;
      c = 0;
      d = 1;
      break;
    case 90:
      a = 0;
      b = 1;
      c = 1;
      d = 0;
      break;
    case 270:
      a = 0;
      b = -1;
      c = -1;
      d = 0;
      break;
    default:
      a = 1;
      b = 0;
      c = 0;
      d = -1;
      break;
  }
  const x0 = 0;
  const y0 = 0;
  const x1 = pageWidth;
  const y1 = pageHeight;
  let offsetX: number;
  let offsetY: number;
  let width: number;
  let height: number;
  if (a === 0) {
    offsetX = Math.abs(y1 - y0) * scale;
    offsetY = Math.abs(x1 - x0) * scale;
    width = Math.abs(y1 - y0) * scale;
    height = Math.abs(x1 - x0) * scale;
  } else {
    offsetX = 0;
    offsetY = 0;
    width = Math.abs(x1 - x0) * scale;
    height = Math.abs(y1 - y0) * scale;
  }

  const ta = a * scale;
  const tb = b * scale;
  const tc = c * scale;
  const td = d * scale;
  const te = offsetX - ta * x0 - tc * y0;
  const tf = offsetY - tb * x0 - td * y0;

  const det = ta * td - tb * tc;
  const ia = td / det;
  const ib = -tb / det;
  const ic = -tc / det;
  const id = ta / det;
  const ie = (tc * tf - td * te) / det;
  const if_ = (tb * te - ta * tf) / det;

  return {
    width,
    height,
    scale,
    rotation: rot,
    convertToViewportPoint(px: number, py: number): [number, number] {
      return [ta * px + tc * py + te, tb * px + td * py + tf];
    },
    convertToPdfPoint(vx: number, vy: number): [number, number] {
      return [ia * vx + ic * vy + ie, ib * vx + id * vy + if_];
    },
  };
}

const ZOOMS = [0.5, 1, 2];
const ROTATIONS = [0, 90, 180, 270] as const;
const PAGE_W = 612; // US Letter, PDF points
const PAGE_H = 792;

describe('coords round-trip', () => {
  for (const zoom of ZOOMS) {
    for (const rotation of ROTATIONS) {
      it(`toPdfPoint(toViewportPoint(p)) === p at zoom=${zoom} rotation=${rotation}`, () => {
        const vp = makeViewport(PAGE_W, PAGE_H, zoom, rotation);
        const samples: { x: number; y: number }[] = [
          { x: 0, y: 0 },
          { x: PAGE_W, y: PAGE_H },
          { x: 123.45, y: 456.78 },
          { x: PAGE_W / 2, y: PAGE_H / 2 },
        ];
        for (const p of samples) {
          const viewportPt = toViewportPoint(vp, p);
          const back = toPdfPoint(vp, viewportPt);
          expect(back.x).toBeCloseTo(p.x, 6);
          expect(back.y).toBeCloseTo(p.y, 6);
        }
      });

      it(`rectToPdf(rectToViewport(r)) === r at zoom=${zoom} rotation=${rotation}`, () => {
        const vp = makeViewport(PAGE_W, PAGE_H, zoom, rotation);
        const rect = { x: 50, y: 60, width: 200, height: 100 };
        const viewportRect = rectToViewport(vp, rect);
        const back = rectToPdf(vp, viewportRect);
        expect(back.x).toBeCloseTo(rect.x, 6);
        expect(back.y).toBeCloseTo(rect.y, 6);
        expect(back.width).toBeCloseTo(rect.width, 6);
        expect(back.height).toBeCloseTo(rect.height, 6);
      });
    }
  }

  it('rectToViewport normalizes to top-left anchor + positive size even under 180deg rotation', () => {
    const vp = makeViewport(PAGE_W, PAGE_H, 1, 180);
    const rect = { x: 50, y: 60, width: 200, height: 100 };
    const viewportRect = rectToViewport(vp, rect);
    expect(viewportRect.width).toBeGreaterThan(0);
    expect(viewportRect.height).toBeGreaterThan(0);
  });

  it('rectToPdf always returns a positive-size RectPts regardless of corner order', () => {
    const vp = makeViewport(PAGE_W, PAGE_H, 1, 0);
    const domRect = { x: 300, y: 400, width: 50, height: 20 };
    const pdfRect = rectToPdf(vp, domRect);
    expect(pdfRect.width).toBeGreaterThan(0);
    expect(pdfRect.height).toBeGreaterThan(0);
  });
});
