import { describe, expect, it } from 'vitest';
import { parsePageRanges } from './pageRange';

describe('parsePageRanges — grammar matrix', () => {
  it('parses "1-5,8" against pageCount>=8', () => {
    expect(parsePageRanges('1-5,8', 8)).toEqual({ ok: true, pages: [0, 1, 2, 3, 4, 7] });
  });

  it('tolerates whitespace: " 1 - 5 , 8 "', () => {
    expect(parsePageRanges(' 1 - 5 , 8 ', 8)).toEqual({ ok: true, pages: [0, 1, 2, 3, 4, 7] });
  });

  it('a single page "8"', () => {
    expect(parsePageRanges('8', 8)).toEqual({ ok: true, pages: [7] });
  });

  it('drops duplicates keeping first occurrence: "3,1-4" -> [2,0,1,3]', () => {
    expect(parsePageRanges('3,1-4', 10)).toEqual({ ok: true, pages: [2, 0, 1, 3] });
  });

  it('REVERSED for "5-2"', () => {
    expect(parsePageRanges('5-2', 10)).toEqual({ ok: false, error: { code: 'REVERSED', from: 5, to: 2 } });
  });

  it('OUT_OF_BOUNDS for "0"', () => {
    expect(parsePageRanges('0', 10)).toEqual({
      ok: false,
      error: { code: 'OUT_OF_BOUNDS', page: 0, max: 10 },
    });
  });

  it('OUT_OF_BOUNDS for "999" against a small pageCount', () => {
    expect(parsePageRanges('999', 8)).toEqual({
      ok: false,
      error: { code: 'OUT_OF_BOUNDS', page: 999, max: 8 },
    });
  });

  it('EMPTY for ""', () => {
    expect(parsePageRanges('', 10)).toEqual({ ok: false, error: { code: 'EMPTY' } });
  });

  it('EMPTY for whitespace-only input', () => {
    expect(parsePageRanges('   ', 10)).toEqual({ ok: false, error: { code: 'EMPTY' } });
  });

  it('SYNTAX for "1-" (dangling dash)', () => {
    const result = parsePageRanges('1-', 10);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe('SYNTAX');
  });

  it('SYNTAX for "a" (non-numeric)', () => {
    const result = parsePageRanges('a', 10);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toEqual({ code: 'SYNTAX', position: 0 });
  });

  it('SYNTAX for trailing junk after a valid range: "1,2x"', () => {
    const result = parsePageRanges('1,2x', 10);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toEqual({ code: 'SYNTAX', position: 3 });
  });

  it('SYNTAX for a leading comma', () => {
    const result = parsePageRanges(',1', 10);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe('SYNTAX');
  });

  it('SYNTAX for a double dash "1--5"', () => {
    const result = parsePageRanges('1--5', 10);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe('SYNTAX');
  });

  it('preserves written order across multiple ranges', () => {
    expect(parsePageRanges('8,1-3', 10)).toEqual({ ok: true, pages: [7, 0, 1, 2] });
  });

  it('rejects a signed number ("-5")', () => {
    const result = parsePageRanges('-5', 10);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe('SYNTAX');
  });

  it('a single-page range where from===to is valid ("4-4")', () => {
    expect(parsePageRanges('4-4', 10)).toEqual({ ok: true, pages: [3] });
  });
});
