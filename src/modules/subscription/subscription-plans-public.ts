import { type SubscriptionPeriod, type SubscriptionTier } from '@prisma/client';
import { SUBSCRIPTION_PRICES_CENTS, isPaidTier, isPlanOffered } from './subscription-plans.config.js';
import { resolveStandardPlan, type PlanLimitKey } from '../subscription-tier-config/effective-plan.util.js';

// ─────────────────────────────────────────
//  THE PUBLIC PLAN PRICES (Ticket 14, Round 2b)
//
//  GET /api/config/plans: every standard plan's price per period, and
//  whether that period can be bought now, for pages shown before sign-in
//  (the public pricing page) and after. The same for everyone: no tenant,
//  no custom tier. Prices are SUBSCRIPTION_PRICES_CENTS; `offered` is
//  isPlanOffered, the rule GET /api/subscriptions/plans uses (Celebrate and
//  Elevate always, Spark once its Paystack plan codes are set). Free is
//  never bought, so its `offered` is false for both periods: every
//  organisation is on it without subscribing.
//
//  Round 7c: each plan also gives its credit and size limits
//  (PUBLIC_PLAN_LIMIT_KEYS, under their PLAN_LIMIT_KEYS names) as the
//  plan's own settings resolve them (resolveStandardPlan, the tier's
//  SubscriptionTierConfig row, read as enforcement reads it): null is
//  unlimited, 0 none. Only these: a plan's other settings stay out.
// ─────────────────────────────────────────

export const PUBLIC_PLAN_ORDER: SubscriptionTier[] = ['FREE', 'SPARK', 'CELEBRATE', 'ELEVATE'];

export const PUBLIC_PLAN_LIMIT_KEYS = [
  'maxSmsPerMonth',
  'emailCredits',
  'reminderRoundsPerPeriod',
  'announcementsPerPeriod',
  'maxSeats',
  'maxEvents',
] as const satisfies readonly PlanLimitKey[];

export type PublicPlanLimitKey = (typeof PUBLIC_PLAN_LIMIT_KEYS)[number];

export type PublicPlanDto = {
  tier: SubscriptionTier;
  pricesCents: Record<SubscriptionPeriod, number>;
  offered: Record<SubscriptionPeriod, boolean>;
} & Record<PublicPlanLimitKey, number | null>;

export interface PublicPlansDto {
  currency: 'ZAR';
  plans: PublicPlanDto[];
}

const offeredFor = (tier: SubscriptionTier, period: SubscriptionPeriod): boolean =>
  isPaidTier(tier) && isPlanOffered(tier, period);

const publicPlan = async (tier: SubscriptionTier): Promise<PublicPlanDto> => {
  const { values } = await resolveStandardPlan(tier);
  const limits = Object.fromEntries(PUBLIC_PLAN_LIMIT_KEYS.map((key) => [key, values[key]])) as Record<PublicPlanLimitKey, number | null>;
  return {
    tier,
    pricesCents: { MONTHLY: SUBSCRIPTION_PRICES_CENTS[tier].MONTHLY, ANNUAL: SUBSCRIPTION_PRICES_CENTS[tier].ANNUAL },
    offered: { MONTHLY: offeredFor(tier, 'MONTHLY'), ANNUAL: offeredFor(tier, 'ANNUAL') },
    ...limits,
  };
};

export const getPublicPlans = async (): Promise<PublicPlansDto> => ({
  currency: 'ZAR',
  plans: await Promise.all(PUBLIC_PLAN_ORDER.map(publicPlan)),
});
