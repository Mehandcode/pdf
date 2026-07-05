import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import type { EntitlementsDTO } from '@pdfsuite/shared';
import { entitlementsApi } from '../../api/client';

// Landed here after Stripe Checkout success (APP_ORIGIN/billing/success, foundation §5.3).
// The webhook that actually flips the plan may land a moment after redirect, so this refreshes
// entitlements and shows the resolved plan rather than assuming success.
export function BillingSuccessPage(): JSX.Element {
  const [entitlements, setEntitlements] = useState<EntitlementsDTO | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    entitlementsApi
      .me()
      .then(setEntitlements)
      .finally(() => setLoading(false));
  }, []);

  return (
    <div className="page-shell">
      <main className="page-content">
        <div className="card auth-card">
          <h1>Thanks!</h1>
          {loading ? (
            <p>Checking your subscription…</p>
          ) : entitlements?.plan === 'premium' ? (
            <p>You're on Premium. All limits are now raised and premium tools are unlocked.</p>
          ) : (
            <p>
              Your payment is processing — this can take a few seconds. Refresh the dashboard shortly if
              Premium doesn't show up yet.
            </p>
          )}
          <Link className="btn btn-primary" to="/dashboard">
            Go to dashboard
          </Link>
        </div>
      </main>
    </div>
  );
}
