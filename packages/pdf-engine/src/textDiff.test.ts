import { describe, expect, it } from 'vitest';
import type { PDFDocumentProxy, PDFPageProxy } from 'pdfjs-dist';
import {
  coalesce,
  computeCounts,
  computeTextDiff,
  diffPagePair,
  extractPageWords,
  spanToSide,
  type PageWords,
  type WordToken,
} from './textDiff';

function buildPageWords(words: string[], y = 700): PageWords {
  let x = 0;
  const tokens: WordToken[] = [];
  for (const w of words) {
    const width = w.length * 6;
    tokens.push({ text: w, rect: { x, y, width, height: 12 } });
    x += width + 6;
  }
  const offsets: number[] = [];
  let acc = 0;
  for (const t of tokens) {
    offsets.push(acc);
    acc += t.text.length + 1;
  }
  const joined = tokens.map((t) => t.text).join(' ');
  return { words: tokens, joined, offsets, size: { width: 600, height: 800 } };
}

describe('spanToSide', () => {
  it('maps a char span to the correct word range and merges rects on the same line', () => {
    const pw = buildPageWords(['the', 'quick', 'brown', 'fox']);
    // "quick brown" is words[1..2]
    const start = pw.offsets[1];
    const end = pw.offsets[2] + 'brown'.length;
    const side = spanToSide(pw, [start, end]);
    expect(side.startWord).toBe(1);
    expect(side.endWord).toBe(2);
    // invariant: concatenating words[i..j] with single spaces contains the span text
    const covered = pw.words.slice(side.startWord, side.endWord + 1).map((w) => w.text).join(' ');
    expect(covered).toBe('quick brown');
    // merged into one rect (same line, small gaps) within the page box
    expect(side.rects.length).toBeGreaterThanOrEqual(1);
    for (const r of side.rects) {
      expect(r.x).toBeGreaterThanOrEqual(0);
      expect(r.y).toBeGreaterThanOrEqual(0);
      expect(r.x + r.width).toBeLessThanOrEqual(pw.size.width);
    }
  });
});

describe('diffPagePair + coalesce + computeCounts — known fixture', () => {
  it('reports two "changed" pairs and zero isolated added/removed for two word substitutions', async () => {
    const a = buildPageWords(['the', 'cat', 'sat', 'on', 'the', 'mat']);
    const b = buildPageWords(['the', 'dog', 'sat', 'on', 'the', 'rug']);
    let id = 0;
    const { hunks } = await diffPagePair(a, b, 0, () => id++);
    coalesce(hunks);
    const counts = computeCounts(hunks);
    expect(counts).toEqual({ added: 0, removed: 0, changed: 2 });

    const deleteCat = hunks.find((h) => h.op === 'delete' && h.text === 'cat')!;
    expect(deleteCat.a?.startWord).toBe(1);
    expect(deleteCat.a?.endWord).toBe(1);
    expect(deleteCat.changePartner).not.toBeNull();
  });

  it('reports one "added" hunk for a pure insertion, zero removed/changed', async () => {
    const a = buildPageWords(['alpha', 'beta']);
    const b = buildPageWords(['alpha', 'beta', 'gamma']);
    let id = 0;
    const { hunks } = await diffPagePair(a, b, 0, () => id++);
    coalesce(hunks);
    expect(computeCounts(hunks)).toEqual({ added: 1, removed: 0, changed: 0 });
  });

  it('reports one "removed" hunk for a pure deletion, zero added/changed', async () => {
    const a = buildPageWords(['alpha', 'beta', 'gamma']);
    const b = buildPageWords(['alpha', 'beta']);
    let id = 0;
    const { hunks } = await diffPagePair(a, b, 0, () => id++);
    coalesce(hunks);
    expect(computeCounts(hunks)).toEqual({ added: 0, removed: 1, changed: 0 });
  });

  it('identical text yields zero non-equal hunks', async () => {
    const a = buildPageWords(['no', 'changes', 'here']);
    const b = buildPageWords(['no', 'changes', 'here']);
    let id = 0;
    const { hunks } = await diffPagePair(a, b, 0, () => id++);
    expect(hunks.every((h) => h.op === 'equal')).toBe(true);
  });

  it('a whole-page insert (aWords null) degenerates to one insert hunk covering all of B', async () => {
    const b = buildPageWords(['brand', 'new', 'page']);
    let id = 0;
    const { hunks } = await diffPagePair(null, b, 0, () => id++);
    const inserts = hunks.filter((h) => h.op === 'insert');
    expect(inserts).toHaveLength(1);
    expect(inserts[0].b?.startWord).toBe(0);
    expect(inserts[0].b?.endWord).toBe(b.words.length - 1);
    expect(inserts[0].a).toBeNull();
  });
});

function fakePage(items: { str: string; x: number; y: number; w: number; h: number }[]): PDFPageProxy {
  return {
    getViewport: () => ({ width: 600, height: 800 }),
    getTextContent: async () => ({
      items: items.map((it) => ({
        str: it.str,
        dir: 'ltr',
        transform: [1, 0, 0, 1, it.x, it.y],
        width: it.w,
        height: it.h,
        fontName: 'F1',
        hasEOL: false,
      })),
      styles: {},
      lang: null,
    }),
  } as unknown as PDFPageProxy;
}

function fakePdf(pages: PDFPageProxy[]): PDFDocumentProxy {
  return { getPage: async (n: number) => pages[n - 1] } as unknown as PDFDocumentProxy;
}

describe('extractPageWords — whitespace-normalization stability', () => {
  it('produces the same joined text whether words share one item (multi-space) or separate items (wide gap)', async () => {
    const multiSpaceItem = fakePdf([
      fakePage([{ str: 'hello   world', x: 0, y: 700, w: 100, h: 12 }]),
    ]);
    const separateItems = fakePdf([
      fakePage([
        { str: 'hello', x: 0, y: 700, w: 40, h: 12 },
        { str: 'world', x: 200, y: 700, w: 40, h: 12 },
      ]),
    ]);
    const pw1 = await extractPageWords(multiSpaceItem, 0);
    const pw2 = await extractPageWords(separateItems, 0);
    expect(pw1.joined).toBe('hello world');
    expect(pw2.joined).toBe('hello world');
  });
});

describe('computeTextDiff — cancellation', () => {
  it('rejects CANCELLED when the signal is already aborted, before any pair is processed', async () => {
    const controller = new AbortController();
    controller.abort();
    const a = fakePdf([fakePage([{ str: 'x', x: 0, y: 0, w: 10, h: 10 }])]);
    const b = fakePdf([fakePage([{ str: 'y', x: 0, y: 0, w: 10, h: 10 }])]);
    await expect(
      computeTextDiff({ a, b, pairing: [{ pairIndex: 0, aPage: 0, bPage: 0 }], signal: controller.signal }),
    ).rejects.toThrow();
  });

  it('computes a full DiffResult end-to-end across a small pairing', async () => {
    const a = fakePdf([fakePage([{ str: 'same text here', x: 0, y: 700, w: 100, h: 12 }])]);
    const b = fakePdf([fakePage([{ str: 'same text there', x: 0, y: 700, w: 100, h: 12 }])]);
    const result = await computeTextDiff({ a, b, pairing: [{ pairIndex: 0, aPage: 0, bPage: 0 }] });
    expect(result.pagePairs).toHaveLength(1);
    expect(result.pagePairs[0].status).toBe('ready');
    expect(result.counts.changed).toBeGreaterThanOrEqual(1);
  });
});
