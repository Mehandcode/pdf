// useOcr.ts (Task 9, WS4) — the "Run OCR" flow: detect each requested page as born-digital or
// scanned BEFORE metering anything, convert born-digital pages' existing text directly (free, no
// Tesseract), meter and OCR only the scanned pages, and add every resulting page's text objects
// as one undo step per page (`useObjectsStore.addMany`). Mirrors CompressPdfDialog/ExportDialog's
// grant-before-engine ordering (03-editor-expansion.md §4.4), but detection runs BEFORE the grant
// check — only scanned pages are metered, so the page count consumed can be smaller than (or
// zero, if every requested page is born-digital) the page count requested.
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  buildTextObjectsFromOcr,
  classifyPage,
  clusterTextLines,
  ExportError,
  extractPositionedText,
  joinLineText,
  renderPdfPageToImageData,
  runOcr,
  type OcrWorkerLike,
  type PositionedItem,
} from '@pdfsuite/pdf-engine';
import { CONSUME_MAX_COUNT, type PageRef, type RectPts, type TextObject } from '@pdfsuite/shared';
import { ApiError, entitlementsApi } from '../../api/client';
import type { EngineContext } from '../../engine/EngineContext';
import { useAnnotationsStore } from '../../stores/annotations';
import { useObjectsStore } from '../../stores/objects';
import { useProjectStore } from '../../stores/project';
import { createTesseractWorker, type OcrLoadProgress } from './ocrAssets';

/** Page raster DPI fed to Tesseract — matches the design spec's fixed OCR DPI. */
const RENDER_DPI = 200;

// `CONSUME_MAX_COUNT` (imported from @pdfsuite/shared, mirrored by `ConsumeRequestSchema`'s
// `.max()`) caps a single consume request's `count`, but a premium project can hold up to 2000
// pages (PLAN_LIMITS.premium.maxPages) — so an "OCR all pages" grant is issued as sequential
// chunks of at most this size, ALL before any engine work runs. (With today's plans a free user's
// first chunk already exceeds the 10-page cap and fails upfront, and premium is unlimited, so
// chunking never partially burns quota in practice.)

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
  /** Non-error informational message (currently: a cancel landed after quota was consumed but
   * before any page was recognized — the user should know those credits were spent). */
  notice: string | null;
  /** Runs OCR (or the born-digital fast path) over the given 0-based page indexes (indexes into
   * the project's `pages[]`, i.e. `annotation.page`/`object.page` space). No-op while already
   * running or for an empty list. */
  runPageOcr(engine: EngineContext, pageIndexes: number[]): Promise<void>;
  cancel(): void;
  dismissUpsell(): void;
  dismissError(): void;
  dismissNotice(): void;
}

function median(values: readonly number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? (sorted[mid - 1] + sorted[mid]) / 2 : sorted[mid];
}

/**
 * Group already-extracted `PositionedItem[]` (PDF points, y-up baseline — see textExtraction.ts)
 * into line-level text objects, DIRECTLY (no Tesseract) — the born-digital fast path. Uses the
 * shared `clusterTextLines`/`joinLineText` primitive (`@pdfsuite/pdf-engine/lineClustering.ts`,
 * same one `exportDocx.ts#reconstructPage` uses) but, unlike that text-only helper, keeps each
 * line's bounding box so the result is placeable as a `TextObject`. `source:'manual'` (not
 * `'ocr'`): this text came from the PDF's own extractable layer, not a Tesseract guess, so it
 * carries no `confidence` and gets no low-confidence hint.
 */
function buildTextObjectsFromPositionedItems(page: number, items: readonly PositionedItem[]): TextObject[] {
  if (items.length === 0) return [];
  const lines = clusterTextLines(items);

  const objects: TextObject[] = [];
  for (const line of lines) {
    const ordered = line.items;
    const text = joinLineText(ordered).replace(/\s+/g, ' ').trim();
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
  const [notice, setNotice] = useState<string | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  const createOcrWorker = opts.createOcrWorker ?? createTesseractWorker;

  // Fix review Important 1(a): an in-flight run must not outlive this hook's host component —
  // navigating away from the editor (unmount) aborts the run, so an orphaned async continuation
  // can never write into whatever project gets loaded next.
  useEffect(
    () => () => {
      abortRef.current?.abort();
    },
    [],
  );

  const cancel = useCallback((): void => {
    abortRef.current?.abort();
  }, []);
  const dismissUpsell = useCallback((): void => setUpsell(null), []);
  const dismissError = useCallback((): void => setError(null), []);
  const dismissNotice = useCallback((): void => setNotice(null), []);

  const runPageOcr = useCallback(
    async (engine: EngineContext, pageIndexes: number[]): Promise<void> => {
      if (running || pageIndexes.length === 0) return;
      setError(null);
      setUpsell(null);
      setNotice(null);
      setRunning(true);
      setProgress(null);
      const controller = new AbortController();
      abortRef.current = controller;

      // Fix review Important 1(b): pin the project this run belongs to. Every store write below
      // re-checks it — if the user switched projects mid-run (the objects store now holds a
      // DIFFERENT project's objects), the write is skipped and the run ends, never leaking one
      // project's OCR output into another.
      const projectIdAtStart = useProjectStore.getState().current?.id ?? null;
      const projectUnchanged = (): boolean => (useProjectStore.getState().current?.id ?? null) === projectIdAtStart;

      // Fix review Important 2: consumed-vs-recognized accounting for the post-cancel notice.
      let consumedPages = 0;
      let recognizedPages = 0;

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
          // Re-review item 3: check per-iteration so cancel during a large detection phase
          // (unmetered — detection itself costs no quota) stops promptly instead of grinding
          // through the rest of pageIndexes first.
          if (controller.signal.aborted) break;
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

        // Fix review Important 2(a): a cancel that landed during detection stops the run BEFORE
        // any quota is consumed — nothing metered, nothing added.
        if (controller.signal.aborted) return;

        // 2. Meter only the scanned pages — skip consume entirely if there are none. On
        // LIMIT_EXCEEDED/PLAN_REQUIRED, show the upsell and add NOTHING for this run (including
        // any born-digital objects already computed above) so a partially-permitted batch never
        // leaves the project in a half-imported state.
        //
        // Fix review Important 3: ConsumeRequestSchema caps count at 500 per request, so the
        // grant is issued in sequential <=500 chunks (see CONSUME_MAX_COUNT), all before any
        // engine work — an "OCR all pages" on a 2000-page premium doc must not dead-end on
        // request validation.
        if (scanned.length > 0) {
          try {
            for (let granted = 0; granted < scanned.length; granted += CONSUME_MAX_COUNT) {
              // Re-review finding 1: a cancel landing while a PRIOR chunk was in flight (or
              // between chunks) must stop the grant here — otherwise a cancelled >500-page run
              // would still consume the FULL requested count instead of just what was already
              // in flight, breaking the cancel-gates-consume guarantee for the multi-chunk case.
              if (controller.signal.aborted) break;
              const count = Math.min(CONSUME_MAX_COUNT, scanned.length - granted);
              await entitlementsApi.consume('ocr', count);
              consumedPages += count;
            }
          } catch (err) {
            if (err instanceof ApiError && (err.code === 'LIMIT_EXCEEDED' || err.code === 'PLAN_REQUIRED')) {
              const details = err.details as { limit?: number; used?: number; resetsAt?: string } | undefined;
              setUpsell({ used: details?.used ?? 0, limit: details?.limit ?? 0, resetsAt: details?.resetsAt ?? null });
              return;
            }
            throw err;
          }
        }

        // Fix review Important 2(b): if the abort landed while consume was in flight, add nothing
        // afterward (the notice in `finally` tells the user the credits were already spent).
        if (controller.signal.aborted) return;

        // Fix review Important 1(b): project switched mid-run -> skip the write, end the run.
        if (!projectUnchanged()) return;
        if (bornDigitalObjects.length > 0) useObjectsStore.getState().addMany(bornDigitalObjects);

        // 3. Scanned pages: rasterize the SOURCE page at a fixed OCR DPI and run real Tesseract,
        // one page (one worker create/terminate) at a time — matches ocr.ts#runOcr's per-call
        // worker lifecycle. Each page's text objects land as one undo step.
        for (let i = 0; i < scanned.length; i++) {
          if (controller.signal.aborted) throw new ExportError('CANCELLED');
          const { pageIndex, ref } = scanned[i];
          setProgress({ scannedPageDone: i, scannedPageTotal: scanned.length, pageFraction: 0 });

          const source = engine.docs.asDocumentRegistry().get(ref.documentId);
          // Render at the EFFECTIVE rotation (source /Rotate composed with the organizer's
          // PageRef.rotation, see renderPdfPageToImageData) so Tesseract sees upright text even
          // for a page the user straightened in the organizer — otherwise recognition runs on a
          // sideways/upside-down bitmap and produces garbage. `rendered.rotation` is threaded
          // through to buildTextObjectsFromOcr so word bboxes (which live in that ROTATED bitmap
          // frame) get inverse-mapped back to the RAW page frame that TextObject.bounds must store
          // (§5.2.1 "stored coordinates are never rotated").
          const rendered = await renderPdfPageToImageData(source.bytes, ref.sourcePageIndex, RENDER_DPI, ref.rotation);

          const words = await runOcr(rendered.img, {
            createWorker: () =>
              createOcrWorker((p) => setProgress({ scannedPageDone: i, scannedPageTotal: scanned.length, pageFraction: p.progress })),
            signal: controller.signal,
          });

          // rendered.widthPt/heightPt are in the ROTATED (rendered bitmap) frame; swap back to
          // RAW (unrotated) page dims for the rotation-aware inverse mapping — same convention as
          // exportPdf.ts's blur/redaction bake (bakeGeometry.boundsToPx).
          const swapDims = rendered.rotation === 90 || rendered.rotation === 270;
          const pageObjects = buildTextObjectsFromOcr(words, {
            page: pageIndex,
            renderScale: RENDER_DPI / 72,
            pageWidthPt: swapDims ? rendered.heightPt : rendered.widthPt,
            pageHeightPt: swapDims ? rendered.widthPt : rendered.heightPt,
            rotation: rendered.rotation,
          });
          // Fix review Important 1(b): project switched mid-run -> skip the write, end the run
          // (pages already recognized into the ORIGINAL project stay — same keep-completed-work
          // semantics as cancel).
          if (!projectUnchanged()) return;
          if (pageObjects.length > 0) useObjectsStore.getState().addMany(pageObjects);
          recognizedPages += 1;
          setProgress({ scannedPageDone: i + 1, scannedPageTotal: scanned.length, pageFraction: 1 });
        }
      } catch (err) {
        if (err instanceof ExportError && err.code === 'CANCELLED') {
          // Cancelled — silently stop, no error banner (mirrors CompressPdfDialog's cancel path).
          // Completed work is kept (born-digital objects and already-recognized pages stay).
        } else {
          setError(err instanceof Error ? err.message : 'OCR failed.');
        }
      } finally {
        // Fix review Important 2: quota was consumed but the run was cancelled before ANY scanned
        // page finished — don't be silent about the spent credits.
        if (controller.signal.aborted && consumedPages > 0 && recognizedPages === 0) {
          setNotice(
            `OCR cancelled — no pages were recognized, but ${consumedPages} OCR page credit${consumedPages === 1 ? '' : 's'} had already been used.`,
          );
        }
        setRunning(false);
        setProgress(null);
        abortRef.current = null;
      }
    },
    [running, createOcrWorker],
  );

  return { running, progress, upsell, error, notice, runPageOcr, cancel, dismissUpsell, dismissError, dismissNotice };
}
