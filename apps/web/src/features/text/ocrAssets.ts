// ocrAssets.ts (Task 9, WS4) — lazy, local-only OCR asset wiring: turns Task 8's structural
// `OcrWorkerLike` (recognize+terminate, see pdf-engine/src/ocr.ts) into a real tesseract.js v7
// worker. `tesseract.js` is ONLY ever `import()`-ed inside `createTesseractWorker` below, which
// only runs once the user actually clicks "Run OCR" (via useOcr.ts / OcrRunButton.tsx) — nothing
// in this file is reachable from an eagerly-evaluated import path, so it never inflates the
// initial bundle (verified by `pnpm run build`'s chunk list: tesseract.js ships as its own lazy
// chunk, loaded on demand).
//
// Runtime assets — worker script, core WASM, English traineddata — are served from THIS APP,
// never a CDN (foundation §2, "no CDN/network fetch at runtime"), as committed static files under
// `apps/web/public/ocr/` (a `public/`-committed asset is a valid alternative to a Vite `?url`
// import per the task brief; chosen here over `?url` for a load-bearing reason below):
//
//   /ocr/worker.min.js                      tesseract.js's worker script (dist/worker.min.js)
//   /ocr/tesseract-core-simd-lstm.wasm.js   Emscripten glue for the LSTM-only core — our default
//                                            OEM.LSTM_ONLY only needs the LSTM engine, and the
//                                            "-lstm" build is the smaller/faster-loading pairing
//                                            for it (the plain "tesseract-core-simd.wasm" build
//                                            also bundles the legacy engine, which we never use)
//   /ocr/tesseract-core-simd-lstm.wasm      the paired wasm binary
//   /ocr/lang/eng.traineddata.gz            English trained data (gzip; tesseract.js gunzips it)
//
// Worker script and core glue are DELIBERATELY co-located in the same `/ocr/` directory (not
// split into subfolders): tesseract.js-core's Emscripten glue resolves its paired `.wasm` binary
// relative to a `scriptDirectory` it derives from the WORKER's OWN `self.location` (an
// Emscripten worker-environment fallback — it can't see the URL it was `importScripts()`-ed
// from). By default tesseract.js spawns the worker off a same-origin `blob:` URL wrapper
// (`workerBlobURL: true`), which has no resolvable directory at all. Passing
// `workerBlobURL: false` below makes it load `workerPath` directly instead, so `self.location`
// really is `/ocr/worker.min.js` — and the core wasm resolves correctly because it lives right
// next to it.
import { imageDataToPngBytes, type ImageDataLike, type OcrWorkerLike, type TesseractRecognizeResultLike, type TesseractWordLike } from '@pdfsuite/pdf-engine';

const WORKER_PATH = '/ocr/worker.min.js';
const CORE_PATH = '/ocr/tesseract-core-simd-lstm.wasm.js';
const LANG_PATH = '/ocr/lang';

export interface OcrLoadProgress {
  /** tesseract's own status text, e.g. "loading tesseract core", "recognizing text". */
  status: string;
  progress: number; // 0..1
}

// ---- tesseract.js v7's `recognize({output:{blocks:true}})` result shape (structural — matched
// against tesseract.js's own README/type defs; kept local rather than importing tesseract.js's
// types at the type level so this file's only dependency edge to the package is the runtime
// dynamic import below). ----
interface TesseractBbox {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}
interface TesseractWord {
  text: string;
  confidence: number;
  bbox: TesseractBbox;
}
interface TesseractLine {
  words: TesseractWord[];
}
interface TesseractParagraph {
  lines: TesseractLine[];
}
interface TesseractBlock {
  paragraphs: TesseractParagraph[];
}
interface TesseractPage {
  blocks: TesseractBlock[] | null;
}

/** v7 dropped v5's flat `data.words[]` — recognition results now nest words under
 * blocks->paragraphs->lines. Flatten back to the flat list `ocr.ts#runOcr` expects. */
function flattenWords(page: TesseractPage): TesseractWordLike[] {
  const words: TesseractWordLike[] = [];
  for (const block of page.blocks ?? []) {
    for (const para of block.paragraphs) {
      for (const line of para.lines) {
        for (const w of line.words) {
          words.push({ text: w.text, confidence: w.confidence, bbox: { ...w.bbox } });
        }
      }
    }
  }
  return words;
}

/** tesseract.js's `recognize()` accepts a Blob/File/canvas/etc, but NOT a raw `ImageData`-like
 * object — convert via the same PNG encode path the aggressive-compression pipeline uses. */
async function toRecognizableImage(image: ImageDataLike | Blob): Promise<Blob> {
  if (image instanceof Blob) return image;
  const png = await imageDataToPngBytes(image);
  return new Blob([png as BlobPart], { type: 'image/png' });
}

/**
 * Spin up a real tesseract.js v7 worker, wrapped down to Task 8's `OcrWorkerLike`. `onProgress`
 * (optional) receives tesseract's own fine-grained logger events — core-load and per-tile
 * recognition progress — which is finer-grained than `ocr.ts#runOcr`'s own pipeline-stage
 * `onProgress` (see that file's doc comment: "wire that separately via the `logger` option").
 */
export async function createTesseractWorker(onProgress?: (p: OcrLoadProgress) => void): Promise<OcrWorkerLike> {
  const { createWorker, OEM } = await import('tesseract.js');
  const worker = await createWorker('eng', OEM.LSTM_ONLY, {
    workerPath: WORKER_PATH,
    corePath: CORE_PATH,
    langPath: LANG_PATH,
    workerBlobURL: false,
    logger: (data: { status?: string; progress?: number }) => {
      if (typeof data.progress === 'number') onProgress?.({ status: data.status ?? '', progress: data.progress });
    },
  });
  return {
    recognize: async (image: ImageDataLike | Blob): Promise<TesseractRecognizeResultLike> => {
      const blob = await toRecognizableImage(image);
      const result = (await worker.recognize(blob, {}, { blocks: true })) as { data: TesseractPage };
      return { data: { words: flattenWords(result.data) } };
    },
    terminate: async () => {
      await worker.terminate();
    },
  };
}
