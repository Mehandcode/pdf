// useOcr.ts (Task 9, WS4) — the "Run OCR" flow: detect each requested page as born-digital or
// scanned BEFORE metering anything, convert born-digital pages' existing text directly (free, no
// Tesseract), meter and OCR only the scanned pages, and add every resulting page's text objects
// as one undo step per page (`useObjectsStore.addMany`). Mirrors CompressPdfDialog/ExportDialog's
// grant-before-engine ordering (03-editor-expansion.md §4.4), but detection runs BEFORE the grant
// check — only scanned pages are metered, so the page count consumed can be smaller than (or
// zero, if every requested page is born-digital) the page count requested.
import { useCallback, useRef, useState } from 'react';
import {
  buildTextObjectsFromOcr,
  classifyPage,
  ExportError,
  extractPositionedText,
  renderPdfPageToImageData,
  runOcr,
  type OcrWorkerLike,
  type PositionedItem,
} from '@pdfsuite/pdf-engine';
import type { PageRef, RectPts, TextObject } from '@pdfsuite/shared';
import { ApiError, entitlementsApi } from '../../api/client';
import type { EngineContext } from '../../engine/EngineContext';
import { useAnnotationsStore } from '../../stores/annotations';
import { useObjectsStore } from '../../stores/objects';
import { createTesseractWorker, type OcrLoadProgress } from './ocrAssets';

/** Page raster DPI fed to Tesseract — matches the design spec's fixed OCR DPI. */
const RENDER_DPI = 200;

const BORN_DIGITAL_FONT_MIN_PT = 4;
const BORN_DIGITAL_FONT_MAX_PT = 400;
const BORN_DIGITAL_FONT_FAMILY = 'sans';
const BORN_DIGITAL_TEXT_COLOR = '#111111';

export interface OcrUpsell {
  used: number;
  limit: number;
  resetsAt: string | null;
}

export interface OcrProgress {
  /** 0-based index into the CURRENT run's scanned-page list (not the project's pages[]). */
  scannedPageDone: number;
  scannedPageTotal: number;
  /** Current page's own Tesseract progress, 0..1 (core-load + recognition combined). */
  pageFraction: number;
}

export interface UseOcrOptions {
  /** Injectable Tesseract worker factory — defaults to the real tesseract.js wiring
   * (ocrAssets.ts). Tests inject a fake worker so they never import real tesseract.js. */
  createOcrWorker?: (onProgress?: (p: OcrLoadProgress) => void) => Promise<OcrWorkerLike>;
}

export interface UseOcrResult {
  running: boolean;
  progress: OcrProgress | null;
  upsell: OcrUpsell | null;
  error: string | null;
  /** Runs OCR (or the born-digital fast path) over the given 0-based page indexes (indexes into
   * the project's `pages[]`, i.e. `annotation.page`/`object.page` space). No-op while already
   * running or for an empty list. */
  runPageOcr(engine: EngineContext, pageIndexes: number[]): Promise<void>;
  cancel(): void;
  dismissUpsell(): void;
  dismissError(): void;
}

function mean(values: readonly number[]): number {
  return values.reduce((s, v) => s + v, 0) / values.length;
}

function median(values: readonly number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? (sorted[mid - 1] + sorted[mid]) / 2 : sorted[mid];
}

/**
 * Group already-extracted `PositionedItem[]` (PDF points, y-up baseline — see textExtraction.ts)
 * into line-level text objects, DIRECTLY (no Tesseract) — the born-digital fast path. Mirrors the
 * line-clustering idea in `exportDocx.ts#reconstructPage` (same baseline-proximity heuristic) but,
 * unlike that text-only helper, keeps each line's bounding box so the result is placeable as a
 * `TextObject`. `source:'manual'` (not `'ocr'`): this text came from the PDF's own extractable
 * layer, not a Tesseract guess, so it carries no `confidence` and gets no low-confidence hint.
 */
function buildTextObjectsFromPositionedItems(page: number, items: readonly PositionedItem[]): TextObject[] {
  if (items.length === 0) return [];
  const sorted = [...items].sort((a, b) => b.y - a.y || a.x - b.x);
  const lines: PositionedItem[][] = [];
  let lineY = 0;
  for (const item of sorted) {
    const last = lines[lines.length - 1];
    if (last && Math.abs(item.y - lineY) <= Math.max(2, 0.4 * item.h)) {
      last.push(item);
      lineY = mean(last.map((t) => t.y));
    } else {
      lines.push([item]);
      lineY = item.y;
    }
  }

  const objects: TextObject[] = [];
  for (const line of lines) {
    const ordered = [...line].sort((a, b) => a.x - b.x);
    let text = ordered[0].str;
    for (let i = 1; i < ordered.length; i++) {
      const prev = ordered[i - 1];
      const cur = ordered[i];
      const gap = cur.x - (prev.x + prev.w);
      text += (gap > 0.25 * cur.h ? ' ' : '') + cur.str;
    }
    text = text.replace(/\s+/g, ' ').trim();
    if (text === '') continue;

    const x0 = Math.min(...ordered.map((t) => t.x));
    const x1 = Math.max(...ordered.map((t) => t.x + t.w));
    const y0 = Math.min(...ordered.map((t) => t.y));
    const y1 = Math.max(...ordered.map((t) => t.y + t.h));
    const bounds: RectPts = { x: x0, y: y0, width: Math.max(0.01, x1 - x0), height: Math.max(0.01, y1 - y0) };
    const fontSize = Math.min(BORN_DIGITAL_FONT_MAX_PT, Math.max(BORN_DIGITAL_FONT_MIN_PT, median(ordered.map((t) => t.h))));

    objects.push({
      id: crypto.randomUUID(),
      type: 'text',
      page,
      bounds,
      content: text,
      fontFamily: BORN_DIGITAL_FONT_FAMILY,
      fontSize,
      bold: false,
      italic: false,
      color: BORN_DIGITAL_TEXT_COLOR,
      align: 'left',
      lineHeight: 1.2,
      opacity: 1,
      source: 'manual',
    });
  }
  return objects;
}

export function useOcr(opts: UseOcrOptions = {}): UseOcrResult {
  const [running, setRunning] = useState(false);
  const [progress, setProgress] = useState<OcrProgress | null>(null);
  const [upsell, setUpsell] = useState<OcrUpsell | null>(null);
  const [error, setError] = useState<string | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  const createOcrWorker = opts.createOcrWorker ?? createTesseractWorker;

  const cancel = useCallback((): void => {
    abortRef.current?.abort();
  }, []);
  const dismissUpsell = useCallback((): void => setUpsell(null), []);
  const dismissError = useCallback((): void => setError(null), []);

  const runPageOcr = useCallback(
    async (engine: EngineContext, pageIndexes: number[]): Promise<void> => {
      if (running || pageIndexes.length === 0) return;
      setError(null);
      setUpsell(null);
      setRunning(true);
      setProgress(null);
      const controller = new AbortController();
      abortRef.current = controller;

      try {
        const refs = useAnnotationsStore.getState().pages;

        // 1. Detect BEFORE metering anything — born-digital pages never touch Tesseract or the
        // ocr credit; only scanned pages do (§ brief: "do detection BEFORE consume and only meter
        // the scanned pages").
        interface Scanned {
          pageIndex: number;
          ref: PageRef;
        }
        const scanned: Scanned[] = [];
        let bornDigitalObjects: TextObject[] = [];

        for (const pageIndex of pageIndexes) {
          const ref = refs[pageIndex];
          if (!ref) continue;
          const page = await engine.docs.getPage(ref.documentId, ref.sourcePageIndex);
          const items = await extractPositionedText(page);
          const size = engine.docs.sizeOf(ref);
          const pageAreaPt = size ? size.width * size.height : 0;
          const source = classifyPage(items, pageAreaPt);
          if (source === 'born-digital') {
            bornDigitalObjects = bornDigitalObjects.concat(buildTextObjectsFromPositionedItems(pageIndex, items));
          } else {
            scanned.push({ pageIndex, ref });
          }
        }

        // 2. Meter only the scanned pages — skip consume entirely if there are none. On
        // LIMIT_EXCEEDED/PLAN_REQUIRED, show the upsell and add NOTHING for this run (including
        // any born-digital objects already computed above) so a partially-permitted batch never
        // leaves the project in a half-imported state.
        if (scanned.length > 0) {
          try {
            await entitlementsApi.consume('ocr', scanned.length);
          } catch (err) {
            if (err instanceof ApiError && (err.code === 'LIMIT_EXCEEDED' || err.code === 'PLAN_REQUIRED')) {
              const details = err.details as { limit?: number; used?: number; resetsAt?: string } | undefined;
              setUpsell({ used: details?.used ?? 0, limit: details?.limit ?? 0, resetsAt: details?.resetsAt ?? null });
              return;
            }
            throw err;
          }
        }

        if (bornDigitalObjects.length > 0) useObjectsStore.getState().addMany(bornDigitalObjects);

        // 3. Scanned pages: rasterize the SOURCE page at a fixed OCR DPI and run real Tesseract,
        // one page (one worker create/terminate) at a time — matches ocr.ts#runOcr's per-call
        // worker lifecycle. Each page's text objects land as one undo step.
        for (let i = 0; i < scanned.length; i++) {
          if (controller.signal.aborted) throw new ExportError('CANCELLED');
          const { pageIndex, ref } = scanned[i];
          setProgress({ scannedPageDone: i, scannedPageTotal: scanned.length, pageFraction: 0 });

          const source = engine.docs.asDocumentRegistry().get(ref.documentId);
          const rendered = await renderPdfPageToImageData(source.bytes, ref.sourcePageIndex, RENDER_DPI);

          const words = await runOcr(rendered.img, {
            createWorker: () =>
              createOcrWorker((p) => setProgress({ scannedPageDone: i, scannedPageTotal: scanned.length, pageFraction: p.progress })),
            signal: controller.signal,
          });

          const pageObjects = buildTextObjectsFromOcr(words, {
            page: pageIndex,
            renderScale: RENDER_DPI / 72,
            pageHeightPt: rendered.heightPt,
          });
          if (pageObjects.length > 0) useObjectsStore.getState().addMany(pageObjects);
          setProgress({ scannedPageDone: i + 1, scannedPageTotal: scanned.length, pageFraction: 1 });
        }
      } catch (err) {
        if (err instanceof ExportError && err.code === 'CANCELLED') {
          // Cancelled — silently stop, no error banner (mirrors CompressPdfDialog's cancel path).
        } else {
          setError(err instanceof Error ? err.message : 'OCR failed.');
        }
      } finally {
        setRunning(false);
        setProgress(null);
        abortRef.current = null;
      }
    },
    [running, createOcrWorker],
  );

  return { running, progress, upsell, error, runPageOcr, cancel, dismissUpsell, dismissError };
}
