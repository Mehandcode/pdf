// ocrGeometry.ts (WS4) — pure OCR geometry: pixel bbox -> PDF-point rect, font-size estimate, and
// word-to-line clustering. Mirrors exportDocx.ts's `reconstructPage` clustering approach (cluster
// by baseline/vertical-center proximity) but in pixel space, and unlike `reconstructPage` OCR
// words are already whitespace-segmented so lines just join word text with single spaces (no
// gap-width heuristic needed). No Tesseract/browser dependency — see ocr.ts for the pipeline that
// produces `OcrWord[]` from a real OCR worker.
import type { RectPts } from '@pdfsuite/shared';
import type { PageRotation } from './bakeGeometry';

/** One OCR word result, tesseract.js-shaped: `bbox` is in image PIXELS, TOP-LEFT origin (y grows
 * downward), matching tesseract.js's `data.words[].bbox`. `confidence` is tesseract's native 0-100
 * scale (NOT yet normalized to 0-1 — that happens in buildTextObjectsFromOcr, ocr.ts). */
export interface OcrWord {
  text: string;
  confidence: number; // 0..100
  bbox: { x0: number; y0: number; x1: number; y1: number }; // px, top-left origin
}

/** One reconstructed line of OCR words, already in PDF-point space (ready to become a TextObject). */
export interface OcrLine {
  text: string; // words joined by single spaces, in reading order
  bounds: RectPts; // PDF points, lower-left origin — union of the line's word rects
  fontSizePt: number;
  confidence: number; // 0..100 — min of the line's word confidences (see MIN below for why)
}

/** Smallest width/height (PDF points) a converted rect is allowed to collapse to. A zero-area rect
 * would fail `RectPtsSchema`'s `.positive()` width/height — this only bites on degenerate
 * (zero-size) OCR bboxes, which are pathological input, not the common case. */
const MIN_DIM_PT = 0.01;

const FONT_SIZE_MIN_PT = 4;
const FONT_SIZE_MAX_PT = 200;
/** Empirical cap-height-to-box-height ratio: a tesseract word bbox is roughly ascender-to-descender
 * tall, and typeset font size is conventionally ~1.33x that measured cap height, i.e. ~0.75x the
 * full bbox height converts back to a font size that looks right when re-set. */
const FONT_SIZE_TO_BOX_HEIGHT_RATIO = 0.75;

/** Two words are on the same line if their vertical centers are within this fraction of a word's
 * pixel height of each other (mirrors reconstructPage's `Math.max(2, 0.4 * h)` baseline-diff test,
 * adapted to bbox-center distance since OCR gives a box, not a single baseline). */
const LINE_CLUSTER_HEIGHT_RATIO = 0.4;
const LINE_CLUSTER_MIN_PX = 2;

/**
 * Convert one tesseract-style pixel bbox (top-left origin, IN THE RENDERED BITMAP FRAME — which
 * has the page's EFFECTIVE rotation baked in, see `renderPdfPageToImageData`) to a PDF-point rect
 * in the RAW (unrotated, Rotate=0-reference) page frame that stored `bounds` live in (§5.2.1
 * "stored coordinates are never rotated").
 *
 * `pageWidthPt`/`pageHeightPt` are the RAW (unrotated) page dimensions — same convention as
 * `bakeGeometry.boundsToPx`. This is that function's exact INVERSE: `boundsToPx` maps a raw-frame
 * PDF-point rect to a rotated-frame pixel rect for baking blur/redaction; this maps a
 * rotated-frame pixel bbox (what Tesseract sees) back to a raw-frame PDF-point rect (what
 * `TextObject.bounds` must store). The four cases mirror `boundsToPx`'s documented formulas,
 * solved for the raw-frame variables instead of the rotated-frame ones.
 */
export function wordBoxToPdfRect(
  bbox: OcrWord['bbox'],
  renderScale: number,
  pageWidthPt: number,
  pageHeightPt: number,
  rotation: PageRotation = 0,
): RectPts {
  // Rotated-bitmap-frame point-space values (top-left origin, pre-rotation-inverse).
  const xPt = bbox.x0 / renderScale;
  const yPtTop = bbox.y0 / renderScale;
  const wPt = Math.max(MIN_DIM_PT, (bbox.x1 - bbox.x0) / renderScale);
  const hPt = Math.max(MIN_DIM_PT, (bbox.y1 - bbox.y0) / renderScale);

  let x: number;
  let y: number;
  let width: number;
  let height: number;
  switch (rotation) {
    case 90:
      y = xPt;
      x = yPtTop;
      height = wPt;
      width = hPt;
      break;
    case 180:
      width = wPt;
      height = hPt;
      x = pageWidthPt - xPt - wPt;
      y = yPtTop;
      break;
    case 270:
      height = wPt;
      width = hPt;
      y = pageHeightPt - xPt - wPt;
      x = pageWidthPt - yPtTop - hPt;
      break;
    default:
      x = xPt;
      width = wPt;
      height = hPt;
      y = pageHeightPt - yPtTop - hPt;
      break;
  }
  return { x, y, width: Math.max(MIN_DIM_PT, width), height: Math.max(MIN_DIM_PT, height) };
}

/** Estimate a font size (PDF points) from a word/line box height in pixels, clamped to a sane
 * printable range [4, 200]pt. */
export function estimateFontSize(bboxHeightPx: number, renderScale: number): number {
  const heightPt = bboxHeightPx / renderScale;
  const size = heightPt * FONT_SIZE_TO_BOX_HEIGHT_RATIO;
  return Math.min(FONT_SIZE_MAX_PT, Math.max(FONT_SIZE_MIN_PT, size));
}

function mean(values: readonly number[]): number {
  return values.reduce((s, v) => s + v, 0) / values.length;
}

function median(values: readonly number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? (sorted[mid - 1] + sorted[mid]) / 2 : sorted[mid];
}

function unionRects(rects: readonly RectPts[]): RectPts {
  const x0 = Math.min(...rects.map((r) => r.x));
  const y0 = Math.min(...rects.map((r) => r.y));
  const x1 = Math.max(...rects.map((r) => r.x + r.width));
  const y1 = Math.max(...rects.map((r) => r.y + r.height));
  return { x: x0, y: y0, width: Math.max(MIN_DIM_PT, x1 - x0), height: Math.max(MIN_DIM_PT, y1 - y0) };
}

interface PositionedWord {
  word: OcrWord;
  rect: RectPts;
  heightPx: number;
  midYPx: number;
}

/**
 * Cluster OCR words into lines by vertical proximity (same approach as exportDocx.ts's
 * `reconstructPage`: sort, then greedily extend the current cluster while the next item's vertical
 * center stays within a height-relative tolerance of the running cluster center). Words within a
 * line are ordered left-to-right and joined with a single space (OCR words are already
 * whitespace-segmented, unlike raw pdf.js glyph runs, so no gap-width heuristic is needed).
 * Each line's `bounds` is the union of its words' PDF-point rects (via `wordBoxToPdfRect`) and its
 * `fontSizePt` is estimated from the line's median word height (via `estimateFontSize`).
 */
export function groupWordsIntoLines(
  words: readonly OcrWord[],
  renderScale: number,
  pageWidthPt: number,
  pageHeightPt: number,
  rotation: PageRotation = 0,
): OcrLine[] {
  if (words.length === 0) return [];

  const positioned: PositionedWord[] = words.map((word) => ({
    word,
    rect: wordBoxToPdfRect(word.bbox, renderScale, pageWidthPt, pageHeightPt, rotation),
    heightPx: word.bbox.y1 - word.bbox.y0,
    midYPx: (word.bbox.y0 + word.bbox.y1) / 2,
  }));

  // Top-to-bottom (ascending pixel y, since bbox origin is top-left), then left-to-right.
  positioned.sort((a, b) => a.midYPx - b.midYPx || a.word.bbox.x0 - b.word.bbox.x0);

  const clusters: PositionedWord[][] = [];
  let clusterMidY = 0;
  for (const p of positioned) {
    const cluster = clusters[clusters.length - 1];
    if (cluster && Math.abs(p.midYPx - clusterMidY) <= Math.max(LINE_CLUSTER_MIN_PX, LINE_CLUSTER_HEIGHT_RATIO * p.heightPx)) {
      cluster.push(p);
      clusterMidY = mean(cluster.map((c) => c.midYPx));
    } else {
      clusters.push([p]);
      clusterMidY = p.midYPx;
    }
  }

  return clusters.map((cluster): OcrLine => {
    const ordered = [...cluster].sort((a, b) => a.word.bbox.x0 - b.word.bbox.x0);
    const text = ordered.map((p) => p.word.text).join(' ');
    const bounds = unionRects(ordered.map((p) => p.rect));
    const fontSizePt = estimateFontSize(median(ordered.map((p) => p.heightPx)), renderScale);
    // Conservative: a line is only as trustworthy as its weakest word (min, not avg/median).
    const confidence = Math.min(...ordered.map((p) => p.word.confidence));
    return { text, bounds, fontSizePt, confidence };
  });
}
