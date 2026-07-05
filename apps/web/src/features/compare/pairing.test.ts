import { describe, expect, it } from 'vitest';
import type { Hunk } from '@pdfsuite/pdf-engine';
import { buildPagePairing, buildStops } from './pairing';

describe('buildPagePairing', () => {
  it('zips equal-length ranges by position', () => {
    expect(buildPagePairing([0, 1, 2], [0, 1, 2])).toEqual([
      { pairIndex: 0, aPage: 0, bPage: 0 },
      { pairIndex: 1, aPage: 1, bPage: 1 },
      { pairIndex: 2, aPage: 2, bPage: 2 },
    ]);
  });

  it('pads the shorter side with null (whole-page insert/delete)', () => {
    expect(buildPagePairing([0, 1], [0, 1, 2])).toEqual([
      { pairIndex: 0, aPage: 0, bPage: 0 },
      { pairIndex: 1, aPage: 1, bPage: 1 },
      { pairIndex: 2, aPage: null, bPage: 2 },
    ]);
  });

  it('handles an empty side entirely', () => {
    expect(buildPagePairing([], [0, 1])).toEqual([
      { pairIndex: 0, aPage: null, bPage: 0 },
      { pairIndex: 1, aPage: null, bPage: 1 },
    ]);
  });
});

function hunk(partial: Partial<Hunk> & Pick<Hunk, 'id' | 'op'>): Hunk {
  return {
    pairIndex: 0,
    text: '',
    a: null,
    b: null,
    changePartner: null,
    ...partial,
  };
}

describe('buildStops', () => {
  it('skips equal hunks', () => {
    const hunks = [hunk({ id: 0, op: 'equal' }), hunk({ id: 1, op: 'insert' })];
    expect(buildStops(hunks)).toEqual([1]);
  });

  it('collapses a delete+insert changePartner pair into one stop', () => {
    const hunks = [
      hunk({ id: 0, op: 'equal' }),
      hunk({ id: 1, op: 'delete', changePartner: 2 }),
      hunk({ id: 2, op: 'insert', changePartner: 1 }),
      hunk({ id: 3, op: 'equal' }),
      hunk({ id: 4, op: 'insert', changePartner: null }),
    ];
    expect(buildStops(hunks)).toEqual([1, 4]);
  });

  it('preserves document order across multiple pairs', () => {
    const hunks = [
      hunk({ id: 0, op: 'delete', pairIndex: 0, changePartner: null }),
      hunk({ id: 1, op: 'insert', pairIndex: 1, changePartner: null }),
      hunk({ id: 2, op: 'delete', pairIndex: 2, changePartner: null }),
    ];
    expect(buildStops(hunks)).toEqual([0, 1, 2]);
  });

  it('returns an empty list when every hunk is equal', () => {
    expect(buildStops([hunk({ id: 0, op: 'equal' })])).toEqual([]);
  });
});
