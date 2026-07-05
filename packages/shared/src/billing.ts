// ---- billing.ts (foundation §4.2 billing_accounts, §5.3 billing endpoints) ----
import { z } from 'zod';
import { PlanIdSchema } from './entitlements';

// billing_accounts.status CHECK constraint (§4.2) — canonical.
export const SubscriptionStatusSchema = z.enum([
  'none',
  'active',
  'trialing',
  'past_due',
  'canceled',
  'incomplete',
  'unpaid',
]);
export type SubscriptionStatus = z.infer<typeof SubscriptionStatusSchema>;

// GET /api/billing/subscription — 200 {plan, status, currentPeriodEnd, cancelAtPeriodEnd}
// (from DB, never live Stripe).
export const BillingDTOSchema = z.object({
  plan: PlanIdSchema,
  status: SubscriptionStatusSchema,
  currentPeriodEnd: z.string().datetime().nullable(),
  cancelAtPeriodEnd: z.boolean(),
});
export type BillingDTO = z.infer<typeof BillingDTOSchema>;
