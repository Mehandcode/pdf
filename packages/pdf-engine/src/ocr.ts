// ocr.ts (WS4) — the OCR pipeline: run a Tesseract-shaped worker over an image, map its raw word
// results to `OcrWord[]`, then (via `buildTextObjectsFromOcr`) into `TextObject[]` ready to append
// to a project's `objects`. Tesseract itself is never imported here — `OcrWorkerLike` is a minimal
// structural interface real tesseract.js v5+ workers satisfy, and Task 9 (web) supplies the real
// `createWorker`. This file is the pipeline glue; the pure geometry (bbox math, line clustering)
// lives in ocrGeometry.ts. `buildTextObjectsFromOcr` lives here rather than in ocrGeometry.ts
// because it is the pipeline's *output* step (object construction: uuids, TextObject shape,
// confidence normalization) rather than geometry math — ocrGeometry.ts stays pure
// numbers-in/numbers-out, this file owns turning OCR results into DocObjects.
import type { TextObject } from '@pdfsuite/shared';
import type { PageRotation } from './bakeGeometry';
import { ExportError } from './errors';
import { groupWordsIntoLines, type OcrWord } from './ocrGeometry';
import type { ImageDataLike } from './rasterCompare';

/** One tesseract.js `data.words[]` entry (v5+ shape): confidence is 0-100, bbox is top-left-origin
 * pixels. */
export interface TesseractWordLike {
  text: string;
  confidence: number;
  bbox: { x0: number; y0: number; x1: number; y1: number };
}

/** Shape of a tesseract.js v5+ `worker.recognize(image)` resolved value — only the subset this
 * module reads. */
export interface TesseractRecognizeResultLike {
  data: { words: TesseractWordLike[] };
}

/** Minimal structural subset of a tesseract.js v5+ `Worker` this pipeline needs. Real tesseract.js
 * workers satisfy this as-is; tests inject a fake. Deliberately excludes tesseract's
 * `loadLanguage`/`initialize`/logger-progress plumbing — callers set those up inside their own
 * `createWorker` closure before returning the ready worker. */
export interface OcrWorkerLike {
  recognize(image: ImageDataLike | Blob): Promise<TesseractRecognizeResultLike>;
  terminate(): Promise<void>;
}

export interface RunOcrOptions {
  createWorker: () => Promise<OcrWorkerLike>;
  /** Pipeline-stage progress (worker created -> recognized), NOT tesseract's internal per-tile
   * progress — wire that separately via the `logger` option when constructing the worker inside
   * `createWorker`, if finer granularity is needed. */
  onProgress?: (p: { done: number; total: number }) => void;
  signal?: AbortSignal;
}

/**
 * Run OCR over one rendered page image via an injected worker. Maps tesseract's raw word results
 * to `OcrWord[]`. Always terminates the worker, whether recognition succeeds, throws, or is
 * aborted. On abort: if `signal` is already aborted, returns without ever creating a worker; if
 * aborted while `recognize()` is in flight, the worker is terminated immediately (not waited on)
 * and the returned promise rejects with `ExportError('CANCELLED')`.
 */
export async function runOcr(image: ImageDataLike | Blob, opts: RunOcrOptions): Promise<OcrWord[]> {
  const { createWorker, onProgress, signal } = opts;
  if (signal?.aborted) throw new ExportError('CANCELLED');

  const worker = await createWorker();
  let aborted = false;
  const onAbort = (): void => {
    aborted = true;
    // Fire-and-forget: the caller can't await a listener callback, but an unhandled rejection
    // here would otherwise crash the process/surface as an uncaught error for something that is
    // already being handled (the run itself rejects with CANCELLED below).
    void worker.terminate().catch(() => {});
  };
  signal?.addEventListener('abort', onAbort);

  try {
    onProgress?.({ done: 0, total: 1 });
    const result = await worker.recognize(image);
    if (aborted || signal?.aborted) throw new ExportError('CANCELLED');
    const words: OcrWord[] = result.data.words.map((w) => ({
      text: w.text,
      confidence: w.confidence,
      bbox: { ...w.bbox },
    }));
    onProgress?.({ done: 1, total: 1 });
    return words;
  } finally {
    signal?.removeEventListener('abort', onAbort);
    if (!aborted) await worker.terminate();
  }
}

export interface BuildTextObjectsFromOcrOptions {
  page: number; // index into ProjectPayload.pages[]
  renderScale: number; // px-per-PDF-point the source image was rendered at
  /** RAW (unrotated) page width, PDF points — see `ocrGeometry.wordBoxToPdfRect`. Only consulted
   * when `rotation` is 90/270 (unused, so may be omitted, at the default rotation of 0). */
  pageWidthPt?: number;
  pageHeightPt: number;
  /** Effective rotation baked into the rendered bitmap the OCR words' bboxes are expressed in
   * (source /Rotate composed with any `PageRef.rotation`) — see `renderPdfPageToImageData`.
   * Defaults to 0 (raw frame == rendered frame, the pre-WS4-rotation-fix behavior). */
  rotation?: PageRotation;
}

const OCR_FONT_FAMILY = 'sans';
const OCR_TEXT_COLOR = '#111111';
/** Tesseract confidence is 0-100; TextObjectSchema.confidence is 0-1. */
const CONFIDENCE_SCALE = 100;

/**
 * Turn raw OCR words into `TextObject[]` (one per reconstructed line), ready to append to a
 * project's `objects`. Confidence is normalized from tesseract's 0-100 scale to the schema's 0-1
 * and clamped to [0,1] — real tesseract.js output has been observed slightly out of its documented
 * 0-100 contract (e.g. >100), and an out-of-range value fails `TextObjectSchema.confidence`
 * (`.min(0).max(1)`) server-side at save time, 400ing the user's ENTIRE save over one OCR line.
 */
export function buildTextObjectsFromOcr(
  words: readonly OcrWord[],
  opts: BuildTextObjectsFromOcrOptions,
): TextObject[] {
  const { page, renderScale, pageWidthPt = 0, pageHeightPt, rotation = 0 } = opts;
  const lines = groupWordsIntoLines(words, renderScale, pageWidthPt, pageHeightPt, rotation);
  return lines.map(
    (line): TextObject => ({
      id: crypto.randomUUID(),
      type: 'text',
      page,
      bounds: line.bounds,
      content: line.text,
      fontFamily: OCR_FONT_FAMILY,
      fontSize: line.fontSizePt,
      bold: false,
      italic: false,
      color: OCR_TEXT_COLOR,
      align: 'left',
      lineHeight: 1.2,
      opacity: 1,
      source: 'ocr',
      confidence: Math.min(1, Math.max(0, line.confidence / CONFIDENCE_SCALE)),
    }),
  );
}
