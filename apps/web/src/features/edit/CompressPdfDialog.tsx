// CompressPdfDialog.tsx (Task 5, 03-editor-expansion.md §4.4): top-level "Compress PDF" action
// with two honest modes. Tidy (default) is lossless — text stays selectable, savings are modest —
// and is FREE TO RUN; downloading its output is metered as an EXPORT (product decision, §4.4
// metering amendment: the tidy output is a full composed export of the project, so an unmetered
// download would bypass the export meter). Aggressive rasterizes every page to a JPEG at the
// chosen DPI/quality: much bigger savings on scanned/image-heavy PDFs, but destroys selectable
// text, and consumes one of the plan's monthly `compress` credits — grant BEFORE any engine work
// runs (same grant-before-engine contract as ExportDialog, §4.2), never re-consumed on retry; its
// download is NOT additionally metered (no double charge).
//
// Input bytes are the CURRENT PROJECT's composed export: `exportPdf` bakes annotations/objects
// first (same call shape as ExportDialog, via the shared `collectImageAssets` helper), THEN the
// compress engine runs on those bytes — one honest pipeline, no drift. The internal `exportPdf`
// call here is an implementation detail, not a user-facing export — it never consumes an 'export'
// credit by itself.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  ExportError,
  compressPdfAggressive,
  compressPdfTidy,
  estimateAggressiveSizeBytes,
  exportPdf,
  renderPdfPageToImageData,
} from '@pdfsuite/pdf-engine';
import type { EntitlementsDTO } from '@pdfsuite/shared';
import { ApiError, entitlementsApi } from '../../api/client';
import type { EngineContext } from '../../engine/EngineContext';
import { useAnnotationsStore } from '../../stores/annotations';
import { useObjectsStore } from '../../stores/objects';
import { useProjectStore } from '../../stores/project';
import { collectImageAssets } from '../export/collectAssets';
import { downloadBlob, sanitizeFilename } from '../export/deliver';
import { formatBytes } from './ImageCompressPanel';

type Mode = 'tidy' | 'aggressive';

type Step =
  | { kind: 'configure' }
  | { kind: 'confirm-redaction'; count: number }
  | { kind: 'granting' }
  | { kind: 'generating'; progress: { done: number; total: number } | null }
  | { kind: 'ready'; blob: Blob; filename: string; beforeBytes: number; afterBytes: number }
  | { kind: 'upsell'; meter: 'compress' | 'export'; used: number; limit: number; resetsAt: string | null }
  | { kind: 'error'; message: string };

const MIN_DPI = 150;
const MAX_DPI = 300;
const DEFAULT_DPI = 150;
const DEFAULT_QUALITY = 0.7;

export interface CompressPdfDialogProps {
  engine: EngineContext;
  entitlements: EntitlementsDTO | null;
  onClose(): void;
}

export function CompressPdfDialog({ engine, entitlements, onClose }: CompressPdfDialogProps): JSX.Element {
  const navigate = useNavigate();
  const dto = useProjectStore((s) => s.current);
  const pages = useAnnotationsStore((s) => s.pages);
  const annotations = useAnnotationsStore((s) => s.annotations);
  const objects = useObjectsStore((s) => s.objects);

  const [mode, setMode] = useState<Mode>('tidy');
  const [dpi, setDpi] = useState(DEFAULT_DPI);
  const [quality, setQuality] = useState(DEFAULT_QUALITY);
  const [step, setStep] = useState<Step>({ kind: 'configure' });

  // One grant per generation attempt, same contract as ExportDialog (§4.2 "one grant per
  // generation"); retry after an ENGINE (not grant) failure reuses the held grant, no re-consume.
  const grantedRef = useRef(false);
  // Tidy-download export grant (§4.4 metering amendment): held per generated artifact so
  // re-downloading the same result never double-charges; reset when a new generation starts.
  const exportGrantedRef = useRef(false);
  const [downloadBusy, setDownloadBusy] = useState(false);
  const abortRef = useRef<AbortController | null>(null);

  const meter = useMemo(() => {
    if (!entitlements) return null;
    const limit = entitlements.limits.compressionsPerMonth;
    const used = entitlements.usage.compressionsThisPeriod;
    if (limit === -1) return 'Unlimited aggressive compressions this month. Tidy is free to run.';
    const remaining = Math.max(0, limit - used);
    return `${remaining} of ${limit} aggressive compressions left this month. Tidy is free to run.`;
  }, [entitlements]);

  // Compress composes the WHOLE project (no page selection), so every redaction object is in
  // scope: the internal exportPdf call runs the same permanent redaction bake as Export does.
  // That's irreversible in the output for BOTH modes (Tidy included), so it needs the same
  // explicit confirmation ExportDialog gives (§4.4) before any credit is consumed or engine runs.
  const redactionsCount = useMemo(() => objects.filter((o) => o.type === 'redaction').length, [objects]);

  // Page sizes (PDF points) for the pre-run Aggressive size estimate — resolved lazily via the
  // doc registry (sizeOf is memoized; getPage fills the cache for pages not yet measured). Purely
  // advisory: if resolution fails, the estimate is simply not shown.
  const [pageSizesPt, setPageSizesPt] = useState<{ width: number; height: number }[] | null>(null);
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const sizes: { width: number; height: number }[] = [];
        for (const ref of pages) {
          let s = engine.docs.sizeOf(ref);
          if (!s) {
            await engine.docs.getPage(ref.documentId, ref.sourcePageIndex);
            s = engine.docs.sizeOf(ref);
          }
          if (!s) return; // give up: no estimate rather than a wrong one
          sizes.push({ width: s.width, height: s.height });
        }
        if (!cancelled) setPageSizesPt(sizes);
      } catch {
        // estimate unavailable — non-fatal
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [engine, pages]);

  const estimatedBytes = useMemo(
    () => (pageSizesPt ? estimateAggressiveSizeBytes({ pageSizesPt, dpi, quality }) : null),
    [pageSizesPt, dpi, quality],
  );

  const runEngine = useCallback(async (): Promise<void> => {
    if (!dto) return;
    const controller = new AbortController();
    abortRef.current = controller;
    exportGrantedRef.current = false; // a new artifact — its (tidy) download is a fresh metered export
    setStep({ kind: 'generating', progress: null });
    try {
      const registry = engine.docs.asDocumentRegistry();
      const assets = await collectImageAssets(dto.id, objects);
      // One honest pipeline: bake the CURRENT project (annotations/objects) exactly like Export
      // does, then compress those bytes. This exportPdf call is an implementation detail of
      // Compress — it does not consume an 'export' credit.
      const composedBlob = await exportPdf({
        registry,
        pages,
        annotations,
        objects,
        assets,
        docMetadata: dto.docMetadata,
        rasterize: renderPdfPageToImageData,
        signal: controller.signal,
      });
      const composedBytes = new Uint8Array(await composedBlob.arrayBuffer());
      const filenameBase = sanitizeFilename(dto.name);

      let outBytes: Uint8Array;
      if (mode === 'tidy') {
        outBytes = (await compressPdfTidy(composedBytes)).bytes;
      } else {
        outBytes = await compressPdfAggressive(composedBytes, {
          dpi,
          quality,
          rasterize: renderPdfPageToImageData,
          onProgress: (p) => setStep({ kind: 'generating', progress: p }),
          signal: controller.signal,
        });
      }
      const blob = new Blob([outBytes] as BlobPart[], { type: 'application/pdf' });
      setStep({
        kind: 'ready',
        blob,
        filename: `${filenameBase}-compressed.pdf`,
        beforeBytes: composedBytes.length,
        afterBytes: outBytes.length,
      });
    } catch (err) {
      if (err instanceof ExportError) {
        if (err.code === 'CANCELLED') {
          setStep({ kind: 'configure' });
          return;
        }
        setStep({ kind: 'error', message: describeExportError(err) });
        return;
      }
      setStep({ kind: 'error', message: err instanceof Error ? err.message : 'Compression failed.' });
    }
  }, [dto, engine, objects, pages, annotations, mode, dpi, quality]);

  const proceedToGrant = useCallback((): void => {
    if (!dto) return;
    if (grantedRef.current || mode === 'tidy') {
      // Tidy is free/unmetered; Aggressive retry after an engine failure reuses the held grant.
      void runEngine();
      return;
    }
    // Aggressive: consume BEFORE any engine work runs (grant-before-engine, §4.2/§4.4).
    setStep({ kind: 'granting' });
    entitlementsApi.consume('compress').then(
      () => {
        grantedRef.current = true;
        void runEngine();
      },
      (err: unknown) => {
        if (err instanceof ApiError && (err.code === 'LIMIT_EXCEEDED' || err.code === 'PLAN_REQUIRED')) {
          const details = err.details as { limit?: number; used?: number; resetsAt?: string } | undefined;
          setStep({
            kind: 'upsell',
            meter: 'compress',
            used: details?.used ?? 0,
            limit: details?.limit ?? 0,
            resetsAt: details?.resetsAt ?? null,
          });
          return;
        }
        if (err instanceof ApiError && err.code === 'AUTH_REQUIRED') {
          setStep({ kind: 'error', message: 'Please sign in to compress.' });
          return;
        }
        setStep({ kind: 'error', message: err instanceof Error ? err.message : 'Could not verify your plan.' });
      },
    );
  }, [dto, mode, runEngine]);

  const onRun = useCallback((): void => {
    if (!dto) return;
    if (grantedRef.current) {
      // Retry after an engine (not grant) failure — the redaction bake was already confirmed for
      // this attempt and the grant is held; just re-run.
      void runEngine();
      return;
    }
    // Redaction confirm gate (mirrors ExportDialog §4.4): the compose step permanently redacts,
    // for BOTH modes — confirm before consuming any credit and before any engine work.
    if (redactionsCount > 0) {
      setStep({ kind: 'confirm-redaction', count: redactionsCount });
      return;
    }
    proceedToGrant();
  }, [dto, redactionsCount, runEngine, proceedToGrant]);

  const onConfirmRedaction = useCallback((): void => {
    proceedToGrant();
  }, [proceedToGrant]);

  // Changing mode/settings invalidates any held grant — regenerating with new settings is a new
  // compression attempt (mirrors ExportDialog's format/selection invalidation, §4.2).
  const invalidate = useCallback((): void => {
    grantedRef.current = false;
    exportGrantedRef.current = false;
    abortRef.current?.abort();
    setStep({ kind: 'configure' });
  }, []);

  const changeMode = useCallback(
    (next: Mode): void => {
      setMode(next);
      if (grantedRef.current) invalidate();
    },
    [invalidate],
  );

  const changeDpi = useCallback(
    (next: number): void => {
      setDpi(next);
      if (grantedRef.current) invalidate();
    },
    [invalidate],
  );

  const changeQuality = useCallback(
    (next: number): void => {
      setQuality(next);
      if (grantedRef.current) invalidate();
    },
    [invalidate],
  );

  const onCancelGenerating = useCallback((): void => {
    abortRef.current?.abort();
  }, []);

  const onDownload = useCallback((): void => {
    if (step.kind !== 'ready' || downloadBusy) return;
    // Aggressive already consumed a 'compress' credit for this artifact — its download is not
    // additionally metered (no double charge). Tidy is free to RUN, but downloading its output is
    // metered as an EXPORT (§4.4 metering amendment: the output is a full composed export, so an
    // unmetered download would bypass the export meter). Grant-before-delivery, same
    // grant-then-run pattern as ExportDialog; the grant is held per artifact so a re-download of
    // the same result never re-consumes.
    if (mode === 'aggressive' || exportGrantedRef.current) {
      downloadBlob(step.blob, step.filename);
      return;
    }
    setDownloadBusy(true);
    entitlementsApi.consume('export').then(
      () => {
        exportGrantedRef.current = true;
        setDownloadBusy(false);
        downloadBlob(step.blob, step.filename);
      },
      (err: unknown) => {
        setDownloadBusy(false);
        if (err instanceof ApiError && (err.code === 'LIMIT_EXCEEDED' || err.code === 'PLAN_REQUIRED')) {
          const details = err.details as { limit?: number; used?: number; resetsAt?: string } | undefined;
          setStep({
            kind: 'upsell',
            meter: 'export',
            used: details?.used ?? 0,
            limit: details?.limit ?? 0,
            resetsAt: details?.resetsAt ?? null,
          });
          return;
        }
        setStep({ kind: 'error', message: err instanceof Error ? err.message : 'Could not verify your plan.' });
      },
    );
  }, [step, mode, downloadBusy]);

  const savingsPct =
    step.kind === 'ready' && step.beforeBytes > 0 ? Math.round((1 - step.afterBytes / step.beforeBytes) * 100) : 0;

  return (
    <div className="modal-backdrop" onPointerDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="modal-card" role="dialog" aria-modal="true" aria-label="Compress PDF" data-testid="compress-dialog">
        <h2>Compress PDF</h2>

        {step.kind === 'configure' && (
          <>
            <div className="field">
              <span>Mode</span>
              <div className="navbar-group">
                <label
                  title="Lossless — strips metadata bloat and re-serializes the file. Keeps all text selectable. Modest savings. Free to run; downloading the result uses one of your monthly exports."
                >
                  <input type="radio" checked={mode === 'tidy'} onChange={() => changeMode('tidy')} data-testid="compress-mode-tidy" /> Tidy
                  (free to run)
                </label>
                <label title="Rasterizes every page to a JPEG image. Can shrink scanned or image-heavy PDFs a lot, but text is no longer selectable. Uses one of your monthly compressions.">
                  <input
                    type="radio"
                    checked={mode === 'aggressive'}
                    onChange={() => changeMode('aggressive')}
                    data-testid="compress-mode-aggressive"
                  />{' '}
                  Aggressive
                </label>
              </div>
            </div>

            {mode === 'tidy' && (
              <p className="muted">Keeps text selectable, modest savings — strips metadata bloat and re-serializes the file.</p>
            )}

            {mode === 'aggressive' && (
              <>
                <p className="alert-error" role="alert" data-testid="compress-aggressive-warning">
                  Text will no longer be selectable — every page is flattened to an image.
                </p>
                <label className="toolbar-field">
                  <span>Resolution</span>
                  <input
                    type="range"
                    min={MIN_DPI}
                    max={MAX_DPI}
                    step={10}
                    value={dpi}
                    onChange={(e) => changeDpi(Number(e.target.value))}
                    aria-label="Resolution (DPI)"
                    title="Higher DPI keeps more detail but produces a larger file. Range 150–300 DPI."
                    data-testid="compress-dpi"
                  />
                  <span className="muted">{dpi} DPI</span>
                </label>
                <label className="toolbar-field">
                  <span>Quality</span>
                  <input
                    type="range"
                    min={0.1}
                    max={1}
                    step={0.05}
                    value={quality}
                    onChange={(e) => changeQuality(Number(e.target.value))}
                    aria-label="Quality"
                    title="Lower quality shrinks the file more but loses more image detail."
                    data-testid="compress-quality"
                  />
                  <span className="muted">{Math.round(quality * 100)}%</span>
                </label>
                {estimatedBytes !== null && (
                  <p
                    className="muted"
                    title="A heuristic based on page area, DPI and quality only — actual output depends heavily on page content."
                    data-testid="compress-estimate"
                  >
                    Estimated: ~{formatBytes(estimatedBytes)} (rough)
                  </p>
                )}
                {meter && <p className="muted">{meter}</p>}
              </>
            )}

            <div className="navbar-group">
              <button type="button" className="btn btn-small" onClick={onClose} title="Close without compressing.">
                Cancel
              </button>
              <span className="navbar-spacer" />
              <button
                type="button"
                className="btn btn-small btn-primary"
                disabled={!dto}
                onClick={onRun}
                title={
                  mode === 'tidy'
                    ? 'Compress losslessly — keeps text selectable.'
                    : 'Rasterize and compress — text will no longer be selectable.'
                }
                data-testid="compress-run"
              >
                Compress
              </button>
            </div>
          </>
        )}

        {step.kind === 'confirm-redaction' && (
          <>
            <p className="alert-error" role="alert" data-testid="compress-redaction-confirm">
              {step.count} region{step.count === 1 ? '' : 's'} will be permanently redacted. This cannot be undone in the
              compressed file — the underlying content is destroyed, not just hidden.
            </p>
            <div className="navbar-group">
              <button
                type="button"
                className="btn btn-small"
                onClick={() => setStep({ kind: 'configure' })}
                title="Go back without redacting or compressing."
                data-testid="compress-redaction-confirm-cancel"
              >
                Cancel
              </button>
              <span className="navbar-spacer" />
              <button
                type="button"
                className="btn btn-small btn-primary"
                onClick={onConfirmRedaction}
                title="Permanently redact these regions in the compressed output and continue."
                data-testid="compress-redaction-confirm-continue"
              >
                Redact and compress
              </button>
            </div>
          </>
        )}

        {step.kind === 'granting' && <p>Checking your plan…</p>}

        {step.kind === 'generating' && (
          <>
            <p>Compressing your PDF…</p>
            {step.progress && (
              <div className="meter-track">
                <div
                  className="meter-fill"
                  style={{ width: `${step.progress.total > 0 ? Math.round((step.progress.done / step.progress.total) * 100) : 0}%` }}
                />
              </div>
            )}
            <div className="navbar-group">
              <span className="navbar-spacer" />
              <button type="button" className="btn btn-small" onClick={onCancelGenerating} title="Stop compressing.">
                Cancel
              </button>
            </div>
          </>
        )}

        {step.kind === 'ready' && (
          <>
            <p className="alert-info" data-testid="compress-result">
              {formatBytes(step.beforeBytes)} → {formatBytes(step.afterBytes)} ({savingsPct}% smaller)
            </p>
            <div className="navbar-group">
              <button type="button" className="btn btn-small" onClick={onClose} title="Close this dialog.">
                Close
              </button>
              <span className="navbar-spacer" />
              <button
                type="button"
                className="btn btn-small btn-primary"
                onClick={onDownload}
                disabled={downloadBusy}
                title={
                  mode === 'tidy'
                    ? 'Download the compressed PDF — uses one of your monthly exports.'
                    : 'Download the compressed PDF.'
                }
                data-testid="compress-download"
              >
                {downloadBusy ? 'Checking your plan…' : 'Download'}
              </button>
            </div>
          </>
        )}

        {step.kind === 'upsell' && (
          <>
            <p className="alert-error" role="alert">
              {step.meter === 'export'
                ? `You've used ${step.used}/${step.limit} free exports this month — downloading a compressed PDF counts as an export.`
                : `You've used ${step.used}/${step.limit} free aggressive compressions this month.`}
              {step.resetsAt ? ` Resets ${new Date(step.resetsAt).toLocaleDateString()}.` : ''}
            </p>
            <div className="navbar-group">
              <button type="button" className="btn btn-small" onClick={onClose} title="Close without compressing.">
                Not now
              </button>
              <span className="navbar-spacer" />
              <button
                type="button"
                className="btn btn-small btn-primary"
                onClick={() => navigate('/pricing')}
                title="See Premium plans (unlimited aggressive compressions)."
              >
                Upgrade to Premium
              </button>
            </div>
          </>
        )}

        {step.kind === 'error' && (
          <>
            <p className="alert-error" role="alert">
              {step.message}
            </p>
            <div className="navbar-group">
              <button type="button" className="btn btn-small" onClick={onClose} title="Close this dialog.">
                Close
              </button>
              <span className="navbar-spacer" />
              <button
                type="button"
                className="btn btn-small btn-primary"
                onClick={onRun}
                title="Try compressing again."
                data-testid="compress-retry"
              >
                Retry
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}

function describeExportError(err: ExportError): string {
  switch (err.code) {
    case 'SOURCE_ENCRYPTED':
      return 'A source document is encrypted and cannot be compressed.';
    case 'SOURCE_PARSE_FAILED':
      return 'A source document could not be read. Try re-opening the project and compressing again.';
    case 'RASTERIZER_REQUIRED':
      return 'This document has blur/redaction regions that require page rendering support, which is unavailable in this browser.';
    default:
      return err.message;
  }
}
