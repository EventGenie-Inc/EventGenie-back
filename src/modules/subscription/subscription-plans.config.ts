import { type SubscriptionTier, type SubscriptionPeriod } from '@prisma/client';

// ─────────────────────────────────────────
//  PLAN CODES — REFERENCED, NOT CREATED AT RUNTIME
//
//  DECISION: the Paystack Plans (Spark/Celebrate/Elevate x Monthly/
//  Annual) are created ONCE per Paystack environment (test, and later
//  live) via prisma/create-subscription-plans.ts, run manually, and
//  their resulting plan codes are set here via environment variables —
//  never created on first use by the running application.
//
//  Argued: Paystack's Create Plan endpoint has no idempotency key and
//  no "find or create by name" semantics — calling it twice with the
//  same name produces two DIFFERENT plans with different codes. If
//  plan creation happened lazily on first use, a redeploy racing with
//  itself (two instances starting cold at once, or a retried request)
//  could silently mint a second "Celebrate Monthly" plan, and from then
//  on which tenant is on which of the two would depend on request
//  timing — exactly the "plan codes drifting between environments"
//  failure mode the task warns about, except drifting WITHIN one
//  environment. Referencing fixed, explicitly-set codes makes exactly
//  which Paystack object backs each tier+period a one-line, auditable
//  fact per environment (dev test-mode plans and prod live-mode plans
//  are entirely separate Paystack objects regardless, so there is no
//  world where they could be shared even if runtime creation were
//  safe). This is the same pattern already established for
//  PAYSTACK_SECRET_KEY — payment
//  configuration lives in environment variables, not in code that
//  regenerates it.
// ─────────────────────────────────────────


// ZAR, integer cents, fixed (unlike ticket commission, these are not
// derived from anything and need no gross-up: EventGenie IS the seller
// here).
//
// Ticket 14, Round 2: FREE is the free plan (it was SPARK, renamed); SPARK
// is the paid Spark plan. Round 2b (Levy, 10 Dec): Spark R199 / R1,990,
// Celebrate R499 / R4,990 (was R299 / R2,990), Elevate R999 / R9,990.
// Decision 14: prices stay in code, matching the Paystack plans, whose
// amounts are fixed: a changed price needs new plans
// (prisma/create-subscription-plans.ts) and the new codes set.
export const SUBSCRIPTION_PRICES_CENTS: Record<SubscriptionTier, Record<SubscriptionPeriod, number>> = {
  FREE: { MONTHLY: 0, ANNUAL: 0 },
  SPARK: { MONTHLY: 19_900, ANNUAL: 199_000 },
  CELEBRATE: { MONTHLY: 49_900, ANNUAL: 499_000 },
  ELEVATE: { MONTHLY: 99_900, ANNUAL: 999_000 },
};

// Ticket 14, Round 8 (Part D): once-off plans, a one-time payment for a
// tier's full limits for ONCE_OFF_DAYS days (once-off.service.ts). In code
// like the subscription prices above (decision 14). Not Paystack plans: a
// plain one-time checkout, so no plan code is needed to sell one.
export const ONCE_OFF_PRICES_CENTS: Record<'SPARK' | 'CELEBRATE' | 'ELEVATE', number> = {
  SPARK: 29_900,
  CELEBRATE: 59_900,
  ELEVATE: 109_900,
};
export const ONCE_OFF_DAYS = 30;

export const PAID_TIERS = ['SPARK', 'CELEBRATE', 'ELEVATE'] as const;
export type PaidSubscriptionTier = (typeof PAID_TIERS)[number];

const PLAN_ENV_VAR: Record<PaidSubscriptionTier, Record<SubscriptionPeriod, string>> = {
  SPARK: { MONTHLY: 'PAYSTACK_PLAN_SPARK_MONTHLY', ANNUAL: 'PAYSTACK_PLAN_SPARK_ANNUAL' },
  CELEBRATE: { MONTHLY: 'PAYSTACK_PLAN_CELEBRATE_MONTHLY', ANNUAL: 'PAYSTACK_PLAN_CELEBRATE_ANNUAL' },
  ELEVATE: { MONTHLY: 'PAYSTACK_PLAN_ELEVATE_MONTHLY', ANNUAL: 'PAYSTACK_PLAN_ELEVATE_ANNUAL' },
};

export const planEnvVar = (tier: PaidSubscriptionTier, period: SubscriptionPeriod): string => PLAN_ENV_VAR[tier][period];

// A paid tier: one a Paystack subscription can be on (Spark, Celebrate,
// Elevate). Whether it can be BOUGHT right now is isPlanOffered.
export const isPaidTier = (tier: SubscriptionTier): tier is PaidSubscriptionTier =>
  (PAID_TIERS as readonly SubscriptionTier[]).includes(tier);

// Whether a paid tier and period is sold here. Celebrate and Elevate always
// are (as before: a missing plan code is a misconfiguration, and
// getPlanCode says so). Spark only once its price is above 0 and its
// Paystack plan code is set: until then it isn't offered at all, rather
// than failing at checkout.
export const isPlanOffered = (tier: PaidSubscriptionTier, period: SubscriptionPeriod): boolean => {
  if (tier !== 'SPARK') return true;
  return SUBSCRIPTION_PRICES_CENTS[tier][period] > 0 && Boolean(process.env[PLAN_ENV_VAR[tier][period]]);
};

// Is any period of the tier offered (for lists that show a plan once).
export const isTierOffered = (tier: PaidSubscriptionTier): boolean =>
  isPlanOffered(tier, 'MONTHLY') || isPlanOffered(tier, 'ANNUAL');

// The price of a paid plan.
export const paidPriceCents = (tier: PaidSubscriptionTier, period: SubscriptionPeriod): number =>
  SUBSCRIPTION_PRICES_CENTS[tier][period];

// Throws (a plain Error, matching payments.config.ts's own convention
// for a misconfigured environment) rather than returning undefined —
// silently subscribing a tenant to no plan is worse than refusing.
export const getPlanCode = (tier: PaidSubscriptionTier, period: SubscriptionPeriod): string => {
  const envVar = PLAN_ENV_VAR[tier][period];
  const code = process.env[envVar];
  if (!code) {
    throw new Error(
      `${envVar} is not defined in .env — run prisma/create-subscription-plans.ts to create the Paystack plans for this environment, then set the resulting codes.`
    );
  }
  return code;
};

// The reverse lookup — given a plan code a webhook told us about,
// which tier+period does it represent. Needed because a renewal
// charge.success carries the PLAN, not anything we chose ourselves
// (see payment-webhook.service.ts's subscription dispatch). A Spark plan
// code counts only while Spark is offered. Only the CURRENT code of each
// plan is known: a subscription on an older code (a plan replaced after a
// price change) isn't recognised here (Round 2b: there are none).
export const resolveTierAndPeriodFromPlanCode = (
  planCode: string
): { tier: PaidSubscriptionTier; period: SubscriptionPeriod } | null => {
  for (const tier of PAID_TIERS) {
    for (const period of ['MONTHLY', 'ANNUAL'] as const) {
      if (process.env[PLAN_ENV_VAR[tier][period]] === planCode && isPlanOffered(tier, period)) {
        return { tier, period };
      }
    }
  }
  return null;
};
