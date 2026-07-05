// textExtraction.ts — shared pdf.js text-item extraction (02-export-compare.md §2.2 / §8.2).
// Additive file: both exportDocx.ts's `reconstructPage` and textDiff.ts's `extractPageWords` build
// on the same raw per-item extraction; factored out per the spec's "shared with §2.2" note so
// neither file duplicates the pdf.js TextItem plumbing.
import type { PDFPageProxy, TextItem, TextMarkedContent } from 'pdfjs-dist/types/src/display/api';

export interface PositionedItem {
  x: number; // transform[4]
  y: number; // transform[5] — PDF points, y-up baseline
  w: number; // item width, PDF points
  h: number; // item height (falls back to 10 if 0)
  str: string;
}

function isTextItem(item: TextItem | TextMarkedContent): item is TextItem {
  return 'str' in item;
}

/** Raw per-item extraction (skips whitespace-only items and TextMarkedContent entries). */
export async function extractPositionedText(page: PDFPageProxy): Promise<PositionedItem[]> {
  const content = await page.getTextContent();
  const items: PositionedItem[] = [];
  for (const raw of content.items) {
    if (!isTextItem(raw)) continue;
    if (raw.str.trim() === '') continue;
    items.push({
      x: raw.transform[4],
      y: raw.transform[5],
      w: raw.width,
      h: raw.height || 10,
      str: raw.str,
    });
  }
  return items;
}
