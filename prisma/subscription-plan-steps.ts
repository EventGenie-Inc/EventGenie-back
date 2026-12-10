// ═══════════════════════════════════════════════════════════
//  What prisma/create-subscription-plans.ts does, as functions it calls
//  with the real Paystack client and the tests call with a fake one
//  (Ticket 14, Round 2b). No Paystack import here: the script passes
//  listPlans and createPlan in.
//
//  A Paystack plan's amount is fixed. So a plan is reused only if one
//  already exists with the same name, interval, currency AND amount; one
//  missing, or present only at another amount (a price changed), is
//  created. Nothing is ever changed or deleted at Paystack: a subscriber on
//  an old plan keeps being billed by it.
// ═══════════════════════════════════════════════════════════

import { type SubscriptionPeriod } from '@prisma/client';
import {
  SUBSCRIPTION_PRICES_CENTS,
  PAID_TIERS,
  planEnvVar,
  type PaidSubscriptionTier,
} from '../src/modules/subscription/subscription-plans.config.js';

export type PlanInterval = 'monthly' | 'annually';

export interface WantedPlan {
  tier: PaidSubscriptionTier;
  period: SubscriptionPeriod;
  envVar: string;
  // The name customers see on Paystack's checkout and receipts.
  name: string;
  amountCents: number;
  interval: PlanInterval;
}

// What listPlans gives (PaystackPlan in paystack.client.ts).
export interface ExistingPlan {
  planCode: string;
  name: string;
  amountCents: number;
  interval: string;
  currency: string;
}

export type PlanStep =
  | { plan: WantedPlan; action: 'reuse'; planCode: string }
  | {
      plan: WantedPlan;
      action: 'create';
      // 'missing': no plan of that name; 'amount-differs': only at other
      // amounts (listed, they stay as they are).
      reason: 'missing' | 'amount-differs';
      otherAmounts: { planCode: string; amountCents: number }[];
    };

const TIER_NAME: Record<PaidSubscriptionTier, string> = { SPARK: 'Spark', CELEBRATE: 'Celebrate', ELEVATE: 'Elevate' };
const PERIOD_NAME: Record<SubscriptionPeriod, string> = { MONTHLY: 'Monthly', ANNUAL: 'Annual' };

// Every paid plan at today's price in SUBSCRIPTION_PRICES_CENTS. A plan
// priced 0 (none today) has no Paystack plan.
export const wantedPlans = (): WantedPlan[] =>
  PAID_TIERS.flatMap((tier) =>
    (['MONTHLY', 'ANNUAL'] as const).flatMap((period): WantedPlan[] => {
      const amountCents = SUBSCRIPTION_PRICES_CENTS[tier][period];
      if (amountCents <= 0) return [];
      return [{
        tier,
        period,
        envVar: planEnvVar(tier, period),
        name: `e-velope ${TIER_NAME[tier]} (${PERIOD_NAME[period]})`,
        amountCents,
        interval: period === 'MONTHLY' ? 'monthly' : 'annually',
      }];
    })
  );

// For each wanted plan: reuse an exact match, else create it.
export const planSteps = (wanted: WantedPlan[], existing: ExistingPlan[]): PlanStep[] =>
  wanted.map((plan): PlanStep => {
    const sameName = existing.filter(
      (p) => p.name === plan.name && p.interval === plan.interval && p.currency.toUpperCase() === 'ZAR'
    );
    const exact = sameName.find((p) => p.amountCents === plan.amountCents);
    if (exact) return { plan, action: 'reuse', planCode: exact.planCode };
    return {
      plan,
      action: 'create',
      reason: sameName.length > 0 ? 'amount-differs' : 'missing',
      otherAmounts: sameName.map((p) => ({ planCode: p.planCode, amountCents: p.amountCents })),
    };
  });

export interface PlanClient {
  listPlans: () => Promise<ExistingPlan[]>;
  createPlan: (params: { name: string; amountCents: number; interval: string; currency: string }) => Promise<ExistingPlan>;
}

export interface EnvLine {
  envVar: string;
  planCode: string;
  // What the environment has now: the same code, another one, or none.
  current: 'same' | 'different' | 'unset';
}

const rand = (cents: number): string => `R${(cents / 100).toFixed(2)}`;

// Lists Paystack's plans, creates the ones planSteps says to (none with
// dryRun), and returns (and prints) the env vars to set. `env` is the
// environment the codes are compared with (process.env in the script).
export const syncPlans = async (
  client: PlanClient,
  options: { dryRun: boolean; env: Record<string, string | undefined>; log: (line: string) => void }
): Promise<{ steps: PlanStep[]; created: string[]; envLines: EnvLine[] }> => {
  const { dryRun, env, log } = options;
  const steps = planSteps(wantedPlans(), await client.listPlans());
  const created: string[] = [];
  const envLines: EnvLine[] = [];
  const pending: string[] = [];

  for (const step of steps) {
    const { plan } = step;
    let planCode: string | null;
    if (step.action === 'reuse') {
      planCode = step.planCode;
      log(`exists: "${plan.name}" at ${rand(plan.amountCents)} -> ${planCode}`);
    } else {
      const why = step.reason === 'missing'
        ? 'no plan of that name'
        : `only at ${step.otherAmounts.map((o) => `${rand(o.amountCents)} (${o.planCode})`).join(', ')}, left as they are`;
      if (dryRun) {
        planCode = null;
        pending.push(plan.envVar);
        log(`would create: "${plan.name}" at ${rand(plan.amountCents)} ${plan.interval} (${why})`);
      } else {
        const made = await client.createPlan({ name: plan.name, amountCents: plan.amountCents, interval: plan.interval, currency: 'ZAR' });
        planCode = made.planCode;
        created.push(planCode);
        log(`created: "${plan.name}" at ${rand(plan.amountCents)} ${plan.interval} -> ${planCode} (${why})`);
      }
    }
    if (planCode) {
      const now = env[plan.envVar];
      envLines.push({ envVar: plan.envVar, planCode, current: !now ? 'unset' : now === planCode ? 'same' : 'different' });
    }
  }

  if (dryRun) {
    log('\nDry run: nothing created. Run without --dry-run to create the plans above.');
  }
  log('\nSet these in .env and on Render for this Paystack environment (test or live):\n');
  for (const line of envLines) {
    const note = line.current === 'same' ? '  (already set)' : line.current === 'different' ? '  (CHANGED: replaces the code set now)' : '  (not set yet)';
    log(`${line.envVar}=${line.planCode}${note}`);
  }
  for (const envVar of pending) log(`${envVar}=<the code the real run prints>`);
  return { steps, created, envLines };
};
