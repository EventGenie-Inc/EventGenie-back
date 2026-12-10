import dotenv from 'dotenv';
dotenv.config();

// ═══════════════════════════════════════════════════════════
//  SETUP — create the Paystack Plans this environment's subscription
//  billing runs on, and print the environment variables to set from the
//  result.
//
//  Run manually, per Paystack environment (test mode, and live mode with
//  the live key: a test-mode plan code and a live-mode plan code are
//  different Paystack objects even for the "same" plan), and again after
//  any price change in SUBSCRIPTION_PRICES_CENTS. NOT run on deploy and
//  NOT called by the running application: see
//  subscription-plans.config.ts's own comment for why plan codes are
//  referenced from configuration rather than created on first use.
//
//  What it does (prisma/subscription-plan-steps.ts): for every paid plan
//  (Spark, Celebrate, Elevate; Monthly and Annual) it looks for a Paystack
//  plan with the same name, interval, currency and amount. One found is
//  reused; one missing, or found only at another amount (a price changed,
//  as Celebrate's did in Ticket 14 Round 2b), is created. Paystack plan
//  amounts are fixed, so nothing is edited or deleted there, and a
//  subscriber on an old plan keeps being billed by it. Safe to re-run: a
//  second run creates nothing.
//
//  It then prints every plan's env var and code, marking the ones that
//  differ from (or are missing in) this .env. Set those in .env and on
//  Render for that environment. The names are the ones customers see on
//  Paystack's checkout and receipts: "e-velope Elevate (Annual)".
//
//    npx tsx prisma/create-subscription-plans.ts --dry-run   (lists only)
//    npx tsx prisma/create-subscription-plans.ts
// ═══════════════════════════════════════════════════════════

import { syncPlans } from './subscription-plan-steps.js';

const main = async (): Promise<void> => {
  const { listPlans, createPlan } = await import('../src/shared/payments/paystack.client.js');
  await syncPlans(
    { listPlans, createPlan },
    { dryRun: process.argv.includes('--dry-run'), env: process.env, log: (line) => console.log(line) }
  );
};

main()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error('✘ Failed to create subscription plans:', err);
    process.exit(1);
  });
