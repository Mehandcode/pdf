import { describe, expect, it } from 'vitest';
import { fitWithinMaxDim } from './imageCodec';

describe('fitWithinMaxDim', () => {
  it('scales down a landscape image so the longest edge equals maxDim', () => {
    expect(fitWithinMaxDim(2000, 1000, 1000)).toEqual({ width: 1000, height: 500 });
  });

  it('scales down a portrait image so the longest edge equals maxDim', () => {
    expect(fitWithinMaxDim(1000, 2000, 1000)).toEqual({ width: 500, height: 1000 });
  });

  it('is a no-op when the image already fits within maxDim', () => {
    expect(fitWithinMaxDim(800, 600, 1000)).toEqual({ width: 800, height: 600 });
  });

  it('is a no-op at the exact boundary (longest edge === maxDim)', () => {
    expect(fitWithinMaxDim(1000, 400, 1000)).toEqual({ width: 1000, height: 400 });
  });

  it('never upscales when maxDim is larger than both dimensions', () => {
    expect(fitWithinMaxDim(300, 200, 4096)).toEqual({ width: 300, height: 200 });
  });

  it('passes through unchanged when maxDim is undefined', () => {
    expect(fitWithinMaxDim(1234, 5678, undefined)).toEqual({ width: 1234, height: 5678 });
  });

  it('rounds fractional results to whole pixels', () => {
    expect(fitWithinMaxDim(1001, 333, 500)).toEqual({ width: 500, height: 166 });
  });

  it('never produces a zero dimension for a very thin image', () => {
    const { width, height } = fitWithinMaxDim(10000, 1, 100);
    expect(width).toBe(100);
    expect(height).toBeGreaterThanOrEqual(1);
  });
});
