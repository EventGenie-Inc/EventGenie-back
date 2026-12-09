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


// ZAR, integer cents — the prices stated in the task prompt, fixed
// (unlike ticket commission, these are not derived from anything and
// need no gross-up: EventGenie IS the seller here).
//
// Ticket 14, Round 2: FREE is the free plan (it was SPARK, renamed). SPARK
// is the paid Spark plan; its prices are null until Levy gives the numbers
// (decision 14: prices stay in code, matching Paystack). A null price means
// that tier and period isn't sold.
export const SUBSCRIPTION_PRICES_CENTS = {
  FREE: { MONTHLY: 0, ANNUAL: 0 },
  SPARK: { MONTHLY: null as number | null, ANNUAL: null as number | null },
  CELEBRATE: { MONTHLY: 29_900, ANNUAL: 299_000 },
  ELEVATE: { MONTHLY: 99_900, ANNUAL: 999_000 },
} satisfies Record<SubscriptionTier, Record<SubscriptionPeriod, number | null>>;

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
// getPlanCode says so). Spark only once both its price and its Paystack
// plan code are set: until then it isn't offered at all, rather than
// failing at checkout.
export const isPlanOffered = (tier: PaidSubscriptionTier, period: SubscriptionPeriod): boolean => {
  if (tier !== 'SPARK') return true;
  const price = SUBSCRIPTION_PRICES_CENTS[tier][period];
  return price !== null && price > 0 && Boolean(process.env[PLAN_ENV_VAR[tier][period]]);
};

// Is any period of the tier offered (for lists that show a plan once).
export const isTierOffered = (tier: PaidSubscriptionTier): boolean =>
  isPlanOffered(tier, 'MONTHLY') || isPlanOffered(tier, 'ANNUAL');

// The price of an offered plan. Throws for one that isn't priced: callers
// check isPlanOffered (or resolve the plan from a code that is) first.
export const paidPriceCents = (tier: PaidSubscriptionTier, period: SubscriptionPeriod): number => {
  const price = SUBSCRIPTION_PRICES_CENTS[tier][period];
  if (price === null) throw new Error(`${tier} (${period}) has no price set in SUBSCRIPTION_PRICES_CENTS.`);
  return price;
};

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
// code counts only while Spark is offered (priced): a code with no price
// can't be checked against one.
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
