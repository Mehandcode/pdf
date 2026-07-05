// resolveEntitlements() / consume() (foundation §4.2 usage_counters, §6.6, §7.3).
import { and, count, eq, sql } from 'drizzle-orm';
import type { PlanId } from '@pdfsuite/shared';
import { EntitlementsDTOSchema, PLAN_LIMITS, type EntitlementsDTO } from '@pdfsuite/shared';
import type { Db } from '../../db/client';
import { billingAccounts, projects, usageCounters } from '../../db/schema';
import { ApiError } from '../../plugins/errors';

export interface BillingRow {
  plan: string;
  status: string;
  currentPeriodEnd: Date | null;
  cancelAtPeriodEnd: boolean;
}

const PREMIUM_KEEPING_STATUSES = new Set(['active', 'trialing', 'past_due']);

/** §7.3 canonical plan resolution rule. */
export function effectivePlan(billing: Pick<BillingRow, 'plan' | 'status' | 'currentPeriodEnd'>): PlanId {
  if (
    billing.plan === 'premium' &&
    PREMIUM_KEEPING_STATUSES.has(billing.status) &&
    (billing.currentPeriodEnd === null || billing.currentPeriodEnd.getTime() > Date.now())
  ) {
    return 'premium';
  }
  return 'free';
}

/** First day of the current UTC month, as 'YYYY-MM-DD'. */
export function currentPeriodStartUTC(now: Date = new Date()): string {
  const y = now.getUTCFullYear();
  const m = now.getUTCMonth();
  return `${y}-${String(m + 1).padStart(2, '0')}-01`;
}

async function loadBillingRow(db: Db, userId: string): Promise<BillingRow> {
  const rows = await db
    .select()
    .from(billingAccounts)
    .where(eq(billingAccounts.userId, userId))
    .limit(1);
  if (rows.length === 0) {
    // Registration always creates this row in the same transaction; absence indicates a bug,
    // not a client-facing error state — but resolve safely to 'free/none' rather than 500.
    return { plan: 'free', status: 'none', currentPeriodEnd: null, cancelAtPeriodEnd: false };
  }
  return rows[0];
}

export async function resolveEntitlements(db: Db, userId: string): Promise<EntitlementsDTO> {
  const billing = await loadBillingRow(db, userId);
  const plan = effectivePlan(billing);
  const limits = PLAN_LIMITS[plan];

  const [{ value: projectCount }] = await db
    .select({ value: count() })
    .from(projects)
    .where(eq(projects.ownerId, userId));

  const periodStart = currentPeriodStartUTC();
  const usageRows = await db
    .select()
    .from(usageCounters)
    .where(and(eq(usageCounters.userId, userId), eq(usageCounters.periodStart, periodStart)));

  const exportsThisPeriod = usageRows.find((r) => r.metric === 'export')?.count ?? 0;
  const comparisonsThisPeriod = usageRows.find((r) => r.metric === 'comparison')?.count ?? 0;

  const dto: EntitlementsDTO = {
    plan,
    status: billing.status,
    currentPeriodEnd: billing.currentPeriodEnd ? billing.currentPeriodEnd.toISOString() : null,
    cancelAtPeriodEnd: billing.cancelAtPeriodEnd,
    limits: {
      maxPdfBytes: limits.maxPdfBytes,
      maxPages: limits.maxPages,
      maxProjects: limits.maxProjects,
      exportsPerMonth: limits.exportsPerMonth,
      comparisonsPerMonth: limits.comparisonsPerMonth,
      maxAnnotationsPerProject: limits.maxAnnotationsPerProject,
      maxSavePayloadBytes: limits.maxSavePayloadBytes,
      allowedTools: limits.allowedTools,
      autosave: limits.autosave,
    },
    usage: {
      projects: projectCount,
      exportsThisPeriod,
      comparisonsThisPeriod,
    },
  };

  return EntitlementsDTOSchema.parse(dto);
}

export type ConsumeMetric = 'export' | 'comparison';

/**
 * Atomically increments the usage counter for `metric` in the current UTC period, honoring
 * the plan's monthly cap (§4.2 increment pattern). Throws LIMIT_EXCEEDED (403) if the cap is
 * already reached. Returns the remaining allowance (-1 = unlimited).
 */
export async function consume(db: Db, userId: string, metric: ConsumeMetric): Promise<number> {
  const billing = await loadBillingRow(db, userId);
  const plan = effectivePlan(billing);
  const limit =
    metric === 'export' ? PLAN_LIMITS[plan].exportsPerMonth : PLAN_LIMITS[plan].comparisonsPerMonth;
  const periodStart = currentPeriodStartUTC();

  if (limit === -1) {
    await db
      .insert(usageCounters)
      .values({ userId, metric, periodStart, count: 1 })
      .onConflictDoUpdate({
        target: [usageCounters.userId, usageCounters.metric, usageCounters.periodStart],
        set: { count: sql`${usageCounters.count} + 1` },
      });
    return -1;
  }

  const rows = await db
    .insert(usageCounters)
    .values({ userId, metric, periodStart, count: 1 })
    .onConflictDoUpdate({
      target: [usageCounters.userId, usageCounters.metric, usageCounters.periodStart],
      set: { count: sql`${usageCounters.count} + 1` },
      setWhere: sql`${usageCounters.count} < ${limit}`,
    })
    .returning({ count: usageCounters.count });

  if (rows.length === 0) {
    throw new ApiError('LIMIT_EXCEEDED', `Monthly ${metric} limit reached.`, {
      limit,
      used: limit,
      resetsAt: nextPeriodStartUTC(),
    });
  }

  return limit - rows[0].count;
}

function nextPeriodStartUTC(now: Date = new Date()): string {
  const y = now.getUTCFullYear();
  const m = now.getUTCMonth();
  const next = new Date(Date.UTC(y, m + 1, 1));
  return next.toISOString();
}
