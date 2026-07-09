// OcrRunButton.tsx (Task 9, WS4) — "Run OCR" (current page) + "OCR all pages", shown in the
// annotate toolbar's text-tool group (AnnotateToolbar renders this only while the text tool is
// active, mirroring ImageToolControls' `activeTool === 'image'` gating). Owns the visible
// progress/upsell/error UI around `useOcr.ts`'s flow; all the detect/meter/recognize logic lives
// there — this component is presentation + wiring only.
import { useNavigate } from 'react-router-dom';
import type { EntitlementsDTO } from '@pdfsuite/shared';
import type { EngineContext } from '../../engine/EngineContext';
import { useAnnotationsStore } from '../../stores/annotations';
import { useViewerStore } from '../../stores/viewer';
import { useOcr } from './useOcr';

export interface OcrRunButtonProps {
  engine: EngineContext;
  entitlements: EntitlementsDTO | null;
}

export function OcrRunButton({ engine, entitlements }: OcrRunButtonProps): JSX.Element {
  const navigate = useNavigate();
  const currentPage = useViewerStore((s) => s.currentPage);
  const pageCount = useAnnotationsStore((s) => s.pages.length);
  const { running, progress, upsell, error, notice, runPageOcr, cancel, dismissUpsell, dismissError, dismissNotice } = useOcr();

  const meter = (() => {
    if (!entitlements) return null;
    const limit = entitlements.limits.ocrPagesPerMonth;
    const used = entitlements.usage.ocrPagesThisPeriod;
    if (limit === -1) return 'Unlimited OCR pages this month.';
    const remaining = Math.max(0, limit - used);
    return `${remaining} of ${limit} OCR pages left this month.`;
  })();

  const runCurrentPage = (): void => {
    void runPageOcr(engine, [currentPage]);
  };
  const runAllPages = (): void => {
    void runPageOcr(engine, Array.from({ length: pageCount }, (_, i) => i));
  };

  const progressPct =
    progress && progress.scannedPageTotal > 0
      ? Math.round(((progress.scannedPageDone + progress.pageFraction) / progress.scannedPageTotal) * 100)
      : 0;

  return (
    <span className="toolbar-field" role="group" aria-label="OCR">
      <button
        type="button"
        className="btn btn-small"
        disabled={running}
        title={running ? 'OCR is already running on this document.' : 'Recognize text on the current page and make it editable.'}
        onClick={runCurrentPage}
        data-testid="ocr-run-page"
      >
        {running ? 'Running OCR…' : 'Run OCR'}
      </button>

      <details className="toolbar-field" data-testid="ocr-more">
        <summary title="More OCR options" aria-label="More OCR options">
          ▾
        </summary>
        <button
          type="button"
          className="btn btn-small"
          disabled={running || pageCount === 0}
          title="Recognize text on every page of this document and make it editable."
          onClick={runAllPages}
          data-testid="ocr-run-all"
        >
          OCR all pages
        </button>
      </details>

      {meter && (
        <span className="muted" data-testid="ocr-meter">
          {meter}
        </span>
      )}

      {running && (
        <span className="toolbar-field" data-testid="ocr-progress">
          <div className="meter-track">
            <div className="meter-fill" style={{ width: `${progressPct}%` }} />
          </div>
          <span className="muted">
            {progress && progress.scannedPageTotal > 0
              ? `Page ${Math.min(progress.scannedPageDone + 1, progress.scannedPageTotal)} of ${progress.scannedPageTotal}`
              : 'Preparing…'}
          </span>
          <button type="button" className="btn btn-small" onClick={cancel} title="Stop OCR." data-testid="ocr-cancel">
            Cancel
          </button>
        </span>
      )}

      {error && (
        <span className="alert-error" role="alert" data-testid="ocr-error">
          {error}
          <button type="button" className="btn btn-small" onClick={dismissError} title="Dismiss this error.">
            Dismiss
          </button>
        </span>
      )}

      {notice && (
        <span className="muted" role="status" data-testid="ocr-notice">
          {notice}
          <button type="button" className="btn btn-small" onClick={dismissNotice} title="Dismiss this notice.">
            Dismiss
          </button>
        </span>
      )}

      {upsell && (
        <div className="modal-backdrop" onPointerDown={(e) => e.target === e.currentTarget && dismissUpsell()}>
          <div className="modal-card" role="dialog" aria-modal="true" aria-label="OCR limit reached" data-testid="ocr-upsell">
            <h2>You&apos;ve used {upsell.used}/{upsell.limit} free OCR pages this month</h2>
            <p className="muted">
              {upsell.resetsAt ? `Resets ${new Date(upsell.resetsAt).toLocaleDateString()}. ` : ''}
              Upgrade to Premium for unlimited OCR pages.
            </p>
            <div className="navbar-group">
              <button type="button" className="btn btn-small" onClick={dismissUpsell} title="Close without upgrading.">
                Not now
              </button>
              <span className="navbar-spacer" />
              <button
                type="button"
                className="btn btn-small btn-primary"
                onClick={() => navigate('/pricing')}
                title="See Premium plans (unlimited OCR pages)."
              >
                Upgrade to Premium
              </button>
            </div>
          </div>
        </div>
      )}
    </span>
  );
}
