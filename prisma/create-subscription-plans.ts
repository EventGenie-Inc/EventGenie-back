import dotenv from 'dotenv';
dotenv.config();

// ═══════════════════════════════════════════════════════════
//  ONE-TIME SETUP — create the Paystack Plans this
//  environment's subscription billing runs on, and print the
//  environment variables to set from the result.
//
//  Run manually, once per Paystack environment (test mode now;
//  live mode again whenever production is switched on — a test-mode
//  plan code and a live-mode plan code are different Paystack objects
//  even for the "same" plan). NOT run automatically on deploy and NOT
//  called by the running application — see
//  subscription-plans.config.ts's own comment for why plan codes are
//  referenced from configuration rather than created on first use.
//
//  Safe to re-run: it checks for an existing plan with the same
//  name before creating one, so accidentally running it twice does not
//  mint duplicate plans. The names below are the ones customers see on
//  Paystack's checkout and receipts: "e-velope Elevate (Annual)" (payments
//  release 1; before it they read "e-velope Elevate — Annual", and before
//  the rebrand "EventGenie …"). In TEST mode, rename existing plans in the
//  Paystack dashboard to exactly these names before re-running, or this
//  check won't recognise them and four new plans are created (and the
//  printed codes change). In LIVE mode there are none yet: run it once with
//  the live key and set the four printed codes on production.
//
//    npx tsx prisma/create-subscription-plans.ts
// ═══════════════════════════════════════════════════════════

import { SUBSCRIPTION_PRICES_CENTS, PAID_TIERS, planEnvVar } from '../src/modules/subscription/subscription-plans.config.js';

interface PlanToCreate {
  envVar: string;
  name: string;
  amountCents: number;
  interval: 'monthly' | 'annually';
}

// Every paid tier and period with a price (Ticket 14 Round 2: Spark joins
// Celebrate and Elevate). A plan with no price yet (Spark until Levy sets
// it) is skipped and said so: no plan is created at an invented amount.
const TIER_NAME = { SPARK: 'Spark', CELEBRATE: 'Celebrate', ELEVATE: 'Elevate' } as const;
const PERIOD_NAME = { MONTHLY: 'Monthly', ANNUAL: 'Annual' } as const;
const PLANS: PlanToCreate[] = [];
const UNPRICED: string[] = [];
for (const tier of PAID_TIERS) {
  for (const period of ['MONTHLY', 'ANNUAL'] as const) {
    const amountCents = SUBSCRIPTION_PRICES_CENTS[tier][period];
    const name = `e-velope ${TIER_NAME[tier]} (${PERIOD_NAME[period]})`;
    if (amountCents === null) { UNPRICED.push(name); continue; }
    PLANS.push({ envVar: planEnvVar(tier, period), name, amountCents, interval: period === 'MONTHLY' ? 'monthly' : 'annually' });
  }
}

const main = async (): Promise<void> => {
  const { listPlans, createPlan } = await import('../src/shared/payments/paystack.client.js');

  for (const name of UNPRICED) console.log(`skipped (no price in SUBSCRIPTION_PRICES_CENTS yet): "${name}"`);

  const existing = await listPlans();
  const results: { envVar: string; planCode: string }[] = [];

  for (const plan of PLANS) {
    const already = existing.find((p) => p.name === plan.name);
    if (already) {
      console.log(`already exists: "${plan.name}" -> ${already.planCode}`);
      results.push({ envVar: plan.envVar, planCode: already.planCode });
      continue;
    }

    const created = await createPlan({
      name: plan.name,
      amountCents: plan.amountCents,
      interval: plan.interval,
      currency: 'ZAR',
    });
    console.log(`created: "${plan.name}" -> ${created.planCode}`);
    results.push({ envVar: plan.envVar, planCode: created.planCode });
  }

  console.log('\nAdd these to .env (and to Render for each environment):\n');
  for (const r of results) {
    console.log(`${r.envVar}=${r.planCode}`);
  }
};

main()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error('✘ Failed to create subscription plans:', err);
    process.exit(1);
  });
