import { useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { PLAN_LIMITS, type EntitlementsDTO } from '@pdfsuite/shared';
import { ApiError, billingApi, entitlementsApi } from '../../api/client';
import { useSessionStore } from '../../stores/session';

function formatBytes(bytes: number): string {
  return `${Math.round(bytes / (1024 * 1024))} MB`;
}

function formatMonthly(n: number): string {
  return n === -1 ? 'Unlimited' : `${n} / month`;
}

export function PricingPage(): JSX.Element {
  const navigate = useNavigate();
  const status = useSessionStore((s) => s.status);
  const [entitlements, setEntitlements] = useState<EntitlementsDTO | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (status !== 'authenticated') return;
    entitlementsApi
      .me()
      .then(setEntitlements)
      .catch(() => {
        /* advisory only — pricing table still renders from PLAN_LIMITS */
      });
  }, [status]);

  async function handleUpgrade(): Promise<void> {
    if (status !== 'authenticated') {
      navigate('/login');
      return;
    }
    setError(null);
    setSubmitting(true);
    try {
      const { url } = await billingApi.checkout();
      window.location.href = url;
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not start checkout.');
      setSubmitting(false);
    }
  }

  const isPremium = entitlements?.plan === 'premium';

  return (
    <div className="page-shell">
      <header className="topbar">
        <h1>PDFSuite</h1>
        <div className="topbar-right">
          {status === 'authenticated' ? (
            <Link className="btn btn-small" to="/dashboard">
              Dashboard
            </Link>
          ) : (
            <Link className="btn btn-small" to="/login">
              Sign in
            </Link>
          )}
        </div>
      </header>

      <main className="page-content">
        <h2>Plans</h2>
        {error && (
          <p className="alert-error" role="alert">
            {error}
          </p>
        )}
        <div className="plan-grid">
          <div className="card plan-card">
            <h3>Free</h3>
            <ul className="plan-features">
              <li>{formatBytes(PLAN_LIMITS.free.maxPdfBytes)} per document</li>
              <li>{PLAN_LIMITS.free.maxPages} pages per project</li>
              <li>{PLAN_LIMITS.free.maxProjects} saved projects</li>
              <li>{formatMonthly(PLAN_LIMITS.free.exportsPerMonth)} exports</li>
              <li>{formatMonthly(PLAN_LIMITS.free.comparisonsPerMonth)} comparisons</li>
              <li>Core annotation tools</li>
              <li>Manual save only</li>
            </ul>
          </div>
          <div className="card plan-card plan-card-premium">
            <h3>Premium</h3>
            <ul className="plan-features">
              <li>{formatBytes(PLAN_LIMITS.premium.maxPdfBytes)} per document</li>
              <li>{PLAN_LIMITS.premium.maxPages} pages per project</li>
              <li>{PLAN_LIMITS.premium.maxProjects} saved projects</li>
              <li>{formatMonthly(PLAN_LIMITS.premium.exportsPerMonth)} exports</li>
              <li>{formatMonthly(PLAN_LIMITS.premium.comparisonsPerMonth)} comparisons</li>
              <li>All annotation tools, incl. signatures &amp; links</li>
              <li>Autosave &amp; recovery</li>
            </ul>
            {isPremium ? (
              <p className="alert-info">You're already on Premium.</p>
            ) : (
              <button className="btn btn-primary" onClick={() => void handleUpgrade()} disabled={submitting}>
                {submitting ? 'Redirecting…' : 'Upgrade to Premium'}
              </button>
            )}
          </div>
        </div>
      </main>
    </div>
  );
}
