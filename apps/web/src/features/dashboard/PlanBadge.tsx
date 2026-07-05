import type { PlanId } from '@pdfsuite/shared';

export function PlanBadge({ plan }: { plan: PlanId }): JSX.Element {
  return <span className={`badge badge-${plan}`}>{plan === 'premium' ? 'Premium' : 'Free'}</span>;
}
