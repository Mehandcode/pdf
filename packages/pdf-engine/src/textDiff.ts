// textDiff.ts — text diff engine (02-export-compare.md §8). Types in §8.1 are PINNED.
import { diffWordsWithSpace } from 'diff';
import type { PDFDocumentProxy } from 'pdfjs-dist';
import { ExportError } from './errors';
import { extractPositionedText } from './textExtraction';
import { createYieldState, maybeYield } from './yield';

// ---- §8.1 canonical result types (PINNED) ----
export interface DiffRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export type DiffOp = 'equal' | 'insert' | 'delete';

export interface HunkSide {
  startWord: number; // inclusive word-token index on this side's page
  endWord: number; // inclusive
  startChar: number; // [startChar, endChar) into this side's normalized page text
  endChar: number;
  rects: DiffRect[]; // on-page highlight rectangles (line-merged, §8.5)
}

export interface Hunk {
  id: number; // 0..n-1, global, ordered: by pairIndex then document position
  pairIndex: number;
  op: DiffOp;
  text: string;
  a: HunkSide | null; // null iff op === 'insert'
  b: HunkSide | null; // null iff op === 'delete'
  changePartner: number | null; // Hunk.id of the adjacent opposite-op hunk ("changed" pair), else null
}

export interface PagePair {
  pairIndex: number;
  aPage: number | null; // 0-based page index in doc A; null = page exists only in B
  bPage: number | null;
  aSize: { width: number; height: number } | null;
  bSize: { width: number; height: number } | null;
  hunkIds: number[]; // hunks of this pair, in document order — ONLY non-equal hunks (nav targets)
  status: 'pending' | 'ready' | 'error';
}

export interface DiffCounts {
  added: number;
  removed: number;
  changed: number;
}

export interface DiffResult {
  pagePairs: PagePair[];
  hunks: Hunk[]; // all non-equal hunks first-class; equal hunks included for unified-view context
  counts: DiffCounts;
}

/**
 * Pairing pages across the two ranges (02-export-compare.md §6.3). Co-located here (rather than
 * an apps/web-only compare-setup module) since `computeTextDiff` needs the type and it has no UI
 * dependencies — a plain data shape shared by pdf-engine and the compare feature.
 */
export interface PagePairing {
  pairIndex: number;
  aPage: number | null;
  bPage: number | null;
}

// ---- §8.2 word extraction with positions ----
export interface WordToken {
  text: string;
  rect: DiffRect;
}

export interface PageWords {
  words: WordToken[];
  joined: string; // normalized page text: words joined by single ' '
  offsets: number[]; // offsets[i] = char offset of words[i].text within joined
  size: { width: number; height: number };
}

function normalizeWord(word: string): string {
  return word.normalize('NFC').replace(/\s+/g, ' ');
}

function splitWords(str: string): { s: number; e: number; word: string }[] {
  const out: { s: number; e: number; word: string }[] = [];
  const re = /\S+/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(str)) !== null) {
    out.push({ s: m.index, e: m.index + m[0].length, word: m[0] });
  }
  return out;
}

export async function extractPageWords(pdf: PDFDocumentProxy, pageIndex0: number): Promise<PageWords> {
  const page = await pdf.getPage(pageIndex0 + 1);
  const viewport = page.getViewport({ scale: 1 });
  const items = await extractPositionedText(page);

  const words: WordToken[] = [];
  for (const it of items) {
    for (const { s, e, word } of splitWords(it.str)) {
      const len = it.str.length || 1;
      const wx = it.x + it.w * (s / len);
      const ww = it.w * ((e - s) / len);
      words.push({
        text: normalizeWord(word),
        rect: { x: wx, y: it.y - 0.2 * it.h, width: ww, height: 1.2 * it.h },
      });
    }
  }

  const offsets: number[] = [];
  let acc = 0;
  for (const w of words) {
    offsets.push(acc);
    acc += w.text.length + 1;
  }
  const joined = words.map((w) => w.text).join(' ');

  return { words, joined, offsets, size: { width: viewport.width, height: viewport.height } };
}

function estimateSpaceWidth(pw: PageWords): number {
  if (pw.words.length === 0) return 1;
  const widths = pw.words.map((w) => w.rect.width / Math.max(1, w.text.length));
  const sorted = [...widths].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)] || 1;
}

/** Span (char offsets into `pw.joined`) -> on-page rectangles, merged per visual line (§8.5). */
export function spanToSide(pw: PageWords, span: readonly [number, number]): HunkSide {
  const [s, e] = span;
  if (pw.words.length === 0) {
    return { startWord: 0, endWord: -1, startChar: s, endChar: e, rects: [] };
  }

  // greatest index with offsets[i] <= s
  let i = 0;
  for (let k = 0; k < pw.offsets.length; k++) {
    if (pw.offsets[k] <= s) i = k;
    else break;
  }
  // skip leading separator: if s lands past this word's text, advance
  if (pw.offsets[i] + pw.words[i].text.length <= s && i < pw.words.length - 1) i += 1;

  // greatest index with offsets[j] < e
  let j = i;
  for (let k = 0; k < pw.offsets.length; k++) {
    if (pw.offsets[k] < e) j = k;
    else break;
  }
  j = Math.max(i, j);

  const rects: DiffRect[] = [];
  const spaceWidth = estimateSpaceWidth(pw);
  for (let k = i; k <= j; k++) {
    const w = pw.words[k];
    const last = rects[rects.length - 1];
    if (
      last &&
      Math.abs(w.rect.y - last.y) < 0.5 * last.height &&
      w.rect.x - (last.x + last.width) < 2 * spaceWidth
    ) {
      last.width = w.rect.x + w.rect.width - last.x;
      last.height = Math.max(last.height, w.rect.height);
    } else {
      rects.push({ ...w.rect });
    }
  }

  return { startWord: i, endWord: j, startChar: s, endChar: e, rects };
}

// ---- §8.3 per-pair diff ----
export async function diffPagePair(
  aWords: PageWords | null,
  bWords: PageWords | null,
  pairIndex: number,
  nextHunkId: () => number,
): Promise<{ hunks: Hunk[] }> {
  const aText = aWords?.joined ?? '';
  const bText = bWords?.joined ?? '';
  const parts = diffWordsWithSpace(aText, bText);

  let aCur = 0;
  let bCur = 0;
  const hunks: Hunk[] = [];

  for (const part of parts) {
    const len = part.value.length;
    let aSpan: [number, number] | null = null;
    let bSpan: [number, number] | null = null;
    if (!part.added) {
      aSpan = [aCur, aCur + len];
      aCur += len;
    }
    if (!part.removed) {
      bSpan = [bCur, bCur + len];
      bCur += len;
    }
    if (part.value.trim() === '') continue;

    const op: DiffOp = part.added ? 'insert' : part.removed ? 'delete' : 'equal';
    hunks.push({
      id: nextHunkId(),
      pairIndex,
      op,
      text: part.value.trim(),
      a: aSpan && aWords ? spanToSide(aWords, aSpan) : null,
      b: bSpan && bWords ? spanToSide(bWords, bSpan) : null,
      changePartner: null,
    });
  }

  return { hunks };
}

// ---- §8.6 change coalescing + counts ----
export function coalesce(hunks: Hunk[]): void {
  const byPair = new Map<number, Hunk[]>();
  for (const h of hunks) {
    const arr = byPair.get(h.pairIndex);
    if (arr) arr.push(h);
    else byPair.set(h.pairIndex, [h]);
  }
  for (const arr of byPair.values()) {
    const nonEqual = arr.filter((h) => h.op !== 'equal');
    for (let i = 0; i < nonEqual.length - 1; i++) {
      const h1 = nonEqual[i];
      const h2 = nonEqual[i + 1];
      if (h1.op === 'delete' && h2.op === 'insert' && h1.changePartner === null && h2.changePartner === null) {
        h1.changePartner = h2.id;
        h2.changePartner = h1.id;
      }
    }
  }
}

export function computeCounts(hunks: readonly Hunk[]): DiffCounts {
  let added = 0;
  let removed = 0;
  const partneredCounted = new Set<number>();
  for (const h of hunks) {
    if (h.op === 'insert' && h.changePartner === null) added++;
    if (h.op === 'delete' && h.changePartner === null) removed++;
  }
  let changed = 0;
  for (const h of hunks) {
    if (h.changePartner !== null && !partneredCounted.has(h.id)) {
      partneredCounted.add(h.id);
      partneredCounted.add(h.changePartner);
      changed++;
    }
  }
  return { added, removed, changed };
}

// ---- §8.7 top-level engine entry ----
export interface TextDiffInput {
  a: PDFDocumentProxy;
  b: PDFDocumentProxy;
  pairing: PagePairing[];
  onPairDone?: (pairIndex: number, partial: DiffResult) => void;
  signal?: AbortSignal;
}

async function getCached(
  cache: Map<number, PageWords>,
  page: number,
  fn: (i: number) => Promise<PageWords>,
): Promise<PageWords> {
  const cached = cache.get(page);
  if (cached) return cached;
  const value = await fn(page);
  cache.set(page, value);
  return value;
}

export async function computeTextDiff(input: TextDiffInput): Promise<DiffResult> {
  const { a, b, pairing, onPairDone, signal } = input;
  const yieldState = createYieldState();
  const pagePairs: PagePair[] = [];
  const hunks: Hunk[] = [];
  let nextId = 0;
  const nextHunkId = (): number => {
    const id = nextId;
    nextId += 1;
    return id;
  };
  const cacheA = new Map<number, PageWords>();
  const cacheB = new Map<number, PageWords>();

  for (const pair of pairing) {
    if (signal?.aborted) throw new ExportError('CANCELLED');

    const aWords = pair.aPage !== null ? await getCached(cacheA, pair.aPage, (i) => extractPageWords(a, i)) : null;
    const bWords = pair.bPage !== null ? await getCached(cacheB, pair.bPage, (i) => extractPageWords(b, i)) : null;

    const { hunks: pairHunks } = await diffPagePair(aWords, bWords, pair.pairIndex, nextHunkId);
    hunks.push(...pairHunks);

    pagePairs.push({
      pairIndex: pair.pairIndex,
      aPage: pair.aPage,
      bPage: pair.bPage,
      aSize: aWords?.size ?? null,
      bSize: bWords?.size ?? null,
      hunkIds: pairHunks.filter((h) => h.op !== 'equal').map((h) => h.id),
      status: 'ready',
    });

    if (onPairDone) {
      coalesce(hunks);
      onPairDone(pair.pairIndex, {
        pagePairs: pagePairs.slice(),
        hunks: hunks.slice(),
        counts: computeCounts(hunks),
      });
    }
    await maybeYield(yieldState, signal);
  }

  coalesce(hunks);
  return { pagePairs, hunks, counts: computeCounts(hunks) };
}
