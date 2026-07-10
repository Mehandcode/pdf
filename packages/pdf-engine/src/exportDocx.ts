// exportDocx.ts — text-only DOCX export (02-export-compare.md §2).
// Annotations are NOT exported (text-content only); `PageRef.rotation` is ignored (text order is
// rotation-independent in extraction space).
import { Document, Packer, Paragraph, TextRun } from 'docx';
import type { DocObject, PageRef } from '@pdfsuite/shared';
import type { DocMetadata } from './exportPdf';
import type { DocumentRegistry } from './docSource';
import { ExportError } from './errors';
import { clusterTextLines, joinLineText } from './lineClustering';
import { planSelection } from './planSelection';
import { extractPositionedText, type PositionedItem } from './textExtraction';
import { createYieldState, maybeYield } from './yield';

export interface ExportDocxInput {
  registry: DocumentRegistry;
  pages: PageRef[];
  selection?: number[];
  /** WS3/WS4 page objects — passed so the redaction guard below can see them. DOCX exports text
   * content only (no image/blur/text-object rendering), but a redaction in scope is a hard error:
   * DOCX cannot honor redaction's destruction guarantee, so exporting would leak the "redacted"
   * text. The dialog also disables DOCX in that case; this engine-level guard is the backstop. */
  objects?: DocObject[];
  docMetadata: DocMetadata;
  onProgress?: (p: { phase: 'extract' | 'build'; done: number; total: number }) => void;
  signal?: AbortSignal;
}

function median(values: readonly number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? (sorted[mid - 1] + sorted[mid]) / 2 : sorted[mid];
}

function collapseWhitespace(s: string): string {
  return s.replace(/\s+/g, ' ').trim();
}

/**
 * pdf.js text items -> paragraphs, via line clustering (by baseline y, `lineClustering.ts`) +
 * paragraph heuristics (vertical whitespace break or fresh indent). Pure; unit-tested with
 * synthetic item fixtures.
 */
export function reconstructPage(items: readonly PositionedItem[]): string[] {
  if (items.length === 0) return [];

  const lines = clusterTextLines(items);
  const lineTexts: { text: string; x0: number; y: number }[] = lines.map((line) => ({
    text: collapseWhitespace(joinLineText(line.items)),
    x0: line.items[0].x,
    y: line.y,
  }));

  const gaps: number[] = [];
  for (let i = 1; i < lineTexts.length; i++) gaps.push(lineTexts[i - 1].y - lineTexts[i].y);
  const g = gaps.length > 0 ? median(gaps) : 14;

  const charWidths = items.map((t) => t.w / Math.max(1, t.str.length));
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
  const { registry, pages, selection, objects = [], docMetadata, onProgress, signal } = input;
  const plan = planSelection(pages, [], selection, objects);
  const yieldState = createYieldState();

  // Redaction guard (mirrors exportPdf's RASTERIZER_REQUIRED fail-fast): a redaction object in
  // the export scope makes DOCX export unsafe — the extracted text would include exactly the
  // content the user marked for destruction. Selection-aware: a selection excluding every
  // redacted page exports fine.
  for (const list of plan.objectsByOutputIndex.values()) {
    for (const o of list) {
      if (o.type === 'redaction') {
        throw new ExportError('REDACTION_UNSUPPORTED', 'DOCX export cannot honor redactions — export as PDF instead.');
      }
    }
  }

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
