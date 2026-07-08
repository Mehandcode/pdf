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
  const compressionsThisPeriod = usageRows.find((r) => r.metric === 'compress')?.count ?? 0;
  const ocrPagesThisPeriod = usageRows.find((r) => r.metric === 'ocr')?.count ?? 0;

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
      compressionsPerMonth: limits.compressionsPerMonth,
      ocrPagesPerMonth: limits.ocrPagesPerMonth,
      maxAnnotationsPerProject: limits.maxAnnotationsPerProject,
      maxSavePayloadBytes: limits.maxSavePayloadBytes,
      allowedTools: limits.allowedTools,
      autosave: limits.autosave,
      premiumFeatures: limits.premiumFeatures,
    },
    usage: {
      projects: projectCount,
      exportsThisPeriod,
      comparisonsThisPeriod,
      compressionsThisPeriod,
      ocrPagesThisPeriod,
    },
  };

  return EntitlementsDTOSchema.parse(dto);
}

export type ConsumeMetric = 'export' | 'comparison' | 'compress' | 'ocr';

const METRIC_LIMIT_FIELD: Record<
  ConsumeMetric,
  'exportsPerMonth' | 'comparisonsPerMonth' | 'compressionsPerMonth' | 'ocrPagesPerMonth'
> = {
  export: 'exportsPerMonth',
  comparison: 'comparisonsPerMonth',
  compress: 'compressionsPerMonth',
  ocr: 'ocrPagesPerMonth',
};

/**
 * Atomically increments the usage counter for `metric` in the current UTC period BY `count`,
 * honoring the plan's monthly cap (§4.2 increment pattern). Throws LIMIT_EXCEEDED (403) if the
 * increment would push the counter past the cap — including on the very first call for a
 * user/metric/period (an idempotent zero-row seed makes every increment go through the same
 * conditional UPDATE, so a single oversized `count` can't slip in before any row exists).
 * Returns the remaining allowance (-1 = unlimited).
 */
export async function consume(
  db: Db,
  userId: string,
  metric: ConsumeMetric,
  count = 1,
): Promise<number> {
  const billing = await loadBillingRow(db, userId);
  const plan = effectivePlan(billing);
  const limit = PLAN_LIMITS[plan][METRIC_LIMIT_FIELD[metric]];
  const periodStart = currentPeriodStartUTC();

  if (limit === -1) {
    await db
      .insert(usageCounters)
      .values({ userId, metric, periodStart, count })
      .onConflictDoUpdate({
        target: [usageCounters.userId, usageCounters.metric, usageCounters.periodStart],
        set: { count: sql`${usageCounters.count} + ${count}` },
      });
    return -1;
  }

  return db.transaction(async (tx) => {
    // Idempotent zero-row seed: guarantees a row exists before the conditional UPDATE below, so
    // the cap check always runs (a first-ever insert with no seed would bypass it entirely).
    await tx
      .insert(usageCounters)
      .values({ userId, metric, periodStart, count: 0 })
      .onConflictDoNothing({
        target: [usageCounters.userId, usageCounters.metric, usageCounters.periodStart],
      });

    const rows = await tx
      .update(usageCounters)
      .set({ count: sql`${usageCounters.count} + ${count}` })
      .where(
        and(
          eq(usageCounters.userId, userId),
          eq(usageCounters.metric, metric),
          eq(usageCounters.periodStart, periodStart),
          sql`${usageCounters.count} + ${count} <= ${limit}`,
        ),
      )
      .returning({ count: usageCounters.count });

    if (rows.length === 0) {
      throw new ApiError('LIMIT_EXCEEDED', `Monthly ${metric} limit reached.`, {
        limit,
        used: limit,
        resetsAt: nextPeriodStartUTC(),
      });
    }

    return limit - rows[0].count;
  });
}

function nextPeriodStartUTC(now: Date = new Date()): string {
  const y = now.getUTCFullYear();
  const m = now.getUTCMonth();
  const next = new Date(Date.UTC(y, m + 1, 1));
  return next.toISOString();
}
