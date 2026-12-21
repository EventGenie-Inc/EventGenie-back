import { type SubscriptionTier, type SubscriptionPeriod } from '@prisma/client';
import { type PaidSubscriptionTier } from './subscription-plans.config.js';
import { type TenantCustomTierView } from '../custom-tier/custom-tier.types.js';
import { type LatestSubscriptionPaymentDto } from './latest-subscription-payment.util.js';
import { type CannotSubscribeReason } from './subscription-state.util.js';
import { type OnceOffCurrent } from './once-off-state.util.js';

// The single source of truth for what each tier+period costs, exposed
// read-only — see subscription.service.ts's getPricing for why this
// exists (the frontend had no way to show a price without hardcoding
// its own copy of SUBSCRIPTION_PRICES_CENTS, and two copies of a price
// drift silently).
export interface SubscriptionPricingDto {
  currency: string;
  // FREE is 0. Every plan has a price (Ticket 14 Round 2b); whether it can
  // be bought is `offered`.
  prices: Record<SubscriptionTier, Record<SubscriptionPeriod, number>>;
  // Which paid plans can be bought now. Celebrate and Elevate always; Spark
  // once its Paystack plan code is set (isPlanOffered).
  offered: Record<PaidSubscriptionTier, Record<SubscriptionPeriod, boolean>>;
}

export interface SubscribeDto {
  tier: PaidSubscriptionTier;
  period: SubscriptionPeriod;
}

export interface ChangeTierDto {
  tier: PaidSubscriptionTier;
  period: SubscriptionPeriod;
}

export interface SubscriptionStatusDto {
  // Custom tiers: the tenant's custom tier while it is current (its name,
  // description, end date; null = no end), else null. When set, it IS the
  // plan (tier below is what the tenant falls back to), invoiced outside
  // the app: nothing here asks for payment.
  customTier: TenantCustomTierView | null;
  // Ticket 14, Round 8: the active once-off (tier, startsAt, endsAt,
  // inForce: its limits are the ones that apply), else null. `tier` below
  // stays the subscription's own; with inForce the once-off's tier is the
  // plan.
  onceOff: OnceOffCurrent | null;
  // The tenant's CURRENT, EFFECTIVE tier — already resolved through
  // effective-tier.util.ts, never the raw stored value.
  tier: SubscriptionTier;
  storedTier: SubscriptionTier;
  // The paid plan's period and when it ends or renews: null on Free.
  period: SubscriptionPeriod | null;
  currentPeriodEnd: Date | null;
  // True only while the tenant is on a paid tier that ends at
  // currentPeriodEnd, a date still ahead (never on Free, never without a
  // date); pendingTierAfterPeriodEnd only then.
  cancelAtPeriodEnd: boolean;
  pendingTierAfterPeriodEnd: SubscriptionTier | null;
  inGrace: boolean;
  graceDeadline: Date | null;
  // Whether the tenant can start a subscription now (POST
  // /api/subscriptions/subscribe), and why not (subscription-state.util.ts).
  // The frontend offers plans to subscribe to exactly when canSubscribe.
  canSubscribe: boolean;
  cannotSubscribeReason: CannotSubscribeReason | null;
  // Payments release 1: a checkout or plan change started and not yet
  // confirmed by Paystack (null when none). The billing callback page polls
  // GET /api/subscriptions, or calls POST /api/subscriptions/verify.
  // authorizationUrl: the checkout to continue (null for a plan change).
  pendingChange: {
    tier: SubscriptionTier;
    period: SubscriptionPeriod;
    startedAt: Date | null;
    isPlanChange: boolean;
    authorizationUrl: string | null;
  } | null;
  // The outcome of the latest subscription payment (null when there has
  // never been one): PENDING, PAID, FAILED, REFUNDED, REVERSED or
  // UNDER_REVIEW (latest-subscription-payment.util.ts). The billing callback
  // says what happened from this, not from the tier.
  latestPayment: LatestSubscriptionPaymentDto | null;
  card: {
    brand: string | null;
    last4: string | null;
    expMonth: string | null;
    expYear: string | null;
  } | null;
}

export interface ActivateSubscriptionInput {
  tier: PaidSubscriptionTier;
  period: SubscriptionPeriod;
  customerCode: string;
  subscriptionCode: string;
  emailToken: string;
  currentPeriodEnd: Date;
  authorizationCode?: string;
  cardBrand?: string;
  cardLast4?: string;
  cardExpMonth?: string;
  cardExpYear?: string;
  // Ticket 14: set when this subscription STARTS a paid plan (from Free or a
  // custom tier), the credit periods' anchor (credit-period.util.ts). Left out
  // for a plan change between paid tiers: the period date stays.
  creditPeriodAnchorAt?: Date;
}

// A failed checkout initialization is no longer a value in this union —
// it's a thrown HttpError (422 for a real Paystack rejection, 500 for
// a server misconfiguration like a missing plan code) so the caller
// gets a real status code instead of a 200 carrying bad news. See
// subscription.service.ts's subscribe().
// reused: a pending checkout for the same plan was handed back instead of
// a new one being started (payments release 1).
export interface CheckoutResult {
  authorizationUrl: string;
  reused: boolean;
}

// changeTier's upgrade path charges an already-saved card directly —
// no redirect, so there is no authorizationUrl to hand back. The tier
// itself only flips once the resulting webhook confirms it (see
// subscription.service.ts's own comment), so `accepted` here means
// "Paystack took the request", not "the tenant is on the new plan yet".
// Same as CheckoutResult above: a failed upgrade is a thrown HttpError,
// not an `{outcome: 'failed'}` value.
// pending_confirmation (payments release 1): Paystack gave no clear answer
// to the new subscription; it may have started. Recorded as uncertain and
// re-checked by the subscription sync; never reported as failed.
export type ChangeTierResult =
  | { outcome: 'accepted' }
  | { outcome: 'pending_confirmation' }
  | { outcome: 'scheduled'; effectiveAt: Date | null };
