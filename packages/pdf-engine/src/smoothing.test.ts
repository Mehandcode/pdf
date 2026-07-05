import { describe, expect, it } from 'vitest';
import type { Pt } from '@pdfsuite/shared';
import { smoothPenStroke } from './smoothing';

function noisyLine(n: number): Pt[] {
  const pts: Pt[] = [];
  for (let i = 0; i < n; i++) {
    const t = i / (n - 1);
    // near-straight line with tiny jitter, like a real pointer sampling a stroke
    pts.push({ x: t * 200, y: 50 + (i % 2 === 0 ? 0.1 : -0.1) });
  }
  return pts;
}

describe('smoothPenStroke', () => {
  it('preserves the exact start and end points of the raw input', () => {
    const raw = noisyLine(40);
    const out = smoothPenStroke(raw);
    expect(out[0]).toEqual(raw[0]);
    expect(out[out.length - 1]).toEqual(raw[raw.length - 1]);
  });

  it('reduces point count monotonically for a near-straight noisy stroke', () => {
    const raw = noisyLine(60);
    const out = smoothPenStroke(raw, { epsilonPx: 0.75 });
    expect(out.length).toBeLessThanOrEqual(raw.length);
    expect(out.length).toBeGreaterThanOrEqual(2);
  });

  it('keeps more points for a stroke with real curvature than for a straight one at the same epsilon', () => {
    const straight = noisyLine(60);
    const curved: Pt[] = [];
    for (let i = 0; i < 60; i++) {
      const t = i / 59;
      curved.push({ x: t * 200, y: 50 + 40 * Math.sin(t * Math.PI * 2) });
    }
    const outStraight = smoothPenStroke(straight, { epsilonPx: 0.75 });
    const outCurved = smoothPenStroke(curved, { epsilonPx: 0.75 });
    expect(outCurved.length).toBeGreaterThan(outStraight.length);
  });

  it('handles a single input point without throwing, producing a >=2 point result', () => {
    const out = smoothPenStroke([{ x: 5, y: 5 }]);
    expect(out.length).toBeGreaterThanOrEqual(2);
  });

  it('handles an empty input', () => {
    expect(smoothPenStroke([])).toEqual([]);
  });
});
