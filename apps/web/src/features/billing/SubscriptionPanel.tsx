import { useEffect, useState } from 'react';
import type { BillingDTO } from '@pdfsuite/shared';
import { ApiError, billingApi } from '../../api/client';

// Small panel showing subscription status + a "Manage subscription" button (Stripe Billing
// Portal). Not wired into a route by this phase's plan but ready for the dashboard/settings UI
// to mount — kept here rather than inline in DashboardPage to keep that file focused.
export function SubscriptionPanel(): JSX.Element {
  const [billing, setBilling] = useState<BillingDTO | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    billingApi
      .subscription()
      .then(setBilling)
      .catch((err) => setError(err instanceof Error ? err.message : 'Could not load subscription.'));
  }, []);

  async function handleManage(): Promise<void> {
    setError(null);
    setSubmitting(true);
    try {
      const { url } = await billingApi.portal();
      window.location.href = url;
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not open billing portal.');
      setSubmitting(false);
    }
  }

  if (!billing) return <></>;

  return (
    <div className="card subscription-panel">
      <h3>Subscription</h3>
      <p>
        Plan: <strong>{billing.plan}</strong> · Status: {billing.status}
        {billing.currentPeriodEnd &&
          ` · Renews ${new Date(billing.currentPeriodEnd).toLocaleDateString()}`}
        {billing.cancelAtPeriodEnd && ' (cancels at period end)'}
      </p>
      {error && (
        <p className="alert-error" role="alert">
          {error}
        </p>
      )}
      {billing.plan === 'premium' && (
        <button className="btn btn-small" onClick={() => void handleManage()} disabled={submitting}>
          {submitting ? 'Opening…' : 'Manage subscription'}
        </button>
      )}
    </div>
  );
}
