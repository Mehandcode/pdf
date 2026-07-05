import { describe, expect, it } from 'vitest';
import { PLAN_LIMITS, TOOL_PLAN_MAP, EntitlementsDTOSchema } from './entitlements';
import { ToolIdSchema } from './annotations';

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
      maxAnnotationsPerProject: 500,
      maxSavePayloadBytes: 2 * 1024 * 1024,
      allowedTools: ['pen', 'highlighter', 'rect', 'comment', 'line'],
      autosave: false,
    });
  });

  it('matches the canonical premium-tier limits (§7.1)', () => {
    expect(PLAN_LIMITS.premium.maxPdfBytes).toBe(104_857_600);
    expect(PLAN_LIMITS.premium.maxPages).toBe(2000);
    expect(PLAN_LIMITS.premium.maxProjects).toBe(500);
    expect(PLAN_LIMITS.premium.exportsPerMonth).toBe(-1);
    expect(PLAN_LIMITS.premium.comparisonsPerMonth).toBe(-1);
    expect(PLAN_LIMITS.premium.maxAnnotationsPerProject).toBe(10_000);
    expect(PLAN_LIMITS.premium.maxSavePayloadBytes).toBe(5 * 1024 * 1024);
    expect(PLAN_LIMITS.premium.autosave).toBe(true);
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

describe('EntitlementsDTOSchema', () => {
  it('accepts a representative free-plan entitlements payload', () => {
    const result = EntitlementsDTOSchema.safeParse({
      plan: 'free',
      status: 'none',
      currentPeriodEnd: null,
      cancelAtPeriodEnd: false,
      limits: PLAN_LIMITS.free,
      usage: { projects: 1, exportsThisPeriod: 0, comparisonsThisPeriod: 0 },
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
      usage: { projects: 0, exportsThisPeriod: 0, comparisonsThisPeriod: 0 },
    });
    expect(result.success).toBe(false);
  });
});
