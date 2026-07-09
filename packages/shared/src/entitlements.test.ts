import { describe, expect, it } from 'vitest';
import { PLAN_LIMITS, TOOL_PLAN_MAP, FEATURE_PLAN_MAP, EntitlementsDTOSchema, PremiumFeatureSchema } from './entitlements';
import { ToolIdSchema } from './annotations';
import { CONSUME_MAX_COUNT, ConsumeRequestSchema } from './api';

describe('PLAN_LIMITS', () => {
  it('has exactly free and premium plans', () => {
    expect(Object.keys(PLAN_LIMITS).sort()).toEqual(['free', 'premium']);
  });

  it('matches the canonical free-tier limits (§7.1)', () => {
    expect(PLAN_LIMITS.free).toEqual({
      maxPdfBytes: 10_485_760,
      maxPages: 50,
      maxProjects: 3,
      exportsPerMonth: 5,
      comparisonsPerMonth: 3,
      compressionsPerMonth: 3,
      ocrPagesPerMonth: 10,
      maxAnnotationsPerProject: 500,
      maxSavePayloadBytes: 2 * 1024 * 1024,
      allowedTools: ['pen', 'highlighter', 'rect', 'comment', 'line'],
      autosave: false,
      premiumFeatures: [],
    });
  });

  it('matches the canonical premium-tier limits (§7.1)', () => {
    expect(PLAN_LIMITS.premium.maxPdfBytes).toBe(104_857_600);
    expect(PLAN_LIMITS.premium.maxPages).toBe(2000);
    expect(PLAN_LIMITS.premium.maxProjects).toBe(500);
    expect(PLAN_LIMITS.premium.exportsPerMonth).toBe(-1);
    expect(PLAN_LIMITS.premium.comparisonsPerMonth).toBe(-1);
    expect(PLAN_LIMITS.premium.compressionsPerMonth).toBe(-1);
    expect(PLAN_LIMITS.premium.ocrPagesPerMonth).toBe(-1);
    expect(PLAN_LIMITS.premium.maxAnnotationsPerProject).toBe(10_000);
    expect(PLAN_LIMITS.premium.maxSavePayloadBytes).toBe(5 * 1024 * 1024);
    expect(PLAN_LIMITS.premium.autosave).toBe(true);
    expect(PLAN_LIMITS.premium.premiumFeatures.slice().sort()).toEqual(['blur', 'redaction']);
  });

  it('premium allows all ten canonical tool ids; free allows exactly five', () => {
    expect(PLAN_LIMITS.free.allowedTools).toHaveLength(5);
    expect(PLAN_LIMITS.premium.allowedTools.sort()).toEqual([...ToolIdSchema.options].sort());
  });

  it('free allowedTools is a subset of premium allowedTools', () => {
    for (const tool of PLAN_LIMITS.free.allowedTools) {
      expect(PLAN_LIMITS.premium.allowedTools).toContain(tool);
    }
  });
});

describe('TOOL_PLAN_MAP', () => {
  it('maps every ToolId to at least premium', () => {
    for (const tool of ToolIdSchema.options) {
      expect(TOOL_PLAN_MAP[tool]).toContain('premium');
    }
  });

  it('maps a free-tier tool (pen) to both plans', () => {
    expect(TOOL_PLAN_MAP.pen.sort()).toEqual(['free', 'premium']);
  });

  it('maps a premium-only tool (signature) to only premium', () => {
    expect(TOOL_PLAN_MAP.signature).toEqual(['premium']);
  });
});

describe('FEATURE_PLAN_MAP', () => {
  it('has an entry for every PremiumFeature', () => {
    expect(Object.keys(FEATURE_PLAN_MAP).sort()).toEqual([...PremiumFeatureSchema.options].sort());
  });

  it('maps blur and redaction to premium only (free has no premiumFeatures)', () => {
    expect(FEATURE_PLAN_MAP.blur).toEqual(['premium']);
    expect(FEATURE_PLAN_MAP.redaction).toEqual(['premium']);
  });
});

describe('EntitlementsDTOSchema', () => {
  it('accepts a representative free-plan entitlements payload', () => {
    const result = EntitlementsDTOSchema.safeParse({
      plan: 'free',
      status: 'none',
      currentPeriodEnd: null,
      cancelAtPeriodEnd: false,
      limits: PLAN_LIMITS.free,
      usage: {
        projects: 1,
        exportsThisPeriod: 0,
        comparisonsThisPeriod: 0,
        compressionsThisPeriod: 0,
        ocrPagesThisPeriod: 0,
      },
    });
    expect(result.success).toBe(true);
  });

  it('rejects an unknown plan value', () => {
    const result = EntitlementsDTOSchema.safeParse({
      plan: 'enterprise',
      status: 'none',
      currentPeriodEnd: null,
      cancelAtPeriodEnd: false,
      limits: PLAN_LIMITS.free,
      usage: {
        projects: 0,
        exportsThisPeriod: 0,
        comparisonsThisPeriod: 0,
        compressionsThisPeriod: 0,
        ocrPagesThisPeriod: 0,
      },
    });
    expect(result.success).toBe(false);
  });

  it('rejects a premiumFeatures entry outside the enum', () => {
    const result = EntitlementsDTOSchema.safeParse({
      plan: 'premium',
      status: 'active',
      currentPeriodEnd: null,
      cancelAtPeriodEnd: false,
      limits: { ...PLAN_LIMITS.premium, premiumFeatures: ['blur', 'not-a-feature'] },
      usage: {
        projects: 0,
        exportsThisPeriod: 0,
        comparisonsThisPeriod: 0,
        compressionsThisPeriod: 0,
        ocrPagesThisPeriod: 0,
      },
    });
    expect(result.success).toBe(false);
  });
});

describe('ConsumeRequestSchema (shared/api.ts)', () => {
  it('accepts compress/ocr metrics with an explicit count', () => {
    expect(ConsumeRequestSchema.safeParse({ metric: 'compress', count: 3 }).success).toBe(true);
    expect(ConsumeRequestSchema.safeParse({ metric: 'ocr', count: 12 }).success).toBe(true);
  });

  it('defaults count to 1 when omitted', () => {
    const result = ConsumeRequestSchema.safeParse({ metric: 'export' });
    expect(result.success).toBe(true);
    if (result.success) expect(result.data.count).toBe(1);
  });

  it('rejects count of 0, non-integers, and values over 500', () => {
    expect(ConsumeRequestSchema.safeParse({ metric: 'ocr', count: 0 }).success).toBe(false);
    expect(ConsumeRequestSchema.safeParse({ metric: 'ocr', count: 1.5 }).success).toBe(false);
    expect(ConsumeRequestSchema.safeParse({ metric: 'ocr', count: 501 }).success).toBe(false);
  });

  it('caps count at exactly CONSUME_MAX_COUNT (single source of truth for chunked-consume callers)', () => {
    expect(ConsumeRequestSchema.safeParse({ metric: 'ocr', count: CONSUME_MAX_COUNT }).success).toBe(true);
    expect(ConsumeRequestSchema.safeParse({ metric: 'ocr', count: CONSUME_MAX_COUNT + 1 }).success).toBe(false);
  });

  it('still rejects an unknown metric', () => {
    expect(ConsumeRequestSchema.safeParse({ metric: 'unknown' }).success).toBe(false);
  });
});
