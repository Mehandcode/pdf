// exportDocx.ts — text-only DOCX export (02-export-compare.md §2).
// Annotations are NOT exported (text-content only); `PageRef.rotation` is ignored (text order is
// rotation-independent in extraction space).
import { Document, Packer, Paragraph, TextRun } from 'docx';
import type { PageRef } from '@pdfsuite/shared';
import type { DocMetadata } from './exportPdf';
import type { DocumentRegistry } from './docSource';
import { ExportError } from './errors';
import { planSelection } from './planSelection';
import { extractPositionedText, type PositionedItem } from './textExtraction';
import { createYieldState, maybeYield } from './yield';

export interface ExportDocxInput {
  registry: DocumentRegistry;
  pages: PageRef[];
  selection?: number[];
  docMetadata: DocMetadata;
  onProgress?: (p: { phase: 'extract' | 'build'; done: number; total: number }) => void;
  signal?: AbortSignal;
}

function mean(values: readonly number[]): number {
  return values.reduce((s, v) => s + v, 0) / values.length;
}

function median(values: readonly number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? (sorted[mid - 1] + sorted[mid]) / 2 : sorted[mid];
}

function collapseWhitespace(s: string): string {
  return s.replace(/\s+/g, ' ').trim();
}

interface Line {
  y: number;
  toks: PositionedItem[];
}

/**
 * pdf.js text items -> paragraphs, via line clustering (by baseline y) + paragraph heuristics
 * (vertical whitespace break or fresh indent). Pure; unit-tested with synthetic item fixtures.
 */
export function reconstructPage(items: readonly PositionedItem[]): string[] {
  if (items.length === 0) return [];

  const sorted = [...items].sort((a, b) => b.y - a.y || a.x - b.x);
  const lines: Line[] = [];
  for (const t of sorted) {
    const last = lines[lines.length - 1];
    if (last && Math.abs(t.y - last.y) <= Math.max(2, 0.4 * t.h)) {
      last.toks.push(t);
      last.y = mean(last.toks.map((tok) => tok.y));
    } else {
      lines.push({ y: t.y, toks: [t] });
    }
  }

  const lineTexts: { text: string; x0: number; y: number }[] = [];
  for (const line of lines) {
    line.toks.sort((a, b) => a.x - b.x);
    let text = line.toks[0].str;
    for (let i = 1; i < line.toks.length; i++) {
      const prev = line.toks[i - 1];
      const cur = line.toks[i];
      const gap = cur.x - (prev.x + prev.w);
      text += (gap > 0.25 * cur.h ? ' ' : '') + cur.str;
    }
    lineTexts.push({ text: collapseWhitespace(text), x0: line.toks[0].x, y: line.y });
  }

  const gaps: number[] = [];
  for (let i = 1; i < lineTexts.length; i++) gaps.push(lineTexts[i - 1].y - lineTexts[i].y);
  const g = gaps.length > 0 ? median(gaps) : 14;

  const charWidths = sorted.map((t) => t.w / Math.max(1, t.str.length));
  const medianCharWidth = charWidths.length > 0 ? median(charWidths) : 6;

  const paras: string[] = [];
  let cur: string[] = [];
  for (let i = 0; i < lineTexts.length; i++) {
    const line = lineTexts[i];
    const newPara =
      i > 0 &&
      (gaps[i - 1] > 1.5 * g || line.x0 - lineTexts[i - 1].x0 > 1.5 * medianCharWidth);
    if (newPara && cur.length > 0) {
      paras.push(cur.join(' '));
      cur = [];
    }
    cur.push(line.text);
  }
  if (cur.length > 0) paras.push(cur.join(' '));
  return paras;
}

export async function exportDocx(input: ExportDocxInput): Promise<Blob> {
  const { registry, pages, selection, docMetadata, onProgress, signal } = input;
  const plan = planSelection(pages, [], selection);
  const yieldState = createYieldState();

  const pagesOfParagraphs: string[][] = [];
  for (let i = 0; i < plan.orderedRefs.length; i++) {
    const { ref } = plan.orderedRefs[i];
    const source = registry.get(ref.documentId);
    const pdfjsPage = await source.pdfjs.getPage(ref.sourcePageIndex + 1);
    const items = await extractPositionedText(pdfjsPage);
    let paras = reconstructPage(items);
    if (paras.length === 0) {
      paras = [`[Page ${i + 1} contains no extractable text]`];
    }
    pagesOfParagraphs.push(paras);
    onProgress?.({ phase: 'extract', done: i + 1, total: plan.orderedRefs.length });
    await maybeYield(yieldState, signal);
  }

  const allEmpty = pagesOfParagraphs.every(
    (paras) => paras.length === 1 && /^\[Page \d+ contains no extractable text]$/.test(paras[0]),
  );
  if (allEmpty) throw new ExportError('EMPTY_TEXT');

  const children: Paragraph[] = [];
  pagesOfParagraphs.forEach((paras, i) => {
    paras.forEach((p, j) => {
      children.push(
        new Paragraph({
          children: [new TextRun(p)],
          pageBreakBefore: j === 0 && i > 0,
        }),
      );
    });
  });

  const doc = new Document({
    creator: docMetadata.author ?? 'PDFSuite',
    title: docMetadata.title,
    subject: docMetadata.subject,
    keywords: docMetadata.keywords,
    sections: [{ properties: {}, children }],
  });

  onProgress?.({ phase: 'build', done: 0, total: 1 });
  const blob = await Packer.toBlob(doc);
  onProgress?.({ phase: 'build', done: 1, total: 1 });
  return blob;
}
