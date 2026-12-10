// Ticket 14, Round 2b: prisma/create-subscription-plans.ts's "what would be
// created" logic (prisma/subscription-plan-steps.ts), against a fake
// Paystack. Nothing here reaches Paystack.

import { describe, it, expect } from 'vitest';
import {
  planSteps,
  syncPlans,
  wantedPlans,
  type ExistingPlan,
  type PlanClient,
} from '../../prisma/subscription-plan-steps.js';

// A fake Paystack plan store: listPlans and createPlan, recording each create.
const fakePlans = (initial: ExistingPlan[]) => {
  const plans = [...initial];
  const creates: { name: string; amountCents: number; interval: string; currency: string }[] = [];
  let next = 1;
  const client: PlanClient = {
    listPlans: async () => plans.map((p) => ({ ...p })),
    createPlan: async (params) => {
      creates.push(params);
      const made = { planCode: `PLN_new_${next++}`, name: params.name, amountCents: params.amountCents, interval: params.interval, currency: params.currency };
      plans.push(made);
      return made;
    },
  };
  return { client, creates, plans };
};

const plan = (planCode: string, name: string, amountCents: number, interval: string, currency = 'ZAR'): ExistingPlan =>
  ({ planCode, name, amountCents, interval, currency });

// The Paystack account as it is before Round 2b: Celebrate at R299 / R2,990,
// Elevate at R999 / R9,990, no Spark.
const BEFORE: ExistingPlan[] = [
  plan('PLN_cel_m_old', 'e-velope Celebrate (Monthly)', 29_900, 'monthly'),
  plan('PLN_cel_a_old', 'e-velope Celebrate (Annual)', 299_000, 'annually'),
  plan('PLN_ele_m', 'e-velope Elevate (Monthly)', 99_900, 'monthly'),
  plan('PLN_ele_a', 'e-velope Elevate (Annual)', 999_000, 'annually'),
];

const run = (client: PlanClient, dryRun: boolean, env: Record<string, string | undefined> = {}) => {
  const lines: string[] = [];
  return syncPlans(client, { dryRun, env, log: (l) => lines.push(l) }).then((r) => ({ ...r, lines }));
};

describe('the plans the script wants', () => {
  it('every paid plan at its price: names, amounts, intervals and env vars', () => {
    expect(wantedPlans().map(({ name, amountCents, interval, envVar }) => ({ name, amountCents, interval, envVar }))).toEqual([
      { name: 'e-velope Spark (Monthly)', amountCents: 19_900, interval: 'monthly', envVar: 'PAYSTACK_PLAN_SPARK_MONTHLY' },
      { name: 'e-velope Spark (Annual)', amountCents: 199_000, interval: 'annually', envVar: 'PAYSTACK_PLAN_SPARK_ANNUAL' },
      { name: 'e-velope Celebrate (Monthly)', amountCents: 49_900, interval: 'monthly', envVar: 'PAYSTACK_PLAN_CELEBRATE_MONTHLY' },
      { name: 'e-velope Celebrate (Annual)', amountCents: 499_000, interval: 'annually', envVar: 'PAYSTACK_PLAN_CELEBRATE_ANNUAL' },
      { name: 'e-velope Elevate (Monthly)', amountCents: 99_900, interval: 'monthly', envVar: 'PAYSTACK_PLAN_ELEVATE_MONTHLY' },
      { name: 'e-velope Elevate (Annual)', amountCents: 999_000, interval: 'annually', envVar: 'PAYSTACK_PLAN_ELEVATE_ANNUAL' },
    ]);
  });
});

describe('what would be created', () => {
  it('Spark is missing, Celebrate differs in amount, Elevate is reused', () => {
    const steps = planSteps(wantedPlans(), BEFORE);
    expect(steps.map((s) => (s.action === 'reuse' ? [s.plan.name, 'reuse', s.planCode] : [s.plan.name, 'create', s.reason]))).toEqual([
      ['e-velope Spark (Monthly)', 'create', 'missing'],
      ['e-velope Spark (Annual)', 'create', 'missing'],
      ['e-velope Celebrate (Monthly)', 'create', 'amount-differs'],
      ['e-velope Celebrate (Annual)', 'create', 'amount-differs'],
      ['e-velope Elevate (Monthly)', 'reuse', 'PLN_ele_m'],
      ['e-velope Elevate (Annual)', 'reuse', 'PLN_ele_a'],
    ]);
    expect(steps[2]).toMatchObject({ otherAmounts: [{ planCode: 'PLN_cel_m_old', amountCents: 29_900 }] });
  });

  it('a plan of the same name and amount but another interval or currency is not a match', () => {
    const steps = planSteps(wantedPlans(), [
      plan('PLN_x', 'e-velope Elevate (Monthly)', 99_900, 'annually'),
      plan('PLN_y', 'e-velope Elevate (Monthly)', 99_900, 'monthly', 'NGN'),
    ]);
    expect(steps[4]).toMatchObject({ action: 'create', reason: 'missing' });
  });

  it('with an old and a new Celebrate plan, the new one is reused and the old one left', () => {
    const steps = planSteps(wantedPlans(), [...BEFORE, plan('PLN_cel_m_new', 'e-velope Celebrate (Monthly)', 49_900, 'monthly')]);
    expect(steps[2]).toEqual({ plan: expect.anything(), action: 'reuse', planCode: 'PLN_cel_m_new' });
  });
});

describe('running it against a fake Paystack', () => {
  it('creates exactly the missing and changed plans, at their prices, and prints every env var', async () => {
    const paystack = fakePlans(BEFORE);
    const env = { PAYSTACK_PLAN_CELEBRATE_MONTHLY: 'PLN_cel_m_old', PAYSTACK_PLAN_ELEVATE_MONTHLY: 'PLN_ele_m' };
    const result = await run(paystack.client, false, env);

    expect(paystack.creates).toEqual([
      { name: 'e-velope Spark (Monthly)', amountCents: 19_900, interval: 'monthly', currency: 'ZAR' },
      { name: 'e-velope Spark (Annual)', amountCents: 199_000, interval: 'annually', currency: 'ZAR' },
      { name: 'e-velope Celebrate (Monthly)', amountCents: 49_900, interval: 'monthly', currency: 'ZAR' },
      { name: 'e-velope Celebrate (Annual)', amountCents: 499_000, interval: 'annually', currency: 'ZAR' },
    ]);
    // Nothing at Paystack changed or removed: the old Celebrate plans stay.
    expect(paystack.plans.filter((p) => p.planCode.endsWith('_old')).length).toBe(2);

    expect(result.envLines).toEqual([
      { envVar: 'PAYSTACK_PLAN_SPARK_MONTHLY', planCode: 'PLN_new_1', current: 'unset' },
      { envVar: 'PAYSTACK_PLAN_SPARK_ANNUAL', planCode: 'PLN_new_2', current: 'unset' },
      { envVar: 'PAYSTACK_PLAN_CELEBRATE_MONTHLY', planCode: 'PLN_new_3', current: 'different' },
      { envVar: 'PAYSTACK_PLAN_CELEBRATE_ANNUAL', planCode: 'PLN_new_4', current: 'unset' },
      { envVar: 'PAYSTACK_PLAN_ELEVATE_MONTHLY', planCode: 'PLN_ele_m', current: 'same' },
      { envVar: 'PAYSTACK_PLAN_ELEVATE_ANNUAL', planCode: 'PLN_ele_a', current: 'unset' },
    ]);
    expect(result.lines).toContain('PAYSTACK_PLAN_CELEBRATE_MONTHLY=PLN_new_3  (CHANGED: replaces the code set now)');
    expect(result.lines).toContain('PAYSTACK_PLAN_SPARK_MONTHLY=PLN_new_1  (not set yet)');
    expect(result.lines).toContain('PAYSTACK_PLAN_ELEVATE_MONTHLY=PLN_ele_m  (already set)');
  });

  it('a second run creates nothing', async () => {
    const paystack = fakePlans(BEFORE);
    await run(paystack.client, false);
    const again = await run(paystack.client, false);
    expect(paystack.creates.length).toBe(4);
    expect(again.created).toEqual([]);
    expect(again.steps.every((s) => s.action === 'reuse')).toBe(true);
  });

  it('a dry run creates nothing and says what it would create', async () => {
    const paystack = fakePlans(BEFORE);
    const result = await run(paystack.client, true);
    expect(paystack.creates).toEqual([]);
    expect(result.lines).toContain('would create: "e-velope Spark (Monthly)" at R199.00 monthly (no plan of that name)');
    expect(result.lines).toContain(
      'would create: "e-velope Celebrate (Monthly)" at R499.00 monthly (only at R299.00 (PLN_cel_m_old), left as they are)'
    );
    expect(result.lines).toContain('PAYSTACK_PLAN_CELEBRATE_MONTHLY=<the code the real run prints>');
    expect(result.envLines.map((l) => l.envVar)).toEqual(['PAYSTACK_PLAN_ELEVATE_MONTHLY', 'PAYSTACK_PLAN_ELEVATE_ANNUAL']);
  });
});
