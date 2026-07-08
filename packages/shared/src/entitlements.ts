// ---- entitlements.ts (CANONICAL — foundation §5.2, §7) ----
import { z } from 'zod';
import { ToolIdSchema, type ToolId } from './annotations';

export const PlanIdSchema = z.enum(['free', 'premium']);
export type PlanId = z.infer<typeof PlanIdSchema>;

// WS3 — premium-gated object features (blur/redaction, §4.1). Additive to the tool-gating model.
export const PremiumFeatureSchema = z.enum(['blur', 'redaction']);
export type PremiumFeature = z.infer<typeof PremiumFeatureSchema>;

export interface PlanLimits {
  /** per uploaded document */
  maxPdfBytes: number;
  /** total project pages incl. merged */
  maxPages: number;
  /** saved projects */
  maxProjects: number;
  /** PDF + DOCX combined; -1 = unlimited */
  exportsPerMonth: number;
  /** -1 = unlimited */
  comparisonsPerMonth: number;
  /** -1 = unlimited */
  compressionsPerMonth: number;
  /** -1 = unlimited */
  ocrPagesPerMonth: number;
  maxAnnotationsPerProject: number;
  /** JSON payload */
  maxSavePayloadBytes: number;
  allowedTools: ToolId[];
  autosave: boolean;
  /** Which object-model premium features (blur/redaction) this plan may save. */
  premiumFeatures: PremiumFeature[];
}

// §7.1 Limits table (CANONICAL). -1 = unlimited. Metered windows are UTC calendar months.
export const PLAN_LIMITS: Record<PlanId, PlanLimits> = {
  free: {
    maxPdfBytes: 10_485_760, // 10 MB
    maxPages: 50,
    maxProjects: 3,
    exportsPerMonth: 5,
    comparisonsPerMonth: 3,
    compressionsPerMonth: 3,
    ocrPagesPerMonth: 10,
    maxAnnotationsPerProject: 500,
    maxSavePayloadBytes: 2 * 1024 * 1024, // 2 MB
    allowedTools: ['pen', 'highlighter', 'rect', 'comment', 'line'],
    autosave: false,
    premiumFeatures: [],
  },
  premium: {
    maxPdfBytes: 104_857_600, // 100 MB
    maxPages: 2000,
    maxProjects: 500,
    exportsPerMonth: -1,
    comparisonsPerMonth: -1,
    compressionsPerMonth: -1,
    ocrPagesPerMonth: -1,
    maxAnnotationsPerProject: 10_000,
    maxSavePayloadBytes: 5 * 1024 * 1024, // 5 MB
    allowedTools: [
      'pen',
      'highlighter',
      'rect',
      'comment',
      'line',
      'text-highlight',
      'text-underline',
      'text-strikeout',
      'link',
      'signature',
    ],
    autosave: true,
    premiumFeatures: ['blur', 'redaction'],
  },
};

// Revision retention (§7.1) — not part of PLAN_LIMITS (it's a fixed service-layer
// policy, not plan-varying in count of manual revisions; autosave retention is
// premium-only because autosave itself is premium-only).
export const REVISION_RETENTION = {
  maxManual: 10,
  maxAutosave: 3,
} as const;

/** Which plans grant a given tool. Derived from PLAN_LIMITS.allowedTools. */
export const TOOL_PLAN_MAP: Record<ToolId, PlanId[]> = ToolIdSchema.options.reduce(
  (acc, tool) => {
    acc[tool] = (Object.keys(PLAN_LIMITS) as PlanId[]).filter((plan) =>
      PLAN_LIMITS[plan].allowedTools.includes(tool),
    );
    return acc;
  },
  {} as Record<ToolId, PlanId[]>,
);

/** Which plans grant a given premium object-model feature. Derived from PLAN_LIMITS.premiumFeatures. */
export const FEATURE_PLAN_MAP: Record<PremiumFeature, PlanId[]> = PremiumFeatureSchema.options.reduce(
  (acc, feature) => {
    acc[feature] = (Object.keys(PLAN_LIMITS) as PlanId[]).filter((plan) =>
      PLAN_LIMITS[plan].premiumFeatures.includes(feature),
    );
    return acc;
  },
  {} as Record<PremiumFeature, PlanId[]>,
);

export const EntitlementsDTOSchema = z.object({
  plan: PlanIdSchema,
  status: z.string(), // billing status for display
  currentPeriodEnd: z.string().datetime().nullable(),
  cancelAtPeriodEnd: z.boolean(),
  limits: z.object({
    maxPdfBytes: z.number(),
    maxPages: z.number(),
    maxProjects: z.number(),
    exportsPerMonth: z.number(), // -1 = unlimited
    comparisonsPerMonth: z.number(), // -1 = unlimited
    compressionsPerMonth: z.number(), // -1 = unlimited
    ocrPagesPerMonth: z.number(), // -1 = unlimited
    maxAnnotationsPerProject: z.number(),
    maxSavePayloadBytes: z.number(),
    allowedTools: z.array(ToolIdSchema),
    autosave: z.boolean(),
    premiumFeatures: z.array(PremiumFeatureSchema),
  }),
  usage: z.object({
    projects: z.number(),
    exportsThisPeriod: z.number(),
    comparisonsThisPeriod: z.number(),
    compressionsThisPeriod: z.number(),
    ocrPagesThisPeriod: z.number(),
  }),
});
export type EntitlementsDTO = z.infer<typeof EntitlementsDTOSchema>;
