import { type SubscriptionTier } from '@prisma/client';
import { resolveEffectiveTier, TIER_RANK, type TenantSubscriptionState } from './effective-tier.util.js';
import { ONCE_OFF_DAYS } from './subscription-plans.config.js';

// ─────────────────────────────────────────
//  THE ONCE-OFF PLAN, AS READ (Ticket 14, Round 8, Part D)
//
//  A once-off is a standard tier's full limits bought for 30 days as a
//  one-time payment (once-off.service.ts). The organisation's current one is
//  three columns on Tenant: onceOffTier, onceOffStartsAt, onceOffEndsAt.
//
//  Pure, like resolveEffectiveTier: it works from what the caller read.
//  - isOnceOffActive: started and not yet ended (end exclusive).
//  - resolveStandardTier: the standard tier the organisation is on, the
//    higher of what billing gives (resolveEffectiveTier) and an active
//    once-off. A tie goes to billing (the subscription). `onceOff` says the
//    once-off is the one in force: only then do its credit periods apply
//    (credit-period.util.ts).
//  A current custom tier comes before both (effective-plan.util.ts's
//  resolvePlanIdentity), as it always has.
// ─────────────────────────────────────────

export const ONCE_OFF_DAY_MS = 24 * 60 * 60 * 1000;
export const ONCE_OFF_MS = ONCE_OFF_DAYS * ONCE_OFF_DAY_MS;

export interface OnceOffState {
  onceOffTier: SubscriptionTier | null;
  onceOffStartsAt: Date | null;
  onceOffEndsAt: Date | null;
}

export const isOnceOffActive = (tenant: OnceOffState, now: Date = new Date()): boolean =>
  tenant.onceOffTier !== null &&
  tenant.onceOffEndsAt !== null &&
  now.getTime() < tenant.onceOffEndsAt.getTime() &&
  (tenant.onceOffStartsAt === null || tenant.onceOffStartsAt.getTime() <= now.getTime());

export interface StandardTier {
  tier: SubscriptionTier;
  // The once-off is the one in force (it outranks billing).
  onceOff: boolean;
}

export const resolveStandardTier = (tenant: TenantSubscriptionState & OnceOffState, now: Date = new Date()): StandardTier => {
  const billing = resolveEffectiveTier(tenant, now);
  if (isOnceOffActive(tenant, now) && TIER_RANK[tenant.onceOffTier!] > TIER_RANK[billing]) {
    return { tier: tenant.onceOffTier!, onceOff: true };
  }
  return { tier: billing, onceOff: false };
};

// The organisation's once-off as shown (GET /api/subscriptions,
// GET /api/once-offs, the super admin's tenant detail): null when none is
// active. inForce: its limits are the ones that apply (no current custom
// tier, and it outranks the subscription).
export interface OnceOffCurrent {
  tier: SubscriptionTier;
  startsAt: Date | null;
  endsAt: Date;
  inForce: boolean;
}

export const currentOnceOffOf = (
  tenant: TenantSubscriptionState & OnceOffState & { customTierId: string | null; customTierEndsAt: Date | null },
  now: Date = new Date()
): OnceOffCurrent | null => {
  if (!isOnceOffActive(tenant, now)) return null;
  const customCurrent = !!tenant.customTierId && (tenant.customTierEndsAt === null || now < tenant.customTierEndsAt);
  return {
    tier: tenant.onceOffTier!,
    startsAt: tenant.onceOffStartsAt,
    endsAt: tenant.onceOffEndsAt!,
    inForce: !customCurrent && resolveStandardTier(tenant, now).onceOff,
  };
};
