import { describe, expect, it } from 'vitest';
import type { PageSize } from '@pdfsuite/pdf-engine';
import {
  FALLBACK_PAGE_SIZE,
  clampZoom,
  estimatePageSize,
  computeOutputScale,
  effectiveRotation,
  fitPageZoom,
  fitWidthZoom,
  rotatedCssSize,
  stepZoomPercent,
} from './pageGeometry';

describe('effectiveRotation / rotatedCssSize', () => {
  it('sums intrinsic + page rotation mod 360', () => {
    const size = { width: 612, height: 792, intrinsicRotation: 90 as const };
    expect(effectiveRotation(size, { rotation: 90 })).toBe(180);
    expect(effectiveRotation(size, { rotation: 270 })).toBe(0);
  });

  it('swaps width/height for 90/270 effective rotation', () => {
    const size = { width: 612, height: 792, intrinsicRotation: 0 as const };
    expect(rotatedCssSize(size, { rotation: 90 }, 1)).toEqual({ width: 792, height: 612 });
    expect(rotatedCssSize(size, { rotation: 0 }, 2)).toEqual({ width: 1224, height: 1584 });
  });
});

describe('computeOutputScale', () => {
  it('uses dpr directly when under the pixel cap', () => {
    expect(computeOutputScale(600, 800, 2)).toBe(2);
  });

  it('clamps to the 16.7MP cap at high zoom/dpr', () => {
    const scale = computeOutputScale(2400, 3200, 3);
    expect(scale).toBeLessThan(3);
    expect(2400 * scale * (3200 * scale)).toBeLessThanOrEqual(2 ** 24 + 1);
  });
});

describe('fit modes', () => {
  it('fit-width computes zoom from container width minus margins', () => {
    const zoom = fitWidthZoom(1000, 612, 20);
    expect(zoom).toBeCloseTo((1000 - 40) / 612, 5);
  });

  it('fit-page is the min of fit-width and height-constrained zoom', () => {
    const zoom = fitPageZoom(1000, 500, 612, 792, 20);
    expect(zoom).toBeLessThanOrEqual(fitWidthZoom(1000, 612, 20));
    expect(zoom).toBeCloseTo((500 - 40) / 792, 5);
  });

  it('clamps to [0.25, 8]', () => {
    expect(clampZoom(20)).toBe(8);
    expect(clampZoom(0.01)).toBe(0.25);
  });
});

describe('stepZoomPercent', () => {
  it('steps up to the next ladder value', () => {
    expect(stepZoomPercent(100, 1)).toBe(110);
    expect(stepZoomPercent(105, 1)).toBe(110);
  });

  it('steps down to the previous ladder value', () => {
    expect(stepZoomPercent(100, -1)).toBe(90);
  });

  it('clamps at the ends of the ladder', () => {
    expect(stepZoomPercent(800, 1)).toBe(800);
    expect(stepZoomPercent(25, -1)).toBe(25);
  });
});

describe('estimatePageSize', () => {
  it('falls back to US Letter when nothing is resolved', () => {
    expect(estimatePageSize([undefined, undefined])).toEqual(FALLBACK_PAGE_SIZE);
  });

  it('returns the most common resolved size', () => {
    const a: PageSize = { width: 200, height: 300, intrinsicRotation: 0 };
    const b: PageSize = { width: 400, height: 500, intrinsicRotation: 0 };
    expect(estimatePageSize([a, b, a, undefined, a, b])).toEqual(a);
  });

  it('treats rotation as part of the size identity', () => {
    const a: PageSize = { width: 200, height: 300, intrinsicRotation: 0 };
    const b: PageSize = { width: 200, height: 300, intrinsicRotation: 90 };
    expect(estimatePageSize([b, b, a])).toEqual(b);
  });
});
