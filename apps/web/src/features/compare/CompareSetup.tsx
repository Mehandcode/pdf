// Compare setup screen (02-export-compare.md §6): two document pickers, range inputs, a pairing
// preview, and the `consume('comparison')`-gated Compare button (§6.4).
import { useMemo } from 'react';
import { useNavigate } from 'react-router-dom';
import { useCompareStore } from '../../stores/compare';
import { DocumentPicker } from './DocumentPicker';

export function CompareSetup(): JSX.Element {
  const navigate = useNavigate();
  const a = useCompareStore((s) => s.a);
  const b = useCompareStore((s) => s.b);
  const status = useCompareStore((s) => s.status);
  const error = useCompareStore((s) => s.error);
  const limit = useCompareStore((s) => s.limit);
  const previewPairing = useCompareStore((s) => s.previewPairing);
  const runCompare = useCompareStore((s) => s.runCompare);

  const ready = a.documentId !== null && b.documentId !== null;

  const preview = useMemo(() => (ready ? previewPairing() : null), [ready, previewPairing, a.rangeInput, b.rangeInput]);

  return (
    <div className="page-content">
      <div className="card">
        <h2>Compare two documents</h2>
        <p className="muted">Pick a document for each side, then compare their text (and optionally pixels).</p>
      </div>

      <div className="plan-grid">
        <DocumentPicker side="a" label="A (old)" />
        <DocumentPicker side="b" label="B (new)" />
      </div>

      {preview && (
        <div className="card" data-testid="compare-pairing-preview">
          <h3>Pairing preview</h3>
          <ul className="plan-features">
            {preview.map((p) => (
              <li key={p.pairIndex}>
                {p.aPage !== null ? `A p.${p.aPage + 1}` : '—'} ⟷ {p.bPage !== null ? `B p.${p.bPage + 1}` : `— (added page)`}
              </li>
            ))}
          </ul>
        </div>
      )}

      {status === 'error' && error && (
        <p className="alert-error" role="alert">
          {error}
        </p>
      )}

      {status === 'error' && limit && (
        <div className="alert-error" role="alert">
          <p>
            You&apos;ve used {limit.used}/{limit.limit} free comparisons this month.
            {limit.resetsAt ? ` Resets ${new Date(limit.resetsAt).toLocaleDateString()}.` : ''}
          </p>
          <button type="button" className="btn btn-small btn-primary" onClick={() => navigate('/pricing')}>
            Upgrade to Premium
          </button>
        </div>
      )}

      <div className="navbar-group">
        <button
          type="button"
          className="btn btn-primary"
          disabled={!ready || status === 'granting' || status === 'running'}
          onClick={() => void runCompare()}
          data-testid="compare-run"
        >
          {status === 'granting' ? 'Checking your plan…' : status === 'running' ? 'Comparing…' : 'Compare'}
        </button>
      </div>
    </div>
  );
}
