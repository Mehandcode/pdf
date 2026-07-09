// textSourceDetect.ts (WS4) — heuristic classification of a page as born-digital text vs a scan,
// per docs/superpowers/specs/2026-07-06-*: too few extracted glyph items, or too little of the
// page covered by glyph bounding boxes, means pdf.js text extraction found nothing meaningful and
// the page should instead be OCR'd. Pure; thresholds are tuned constants (not derived), documented
// below and exercised against synthetic fixtures in textSourceDetect.test.ts.
import type { PositionedItem } from './textExtraction';

export type PageTextSource = 'born-digital' | 'scanned';

/** Fewer distinct text items than this on a page -> treat as scanned, regardless of coverage
 * (a page with a handful of large decorative glyphs is still not "real" extracted body text). */
const MIN_ITEM_COUNT = 10;

/** Total glyph-bbox coverage below this fraction of the page area -> treat as scanned (e.g. a
 * scanned page with only a stamped date/signature block of live text). ~0.5% per the brief. */
const MIN_COVERAGE_RATIO = 0.005;

/**
 * Classify a page as 'born-digital' (has real, extractable text worth using directly) or
 * 'scanned' (should be routed through OCR instead). `pageAreaPt` is width*height in PDF points.
 */
export function classifyPage(items: readonly PositionedItem[], pageAreaPt: number): PageTextSource {
  if (items.length < MIN_ITEM_COUNT) return 'scanned';
  if (pageAreaPt <= 0) return 'scanned';
  const coverage = items.reduce((sum, it) => sum + it.w * it.h, 0);
  if (coverage / pageAreaPt < MIN_COVERAGE_RATIO) return 'scanned';
  return 'born-digital';
}
