import { describe, expect, it } from 'vitest';
import { effectivePlan } from './service';

const future = new Date(Date.now() + 86_400_000);
const past = new Date(Date.now() - 86_400_000);

describe('effectivePlan (foundation §7.3)', () => {
  it.each([
    ['free', 'none', null, 'free'],
    ['premium', 'active', null, 'premium'],
    ['premium', 'trialing', null, 'premium'],
    ['premium', 'past_due', null, 'premium'],
    ['premium', 'active', future, 'premium'],
    ['premium', 'active', past, 'free'],
    ['premium', 'canceled', null, 'free'],
    ['premium', 'incomplete', null, 'free'],
    ['premium', 'unpaid', null, 'free'],
    ['free', 'active', null, 'free'],
  ] as const)('plan=%s status=%s periodEnd=%s -> %s', (plan, status, currentPeriodEnd, expected) => {
    expect(effectivePlan({ plan, status, currentPeriodEnd })).toBe(expected);
  });
});
