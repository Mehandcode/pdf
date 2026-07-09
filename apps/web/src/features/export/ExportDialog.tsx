// Export dialog (02-export-compare.md §4): configure -> granting -> generating -> ready state
// machine. Grant (`consume('export')`) always happens BEFORE any pdf-lib/extraction work (§4.2)
// and exactly once per generated blob — Download/Print/Share never re-consume.
import { useCallback, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  ExportError,
  exportDocx,
  exportPdf,
  parsePageRanges,
  renderPdfPageToImageData,
  type ExportProgress,
} from '@pdfsuite/pdf-engine';
import type { EntitlementsDTO } from '@pdfsuite/shared';
import { ApiError, entitlementsApi } from '../../api/client';
import type { EngineContext } from '../../engine/EngineContext';
import { projectsApi } from '../../api/client';
import { useAnnotationsStore } from '../../stores/annotations';
import { useObjectsStore } from '../../stores/objects';
import { useProjectStore } from '../../stores/project';
import { useViewerStore } from '../../stores/viewer';
import { canShareFile, downloadBlob, printPdfBlob, sanitizeFilename, shareBlob } from './deliver';

type Format = 'pdf' | 'docx';
type SelectionMode = 'all' | 'current' | 'custom';

type Step =
  | { kind: 'configure' }
  | { kind: 'confirm-redaction'; count: number }
  | { kind: 'granting' }
  | { kind: 'generating'; progress: ExportProgress | { phase: string; done: number; total: number } | null }
  | { kind: 'ready'; blob: Blob; filename: string }
  | { kind: 'upsell'; used: number; limit: number; resetsAt: string | null }
  | { kind: 'error'; message: string };

export interface ExportDialogProps {
  engine: EngineContext;
  entitlements: EntitlementsDTO | null;
  onClose(): void;
}

function extensionFor(format: Format): string {
  return format === 'pdf' ? 'pdf' : 'docx';
}

export function ExportDialog({ engine, entitlements, onClose }: ExportDialogProps): JSX.Element {
  const navigate = useNavigate();
  const dto = useProjectStore((s) => s.current);
  const pages = useAnnotationsStore((s) => s.pages);
  const annotations = useAnnotationsStore((s) => s.annotations);
  const objects = useObjectsStore((s) => s.objects);
  const currentPage = useViewerStore((s) => s.currentPage);

  const [format, setFormat] = useState<Format>('pdf');
  const [selectionMode, setSelectionMode] = useState<SelectionMode>('all');
  const [rangeText, setRangeText] = useState('');
  const [step, setStep] = useState<Step>({ kind: 'configure' });

  // One grant per generation attempt (§4.2 "one grant per generation.md"); Retry-after-engine-
  // failure reuses the held grant (E3) instead of consuming again.
  const grantedRef = useRef(false);
  const abortRef = useRef<AbortController | null>(null);

  const rangeResult = useMemo(() => {
    if (selectionMode !== 'custom') return null;
    return parsePageRanges(rangeText, pages.length);
  }, [selectionMode, rangeText, pages.length]);

  const selection = useMemo((): number[] | undefined => {
    if (selectionMode === 'all') return undefined;
    if (selectionMode === 'current') return [currentPage];
    return rangeResult?.ok ? rangeResult.pages : undefined;
  }, [selectionMode, currentPage, rangeResult]);

  // WS3 (§4.3/§4.4): redaction is permanent on export — count regions in the CURRENT selection
  // scope. Drives BOTH the PDF confirm copy ("N region(s) will be permanently redacted") and the
  // DOCX lockout: DOCX rebuilds the document from extracted text, which would silently BYPASS the
  // redaction bake, so it must be unavailable while redactions are in scope. Blur does not block
  // DOCX (blur is cosmetic and honest about it).
  const redactionsInScope = useMemo(() => {
    const scoped = selection === undefined ? null : new Set(selection);
    return objects.filter((o) => o.type === 'redaction' && (scoped === null || scoped.has(o.page))).length;
  }, [objects, selection]);

  const canGenerate =
    dto !== null &&
    (selectionMode !== 'custom' || (rangeResult !== null && rangeResult.ok && rangeResult.pages.length > 0)) &&
    !(format === 'docx' && redactionsInScope > 0);

  const meter = useMemo(() => {
    if (!entitlements) return null;
    const limit = entitlements.limits.exportsPerMonth;
    const used = entitlements.usage.exportsThisPeriod;
    if (limit === -1) return 'Unlimited exports this month.';
    const remaining = Math.max(0, limit - used);
    return `${remaining} of ${limit} exports left this month.`;
  }, [entitlements]);

  const runEngine = useCallback(async (): Promise<void> => {
    if (!dto) return;
    const signal = new AbortController();
    abortRef.current = signal;
    setStep({ kind: 'generating', progress: null });
    try {
      const registry = engine.docs.asDocumentRegistry();
      const filenameBase = sanitizeFilename(dto.name);
      let blob: Blob;
      if (format === 'pdf') {
        // AssetSource.get is synchronous, so pre-fetch every referenced image's bytes first.
        const assetBytes = new Map<string, { bytes: Uint8Array; mime: 'image/png' | 'image/jpeg' }>();
        const needed = new Set<string>();
        for (const o of objects) if (o.type === 'image') needed.add(o.processedAssetId ?? o.asset.assetId);
        for (const assetId of needed) {
          const buf = await projectsApi.getAssetContent(dto.id, assetId);
          const owner = objects.find(
            (o): o is Extract<typeof o, { type: 'image' }> =>
              o.type === 'image' && (o.processedAssetId ?? o.asset.assetId) === assetId,
          );
          // A processed derivative's mime comes from its recorded `compression.format`, NOT the
          // original `asset.mime` (a PNG-sourced image compressed by the image panel is JPEG
          // bytes — labelling those image/png would make pdf-lib embedPng throw). Only 'jpeg' is
          // producible today ('webp' is schema-reserved and pdf-lib cannot embed it), so anything
          // other than an original asset maps to image/jpeg even if compression is absent.
          const mime: 'image/png' | 'image/jpeg' =
            owner && owner.processedAssetId === assetId ? 'image/jpeg' : owner?.asset.mime ?? 'image/png';
          assetBytes.set(assetId, { bytes: new Uint8Array(buf), mime });
        }
        blob = await exportPdf({
          registry,
          pages,
          annotations,
          objects,
          assets: { get: (id) => assetBytes.get(id) },
          docMetadata: dto.docMetadata,
          selection,
          rasterize: renderPdfPageToImageData,
          onProgress: (p) => setStep({ kind: 'generating', progress: p }),
          signal: signal.signal,
        });
      } else {
        blob = await exportDocx({
          registry,
          pages,
          selection,
          docMetadata: dto.docMetadata,
          onProgress: (p) => setStep({ kind: 'generating', progress: p }),
          signal: signal.signal,
        });
      }
      setStep({ kind: 'ready', blob, filename: `${filenameBase}.${extensionFor(format)}` });
    } catch (err) {
      if (err instanceof ExportError) {
        if (err.code === 'CANCELLED') {
          setStep({ kind: 'configure' });
          return;
        }
        if (err.code === 'EMPTY_TEXT') {
          setStep({ kind: 'error', message: 'This document appears to be scanned — DOCX export would be empty.' });
          return;
        }
        setStep({ kind: 'error', message: describeExportError(err) });
        return;
      }
      setStep({ kind: 'error', message: err instanceof Error ? err.message : 'Export failed.' });
    }
  }, [dto, engine, format, pages, annotations, objects, selection]);

  const proceedToGrant = useCallback((): void => {
    if (!dto) return;
    setStep({ kind: 'granting' });
    entitlementsApi.consume('export').then(
      () => {
        grantedRef.current = true;
        void runEngine();
      },
      (err: unknown) => {
        if (err instanceof ApiError && err.code === 'LIMIT_EXCEEDED') {
          const details = err.details as { limit?: number; used?: number; resetsAt?: string } | undefined;
          setStep({ kind: 'upsell', used: details?.used ?? 0, limit: details?.limit ?? 0, resetsAt: details?.resetsAt ?? null });
          return;
        }
        if (err instanceof ApiError && err.code === 'AUTH_REQUIRED') {
          setStep({ kind: 'error', message: 'Please sign in to export.' });
          return;
        }
        setStep({ kind: 'error', message: err instanceof Error ? err.message : 'Could not verify your plan.' });
      },
    );
  }, [dto, runEngine]);

  const onGenerate = useCallback((): void => {
    if (!canGenerate || !dto) return;
    if (grantedRef.current) {
      // Retry after an engine (not grant) failure — reuse the held grant (§4.2 E3), no re-consume.
      void runEngine();
      return;
    }
    // WS3: redaction is permanent on export — confirm before spending the grant. (Only PDF can
    // reach here with redactions in scope; canGenerate blocks DOCX in that state.)
    if (format === 'pdf' && redactionsInScope > 0) {
      setStep({ kind: 'confirm-redaction', count: redactionsInScope });
      return;
    }
    proceedToGrant();
  }, [canGenerate, dto, format, redactionsInScope, runEngine, proceedToGrant]);

  const onConfirmRedaction = useCallback((): void => {
    proceedToGrant();
  }, [proceedToGrant]);

  // Changing format/selection invalidates any generated blob and any held grant (§4.2: "changing
  // format or page selection invalidates the blob -> next Generate consumes again").
  const invalidate = useCallback((): void => {
    grantedRef.current = false;
    abortRef.current?.abort();
    setStep({ kind: 'configure' });
  }, []);

  const changeFormat = useCallback(
    (next: Format): void => {
      setFormat(next);
      if (grantedRef.current) invalidate();
    },
    [invalidate],
  );

  const changeSelectionMode = useCallback(
    (next: SelectionMode): void => {
      setSelectionMode(next);
      if (grantedRef.current) invalidate();
    },
    [invalidate],
  );

  const changeRangeText = useCallback(
    (next: string): void => {
      setRangeText(next);
      if (grantedRef.current) invalidate();
    },
    [invalidate],
  );

  const onCancelGenerating = useCallback((): void => {
    abortRef.current?.abort();
  }, []);

  const onDownload = useCallback((): void => {
    if (step.kind !== 'ready') return;
    downloadBlob(step.blob, step.filename);
  }, [step]);

  const onPrint = useCallback((): void => {
    if (step.kind !== 'ready') return;
    void printPdfBlob(step.blob);
  }, [step]);

  const onShare = useCallback((): void => {
    if (step.kind !== 'ready') return;
    void shareBlob(step.blob, step.filename, dto?.name ?? step.filename);
  }, [step, dto]);

  const shareSupported = useMemo(() => {
    try {
      return canShareFile(new File([], 'probe.pdf', { type: 'application/pdf' }));
    } catch {
      return false;
    }
  }, []);

  return (
    <div className="modal-backdrop" onPointerDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="modal-card" role="dialog" aria-modal="true" aria-label="Export" data-testid="export-dialog">
        <h2>Export</h2>

        {step.kind === 'configure' && (
          <>
            <div className="field">
              <span>Format</span>
              <div className="navbar-group">
                <label>
                  <input type="radio" checked={format === 'pdf'} onChange={() => changeFormat('pdf')} /> PDF
                </label>
                <label>
                  <input
                    type="radio"
                    checked={format === 'docx'}
                    onChange={() => changeFormat('docx')}
                    disabled={redactionsInScope > 0}
                    data-testid="export-format-docx"
                  />{' '}
                  DOCX (text only)
                </label>
              </div>
              {redactionsInScope > 0 && (
                <p className="muted" data-testid="export-docx-blocked">
                  DOCX export is unavailable while redactions exist — redaction can only be applied to PDF output.
                </p>
              )}
            </div>
            <div className="field">
              <span>Pages</span>
              <div className="navbar-group">
                <label>
                  <input type="radio" checked={selectionMode === 'all'} onChange={() => changeSelectionMode('all')} /> All pages
                </label>
                <label>
                  <input type="radio" checked={selectionMode === 'current'} onChange={() => changeSelectionMode('current')} /> Current page
                </label>
                <label>
                  <input type="radio" checked={selectionMode === 'custom'} onChange={() => changeSelectionMode('custom')} /> Custom range
                </label>
              </div>
              {selectionMode === 'custom' && (
                <>
                  <input
                    className="input"
                    placeholder="e.g. 1-5, 8"
                    value={rangeText}
                    onChange={(e) => changeRangeText(e.target.value)}
                    aria-label="Page range"
                    data-testid="export-range-input"
                  />
                  {rangeResult && !rangeResult.ok && (
                    <p className="alert-error" role="alert">
                      {describeRangeError(rangeResult.error)}
                    </p>
                  )}
                </>
              )}
            </div>
            {meter && <p className="muted">{meter}</p>}
            <div className="navbar-group">
              <button type="button" className="btn btn-small" onClick={onClose}>
                Cancel
              </button>
              <span className="navbar-spacer" />
              <button
                type="button"
                className="btn btn-small btn-primary"
                disabled={!canGenerate}
                onClick={onGenerate}
                data-testid="export-generate"
              >
                Generate
              </button>
            </div>
          </>
        )}

        {step.kind === 'confirm-redaction' && (
          <>
            <p className="alert-error" role="alert" data-testid="export-redaction-confirm">
              {step.count} region{step.count === 1 ? '' : 's'} will be permanently redacted. This cannot be undone after export —
              the underlying content is destroyed, not just hidden.
            </p>
            <div className="navbar-group">
              <button type="button" className="btn btn-small" onClick={() => setStep({ kind: 'configure' })}>
                Cancel
              </button>
              <span className="navbar-spacer" />
              <button
                type="button"
                className="btn btn-small btn-primary"
                onClick={onConfirmRedaction}
                data-testid="export-redaction-confirm-continue"
              >
                Redact and export
              </button>
            </div>
          </>
        )}

        {step.kind === 'granting' && <p>Checking your plan…</p>}

        {step.kind === 'generating' && (
          <>
            <p>Generating your {format.toUpperCase()}…</p>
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
              <button type="button" className="btn btn-small" onClick={onCancelGenerating}>
                Cancel
              </button>
            </div>
          </>
        )}

        {step.kind === 'ready' && (
          <>
            <p className="alert-info">Your {format.toUpperCase()} is ready.</p>
            <div className="navbar-group">
              <button type="button" className="btn btn-small" onClick={onClose}>
                Close
              </button>
              <span className="navbar-spacer" />
              {shareSupported && (
                <button type="button" className="btn btn-small" onClick={onShare} data-testid="export-share">
                  Share
                </button>
              )}
              {format === 'pdf' && (
                <button type="button" className="btn btn-small" onClick={onPrint} data-testid="export-print">
                  Print
                </button>
              )}
              <button type="button" className="btn btn-small btn-primary" onClick={onDownload} data-testid="export-download">
                Download
              </button>
            </div>
          </>
        )}

        {step.kind === 'upsell' && (
          <>
            <p className="alert-error" role="alert">
              You&apos;ve used {step.used}/{step.limit} free exports this month.
              {step.resetsAt ? ` Resets ${new Date(step.resetsAt).toLocaleDateString()}.` : ''}
            </p>
            <div className="navbar-group">
              <button type="button" className="btn btn-small" onClick={onClose}>
                Not now
              </button>
              <span className="navbar-spacer" />
              <button type="button" className="btn btn-small btn-primary" onClick={() => navigate('/pricing')}>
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
            <p className="muted">This export was counted; contact support if it repeats.</p>
            <div className="navbar-group">
              <button type="button" className="btn btn-small" onClick={onClose}>
                Close
              </button>
              <span className="navbar-spacer" />
              <button type="button" className="btn btn-small" onClick={invalidate}>
                Start over
              </button>
              <button type="button" className="btn btn-small btn-primary" onClick={onGenerate}>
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
      return 'A source document is encrypted and cannot be exported.';
    case 'SOURCE_PARSE_FAILED':
      return 'A source document could not be read. Try re-opening the project and exporting again.';
    case 'BAD_SELECTION':
      return 'The selected pages are invalid for this document.';
    case 'UNKNOWN_DOCUMENT':
      return 'A referenced document could not be found.';
    case 'RASTERIZER_REQUIRED':
      return 'This document has blur/redaction regions that require page rendering support, which is unavailable in this browser.';
    default:
      return err.message;
  }
}

function describeRangeError(error: { code: string; page?: number; max?: number; from?: number; to?: number }): string {
  switch (error.code) {
    case 'EMPTY':
      return 'Enter a page range, e.g. "1-5, 8".';
    case 'SYNTAX':
      return 'Could not parse that range — use numbers, dashes and commas, e.g. "1-5, 8".';
    case 'OUT_OF_BOUNDS':
      return `Page ${error.page} is out of range (max ${error.max}).`;
    case 'REVERSED':
      return `Range ${error.from}-${error.to} is reversed.`;
    default:
      return 'Invalid page range.';
  }
}
