import { describe, expect, it } from 'vitest';
import { clusterTextLines, joinLineText } from './lineClustering';

interface Item {
  x: number;
  y: number;
  w: number;
  h: number;
  str: string;
}

function item(x: number, y: number, w: number, h: number, str: string): Item {
  return { x, y, w, h, str };
}

describe('clusterTextLines', () => {
  it('returns nothing for an empty input', () => {
    expect(clusterTextLines([])).toEqual([]);
  });

  it('groups items on the same baseline into one line, sorted left-to-right', () => {
    const items = [item(100, 700, 40, 10, 'world'), item(50, 700, 45, 10, 'hello')];
    const lines = clusterTextLines(items);
    expect(lines).toHaveLength(1);
    expect(lines[0].items.map((i) => i.str)).toEqual(['hello', 'world']);
  });

  it('splits items on different baselines into separate lines, ordered top-to-bottom', () => {
    const items = [
      item(0, 686, 100, 12, 'second'),
      item(0, 700, 100, 12, 'first'),
    ];
    const lines = clusterTextLines(items);
    expect(lines).toHaveLength(2);
    expect(lines[0].items[0].str).toBe('first');
    expect(lines[1].items[0].str).toBe('second');
  });

  it('honors the baseline tolerance of max(2, 0.4*h): within tolerance clusters together', () => {
    // h=10 -> tolerance = max(2, 4) = 4. A y-delta of 3 is within tolerance.
    const items = [item(0, 700, 20, 10, 'a'), item(25, 697, 20, 10, 'b')];
    const lines = clusterTextLines(items);
    expect(lines).toHaveLength(1);
    expect(lines[0].items.map((i) => i.str)).toEqual(['a', 'b']);
  });

  it('honors the baseline tolerance of max(2, 0.4*h): outside tolerance splits into new lines', () => {
    // h=10 -> tolerance = 4. A y-delta of 5 exceeds tolerance -> new line.
    const items = [item(0, 700, 20, 10, 'a'), item(25, 695, 20, 10, 'b')];
    const lines = clusterTextLines(items);
    expect(lines).toHaveLength(2);
  });

  it('honors the tolerance floor of 2 for very small item heights', () => {
    // h=1 -> 0.4*h = 0.4, floored up to 2. A y-delta of 1.5 is within the floor.
    const items = [item(0, 700, 5, 1, 'a'), item(6, 698.5, 5, 1, 'b')];
    const lines = clusterTextLines(items);
    expect(lines).toHaveLength(1);
  });

  it('preserves multi-line reading order across a full page', () => {
    const items = [
      item(0, 600, 50, 12, 'third'),
      item(0, 700, 50, 12, 'first'),
      item(0, 650, 50, 12, 'second'),
    ];
    const lines = clusterTextLines(items);
    expect(lines.map((l) => l.items[0].str)).toEqual(['first', 'second', 'third']);
  });
});

describe('joinLineText', () => {
  it('returns an empty string for an empty line', () => {
    expect(joinLineText([])).toBe('');
  });

  it('joins adjacent glyphs with no inserted space when the gap is small', () => {
    const items = [item(0, 700, 20, 10, 'foo'), item(20, 700, 20, 10, 'bar')];
    expect(joinLineText(items)).toBe('foobar');
  });

  it('inserts a word space when the gap exceeds 0.25 * the following item height', () => {
    // h=10 -> threshold 2.5. A gap of 5 exceeds it.
    const items = [item(0, 700, 20, 10, 'hello'), item(25, 700, 20, 10, 'world')];
    expect(joinLineText(items)).toBe('hello world');
  });

  it('does not insert a space when the gap is exactly at the threshold', () => {
    // h=10 -> threshold 2.5. gap of exactly 2.5 is NOT > threshold.
    const items = [item(0, 700, 20, 10, 'ab'), item(22.5, 700, 20, 10, 'cd')];
    expect(joinLineText(items)).toBe('abcd');
  });
});
