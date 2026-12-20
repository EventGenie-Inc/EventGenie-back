import crypto from 'crypto';
import { type OnceOffPurchaseKind, type PaymentAttemptStatus, type PlatformRole, type Prisma, type SubscriptionTier } from '@prisma/client';
import prisma from '../../shared/prisma/prisma.client.js';
import { HttpError } from '../../shared/errors/http-error.js';
import { isFeatureEnabled } from '../../shared/features/feature-flags.js';
import * as paystackClient from '../../shared/payments/paystack.client.js';
import { describePaystackFailure, PaystackApiError } from '../../shared/payments/paystack.client.js';
import {
  alreadyPendingError,
  toPaymentHttpError,
  NO_ORGANISATION_MESSAGE,
  ORGANISATION_NOT_FOUND_MESSAGE,
  PAYMENT_IN_PROGRESS,
  PAYMENT_IN_PROGRESS_MESSAGE,
  PAYMENT_PROVIDER_UNAVAILABLE,
  PAYMENT_PROVIDER_UNAVAILABLE_MESSAGE,
} from '../../shared/payments/payment-errors.util.js';
import { checkAmount, paidAtOf, transactionIdOf } from '../../shared/payments/paystack-payload.util.js';
import { lockPaymentScope, reuseCutoff, reuseEndsAt, PENDING_CHECKOUT_REUSE_MS } from '../../shared/payments/pending-checkout.util.js';
import { checkoutCancelUrl } from '../../shared/payments/checkout-cancel.util.js';
import { reportError } from '../../shared/monitoring/error-reporting.js';
import { paymentLedgerService } from '../payment-ledger/payment-ledger.service.js';
import { recordAmountMismatch, recordDuplicatePayment, recordUngrantedPayment } from '../payment-reconciliation/payment-mismatch.util.js';
import { withPaymentContext, PAYMENT_TRANSACTION_OPTIONS } from '../payment-webhook/payment-context.util.js';
import { type WebhookContext } from '../payment-webhook/payment-webhook.types.js';
import { type TakeBackResult } from '../payment-adjustment/payment-adjustment.types.js';
import { CONFIRMABLE_STATUSES } from '../event-pass/event-pass.repository.js';
import { canBuyCredits } from '../credit-purchase/credit-buyer.util.js';
import { fulfilmentRequestService } from '../fulfilment-request/fulfilment-request.service.js';
import { seatLockoutService } from '../user/seat-lockout.service.js';
import { isCustomTierCurrent, resolveStandardPlan } from '../subscription-tier-config/effective-plan.util.js';
import { resolveEffectiveTier, TIER_RANK, type TenantSubscriptionState } from '../subscription/effective-tier.util.js';
import { currentOnceOffOf, isOnceOffActive, ONCE_OFF_DAY_MS, ONCE_OFF_MS, type OnceOffCurrent, type OnceOffState } from '../subscription/once-off-state.util.js';
import { ONCE_OFF_DAYS, ONCE_OFF_PRICES_CENTS, PAID_TIERS, type PaidSubscriptionTier } from '../subscription/subscription-plans.config.js';
import { planDisplayName } from '../subscription-tier-config/tier-refusal-wording.util.js';
import { onceOffRepository } from './once-off.repository.js';

// ─────────────────────────────────────────
//  ONCE-OFF PLANS (Ticket 14, Round 8, Part D; they replace Event Passes)
//
//  A standard tier's full limits (seats, active events, invitation credits,
//  commission) for 30 days, bought on the Subscriptions page as a one-time
//  Paystack payment: Spark R299, Celebrate R599, Elevate R1,099
//  (ONCE_OFF_PRICES_CENTS, next to the subscription prices). The
//  organisation's own, never an event's.
//
//  GET  /api/once-offs                        current, options, purchases
//  POST /api/once-offs/quote     { tier }     what they'd get, from when to
//                                             when, extend or replace
//  POST /api/once-offs/purchase  { tier }     the checkout
//  POST /api/once-offs/purchases/:id/reconcile  the callback page's check
//
//  Who buys: the organisation's tenant admins and its creator
//  (canBuyCredits, the credits rule); anyone else 403
//  ONCE_OFF_PURCHASE_FORBIDDEN; a super admin 400 (no organisation).
//
//  One once-off at a time (planOnceOff, the one rule the quote, the
//  checkout and the confirmation all use):
//   - none active: NEW, 30 days from now;
//   - the same tier as the active one: EXTEND, 30 days more from its
//     current end;
//   - a higher tier than the active one: REPLACE, 30 days from now; the
//     unused days of the old one are not refunded (the quote says how many);
//   - a lower tier than the active one, or one not above the paid
//     subscription's tier: 409 ONCE_OFF_NOT_AN_UPGRADE;
//   - while a custom tier is current: 409 ONCE_OFF_ON_CUSTOM_TIER (custom
//     tiers come first and once-offs aren't sold on them, decision 13).
//
//  While it runs, the plan is the higher of the subscription and the
//  once-off (once-off-state.util.ts); custom tiers still come first. Its
//  credit periods are 30-day blocks from its start (credit-period.util.ts).
//
//  The payment is the credits flow (credit-purchase.service.ts), moved to
//  once-offs: one pending checkout per organisation (`once-off:<tenantId>`,
//  reused for the same tier within 30 minutes, else 409
//  PAYMENT_ALREADY_PENDING); ONCE_OFF_PURCHASE_INITIATED, then SUCCEEDED or
//  FAILED; confirmed only in a payment transaction (webhook, reconcile,
//  stale sweep) under the purchase's row lock then the organisation's, so a
//  webhook sent twice grants once. NEW, EXTEND or REPLACE is decided again
//  at confirmation: a purchase that can no longer be had (a higher once-off
//  or plan by then, or a custom tier) goes UNDER_REVIEW, grants nothing,
//  and the super admin is asked to refund it (recordUngrantedPayment).
//
//  A paid once-off creates a fulfilment request (Round 7b, kind ONCE_OFF):
//  with SMS in the tier, PROCESSING, and the plan SMS of the once-off's
//  credit period held until it is marked replenished, like a subscribe.
//
//  The end: nothing has to run for the plan to drop (it is worked out when
//  read). The hourly job (endExpired) clears the columns and applies the
//  seat drop rule (Round 4); if anyone is paused the creator is emailed.
//
//  A full refund or a lost chargeback (payment-adjustment.service.ts):
//  takeBackWithinTransaction removes the purchase's remaining days, ending
//  the once-off when none are left, and cancels its request if PROCESSING.
// ─────────────────────────────────────────

const generateReference = (): string => `once_${crypto.randomBytes(16).toString('hex')}`;

export const ONCE_OFF_CODES = {
  FORBIDDEN: 'ONCE_OFF_PURCHASE_FORBIDDEN',
  TIER_UNKNOWN: 'ONCE_OFF_TIER_UNKNOWN',
  NOT_AN_UPGRADE: 'ONCE_OFF_NOT_AN_UPGRADE',
  ON_CUSTOM_TIER: 'ONCE_OFF_ON_CUSTOM_TIER',
} as const;

const reuseMinutes = Math.round(PENDING_CHECKOUT_REUSE_MS / 60_000);
const VERIFY_NOT_PAID_STATUSES = new Set(['failed', 'abandoned']);

export type OnceOffConfirmOutcome = 'confirmed' | 'already_handled' | 'not_found' | 'under_review' | 'duplicate' | 'not_granted';

interface Buyer {
  id: string;
  role: PlatformRole;
  tenantId: string | null;
}

export type OnceOffTenantState = TenantSubscriptionState &
  OnceOffState & { customTierId: string | null; customTierEndsAt: Date | null };

// ── THE ONE RULE ──────────────────────────────────────────────────────
export type OnceOffPlan =
  | {
      ok: true;
      kind: OnceOffPurchaseKind;
      // The 30 days this purchase grants.
      startsAt: Date;
      endsAt: Date;
      // REPLACE: the once-off it stops, and its days left (not refunded).
      replaces: { tier: SubscriptionTier; endsAt: Date; unusedDays: number } | null;
    }
  | { ok: false; code: (typeof ONCE_OFF_CODES)['NOT_AN_UPGRADE' | 'ON_CUSTOM_TIER']; message: string };

export const planOnceOff = (tenant: OnceOffTenantState, tier: PaidSubscriptionTier, now: Date = new Date()): OnceOffPlan => {
  if (isCustomTierCurrent(tenant, now)) {
    return {
      ok: false,
      code: ONCE_OFF_CODES.ON_CUSTOM_TIER,
      message: "Your organisation is on a custom plan, so once-off plans aren't available.",
    };
  }
  const billing = resolveEffectiveTier(tenant, now);
  if (TIER_RANK[tier] <= TIER_RANK[billing]) {
    return {
      ok: false,
      code: ONCE_OFF_CODES.NOT_AN_UPGRADE,
      message: `Your ${planDisplayName(billing)} subscription already gives you at least ${planDisplayName(tier)}'s limits.`,
    };
  }
  if (isOnceOffActive(tenant, now)) {
    const current = tenant.onceOffTier!;
    const currentEnd = tenant.onceOffEndsAt!;
    if (tier === current) {
      return { ok: true, kind: 'EXTEND', startsAt: currentEnd, endsAt: new Date(currentEnd.getTime() + ONCE_OFF_MS), replaces: null };
    }
    if (TIER_RANK[tier] < TIER_RANK[current]) {
      return {
        ok: false,
        code: ONCE_OFF_CODES.NOT_AN_UPGRADE,
        message: `Your ${planDisplayName(current)} once-off runs until ${currentEnd.toISOString().slice(0, 10)}. You can extend it or move up, not down.`,
      };
    }
    return {
      ok: true,
      kind: 'REPLACE',
      startsAt: now,
      endsAt: new Date(now.getTime() + ONCE_OFF_MS),
      replaces: { tier: current, endsAt: currentEnd, unusedDays: Math.ceil((currentEnd.getTime() - now.getTime()) / ONCE_OFF_DAY_MS) },
    };
  }
  return { ok: true, kind: 'NEW', startsAt: now, endsAt: new Date(now.getTime() + ONCE_OFF_MS), replaces: null };
};

// ── HELPERS ───────────────────────────────────────────────────────────
const assertBuyer = async (user: Buyer): Promise<string> => {
  if (!user.tenantId) throw new HttpError(400, NO_ORGANISATION_MESSAGE);
  if (await canBuyCredits(user)) return user.tenantId;
  throw new HttpError(403, "Only your organisation's admins can buy a once-off plan.", ONCE_OFF_CODES.FORBIDDEN);
};

const isOnceOffTier = (value: unknown): value is PaidSubscriptionTier => typeof value === 'string' && (PAID_TIERS as readonly string[]).includes(value);

const parseTier = (body: unknown): PaidSubscriptionTier => {
  const tier = (body as { tier?: unknown } | null)?.tier;
  if (!isOnceOffTier(tier)) throw new HttpError(422, 'Choose Spark, Celebrate or Elevate.', ONCE_OFF_CODES.TIER_UNKNOWN);
  return tier;
};

const loadTenant = async (tenantId: string, db: Prisma.TransactionClient | typeof prisma = prisma) => {
  const tenant = await onceOffRepository.findTenant(tenantId, db);
  if (!tenant) throw new HttpError(404, ORGANISATION_NOT_FOUND_MESSAGE);
  return tenant;
};

const assertAllowed = (plan: OnceOffPlan): Extract<OnceOffPlan, { ok: true }> => {
  if (!plan.ok) throw new HttpError(409, plan.message, plan.code);
  return plan;
};

const verifyOrUnavailable = async (reference: string) => {
  try {
    return await paystackClient.verifyTransaction(reference);
  } catch (err) {
    if (err instanceof PaystackApiError) {
      console.error(`[once-off] verify failed — ref ${reference}:`, err);
      throw new HttpError(503, PAYMENT_PROVIDER_UNAVAILABLE_MESSAGE, PAYMENT_PROVIDER_UNAVAILABLE);
    }
    throw err;
  }
};

// ── VIEWS ─────────────────────────────────────────────────────────────
export interface OnceOffQuote {
  tier: PaidSubscriptionTier;
  amountCents: number;
  currency: 'ZAR';
  days: number;
  outcome: OnceOffPurchaseKind;
  startsAt: Date;
  endsAt: Date;
  replaces: { tier: SubscriptionTier; endsAt: Date; unusedDays: number } | null;
  // Shown with a replacement: the unused days aren't refunded.
  notice: string | null;
}

const quoteOf = (tier: PaidSubscriptionTier, plan: Extract<OnceOffPlan, { ok: true }>): OnceOffQuote => ({
  tier,
  amountCents: ONCE_OFF_PRICES_CENTS[tier],
  currency: 'ZAR',
  days: ONCE_OFF_DAYS,
  outcome: plan.kind,
  startsAt: plan.startsAt,
  endsAt: plan.endsAt,
  replaces: plan.replaces,
  notice: plan.replaces
    ? `${planDisplayName(tier)} replaces your ${planDisplayName(plan.replaces.tier)} once-off from today. Its ${plan.replaces.unusedDays} unused ${plan.replaces.unusedDays === 1 ? 'day is' : 'days are'} not refunded.`
    : null,
});

export interface OnceOffOption {
  tier: PaidSubscriptionTier;
  priceCents: number;
  allowed: boolean;
  quote: OnceOffQuote | null;
  refusal: { code: string; message: string } | null;
}

export interface OnceOffOverview {
  days: number;
  canBuy: boolean;
  current: OnceOffCurrent | null;
  options: OnceOffOption[];
  purchases: {
    id: string;
    tier: SubscriptionTier;
    amountCents: number;
    currency: string;
    status: PaymentAttemptStatus;
    kind: OnceOffPurchaseKind | null;
    purchasedAt: Date;
    startsAt: Date | null;
    endsAt: Date | null;
    supersededAt: Date | null;
  }[];
}

export const onceOffService = {
  planOnceOff,

  // GET /api/once-offs: tenant admins and event admins read it; `canBuy`
  // says whether the caller may buy.
  getOverview: async (user: Buyer, now: Date = new Date()): Promise<OnceOffOverview> => {
    if (!user.tenantId) throw new HttpError(400, NO_ORGANISATION_MESSAGE);
    const tenant = await loadTenant(user.tenantId);
    const purchases = await onceOffRepository.listForTenant(tenant.id);
    return {
      days: ONCE_OFF_DAYS,
      canBuy: await canBuyCredits(user),
      current: currentOnceOffOf(tenant, now),
      options: PAID_TIERS.map((tier) => {
        const plan = planOnceOff(tenant, tier, now);
        return {
          tier,
          priceCents: ONCE_OFF_PRICES_CENTS[tier],
          allowed: plan.ok,
          quote: plan.ok ? quoteOf(tier, plan) : null,
          refusal: plan.ok ? null : { code: plan.code, message: plan.message },
        };
      }),
      purchases: purchases.map((p) => ({
        id: p.id,
        tier: p.tier,
        amountCents: p.amountCents,
        currency: p.currency,
        status: p.status,
        kind: p.kind,
        purchasedAt: p.purchasedAt,
        startsAt: p.startsAt,
        endsAt: p.endsAt,
        supersededAt: p.supersededAt,
      })),
    };
  },

  // POST /api/once-offs/quote: never trusted for payment; the checkout and
  // the confirmation decide again.
  quote: async (user: Buyer, body: unknown, now: Date = new Date()): Promise<OnceOffQuote> => {
    const tenantId = await assertBuyer(user);
    const tier = parseTier(body);
    const tenant = await loadTenant(tenantId);
    return quoteOf(tier, assertAllowed(planOnceOff(tenant, tier, now)));
  },

  // POST /api/once-offs/purchase: the checkout.
  purchase: async (
    user: Buyer,
    body: unknown,
    callbackUrl: string
  ): Promise<{ authorizationUrl: string; purchaseId: string; reused: boolean; amountCents: number; quote: OnceOffQuote }> => {
    const tenantId = await assertBuyer(user);
    const tier = parseTier(body);
    const tenant = await loadTenant(tenantId);
    const quote = quoteOf(tier, assertAllowed(planOnceOff(tenant, tier)));
    const amountCents = ONCE_OFF_PRICES_CENTS[tier];

    const reference = generateReference();
    const claim = await prisma.$transaction(async (tx) => {
      await lockPaymentScope(tx, `once-off:${tenantId}`);
      const pending = await onceOffRepository.findRecentPending(tenantId, reuseCutoff(), tx);
      if (pending) return { kind: 'existing' as const, pending };
      const purchase = await onceOffRepository.create({ tenantId, createdById: user.id, tier, amountCents, paymentRef: reference }, tx);
      await paymentLedgerService.record(
        {
          type: 'ONCE_OFF_PURCHASE_INITIATED',
          amountCents,
          currency: 'ZAR',
          tenantId,
          paystackReference: reference,
          relatedType: 'OnceOffPurchase',
          relatedId: purchase.id,
          payload: { tier, outcome: quote.outcome } as unknown as Prisma.InputJsonValue,
        },
        tx
      );
      return { kind: 'new' as const, purchase };
    }, PAYMENT_TRANSACTION_OPTIONS);

    if (claim.kind === 'existing') {
      const { pending } = claim;
      if (pending.tier !== tier) {
        throw alreadyPendingError(
          `You've already started buying a ${planDisplayName(pending.tier)} once-off. Finish that payment, or choose again after ${reuseMinutes} minutes.`,
          {
            product: 'ONCE_OFF',
            onceOffTier: pending.tier,
            purchaseId: pending.id,
            passTier: null,
            smsCount: null,
            plan: null,
            isPlanChange: false,
            amountCents: pending.amountCents,
            startedAt: pending.purchasedAt,
            canStartAnotherAt: reuseEndsAt(pending.purchasedAt),
            authorizationUrl: pending.authorizationUrl,
          }
        );
      }
      if (!pending.authorizationUrl) throw new HttpError(409, PAYMENT_IN_PROGRESS_MESSAGE, PAYMENT_IN_PROGRESS);
      return { authorizationUrl: pending.authorizationUrl, purchaseId: pending.id, reused: true, amountCents: pending.amountCents, quote };
    }

    const { purchase } = claim;
    try {
      const result = await paystackClient.initializeTransaction({
        email: tenant.email,
        amountCents,
        currency: 'ZAR',
        reference,
        callbackUrl,
        channels: ['card', 'eft'],
        metadata: { cancel_action: checkoutCancelUrl(callbackUrl, reference) },
      });
      await onceOffRepository.saveAuthorizationUrl(purchase.id, result.authorizationUrl);
      return { authorizationUrl: result.authorizationUrl, purchaseId: purchase.id, reused: false, amountCents, quote };
    } catch (err) {
      const failure = describePaystackFailure(err);
      console.error(`[once-off] checkout initialization failed — tenant ${tenantId}, ref ${reference}:`, err);
      await onceOffRepository.markFailed(reference);
      await paymentLedgerService.record({
        type: 'ONCE_OFF_PURCHASE_FAILED',
        amountCents,
        currency: 'ZAR',
        tenantId,
        paystackReference: reference,
        relatedType: 'OnceOffPurchase',
        relatedId: purchase.id,
        payload: { stage: 'initialize', tier, kind: failure.kind, summary: failure.summary, raw: failure.raw } as unknown as Prisma.InputJsonValue,
      });
      throw toPaymentHttpError(failure, 'Something went wrong while starting this purchase. Please try again.');
    }
  },

  // ── CONFIRM: the one place a once-off is granted ─────────────────────
  confirmWithinTransaction: async (ctx: WebhookContext, paymentRef: string, now: Date = new Date()): Promise<{ outcome: OnceOffConfirmOutcome }> => {
    const { tx } = ctx;
    const found = await onceOffRepository.findByPaymentRef(paymentRef, tx);
    if (!found) return { outcome: 'not_found' };
    await onceOffRepository.lockRow(tx, found.id);
    const purchase = await onceOffRepository.findByPaymentRef(paymentRef, tx);
    if (!purchase || !CONFIRMABLE_STATUSES.includes(purchase.status)) return { outcome: 'already_handled' };

    const transactionId = transactionIdOf(ctx.data);
    const paidAt = paidAtOf(ctx.data);
    const base = {
      product: 'ONCE_OFF' as const,
      reference: paymentRef,
      transactionId,
      tenantId: purchase.tenantId,
      relatedType: 'OnceOffPurchase',
      relatedId: purchase.id,
    };
    const check = checkAmount(ctx.data, purchase.amountCents, purchase.currency);
    if (!check.ok) {
      await onceOffRepository.markUnderReview(purchase.id, transactionId, tx);
      await recordAmountMismatch(ctx, { ...base, eventId: null, check });
      return { outcome: 'under_review' };
    }

    // The organisation's once-off changes only under its row lock.
    await onceOffRepository.lockTenant(tx, purchase.tenantId);
    const tenant = await loadTenant(purchase.tenantId, tx);

    // A double payment: this checkout was abandoned (FAILED) and the same
    // tier, started after it, is already PAID. Nothing more is granted.
    if (purchase.status === 'FAILED') {
      const replacement = await onceOffRepository.findPaidAfter(purchase.tenantId, purchase.tier, purchase.purchasedAt, tx);
      if (replacement) {
        await onceOffRepository.markUnderReview(purchase.id, transactionId, tx);
        await recordDuplicatePayment(ctx, {
          ...base,
          eventId: null,
          amountCents: purchase.amountCents,
          currency: purchase.currency,
          ...(paidAt && { occurredAt: paidAt }),
          duplicates: { reference: replacement.paymentRef, relatedId: replacement.id, description: `a ${planDisplayName(purchase.tier)} once-off` },
        });
        return { outcome: 'duplicate' };
      }
    }

    const plan = isOnceOffTier(purchase.tier) ? planOnceOff(tenant, purchase.tier, now) : null;
    if (!plan || !plan.ok) {
      await onceOffRepository.markUnderReview(purchase.id, transactionId, tx);
      await recordUngrantedPayment(ctx, {
        ...base,
        amountCents: purchase.amountCents,
        currency: purchase.currency,
        ...(paidAt && { occurredAt: paidAt }),
        reason: `A ${planDisplayName(purchase.tier)} once-off was paid for when the organisation could no longer have it: ${plan && !plan.ok ? plan.message : 'not a once-off tier.'}`,
      });
      return { outcome: 'not_granted' };
    }

    if (plan.kind === 'REPLACE') await onceOffRepository.supersedeCurrent(purchase.tenantId, now, purchase.id, tx);
    await onceOffRepository.setTenantOnceOff(
      purchase.tenantId,
      {
        onceOffTier: purchase.tier,
        // EXTEND keeps the once-off's start (its credit periods run on).
        onceOffStartsAt: plan.kind === 'EXTEND' ? tenant.onceOffStartsAt ?? plan.startsAt : plan.startsAt,
        onceOffEndsAt: plan.endsAt,
      },
      tx
    );
    await onceOffRepository.markPaid(
      purchase.id,
      { paystackTransactionId: transactionId, confirmedAt: now, kind: plan.kind, startsAt: plan.startsAt, endsAt: plan.endsAt },
      tx
    );

    // Round 7b: the fulfilment request; with SMS in the tier, PROCESSING
    // and the plan SMS of the credit period these days start held. The
    // granted window's start is that period's start (30-day blocks from the
    // once-off's start; an extension starts at the next block).
    const tierPlan = await resolveStandardPlan(purchase.tier);
    await fulfilmentRequestService.createForOnceOff(ctx, purchase, {
      kind: plan.kind,
      startsAt: plan.startsAt,
      endsAt: plan.endsAt,
      smsEnabled: tierPlan.values.smsEnabled && isFeatureEnabled('sms'),
      smsAllowance: tierPlan.values.maxSmsPerMonth,
    });
    await paymentLedgerService.record(
      {
        type: 'ONCE_OFF_PURCHASE_SUCCEEDED',
        amountCents: purchase.amountCents,
        currency: purchase.currency,
        tenantId: purchase.tenantId,
        paystackReference: paymentRef,
        paystackTransactionId: transactionId,
        relatedType: 'OnceOffPurchase',
        relatedId: purchase.id,
        ...(paidAt && { occurredAt: paidAt }),
        // Read by billing-history-presenter.util.ts.
        payload: {
          tier: purchase.tier,
          kind: plan.kind,
          startsAt: plan.startsAt.toISOString(),
          endsAt: plan.endsAt.toISOString(),
          ...(plan.replaces && { replaces: { ...plan.replaces, endsAt: plan.replaces.endsAt.toISOString() } }),
          ...(purchase.status === 'FAILED' && { confirmedAfterFailure: true }),
          provider: ctx.payload,
        } as unknown as Prisma.InputJsonValue,
      },
      tx
    );
    return { outcome: 'confirmed' };
  },

  // charge.failed: only a PENDING attempt becomes FAILED.
  failWithinTransaction: async (ctx: WebhookContext, paymentRef: string): Promise<{ outcome: 'failed' | 'already_handled' | 'not_found' }> => {
    const { tx } = ctx;
    const purchase = await onceOffRepository.findByPaymentRef(paymentRef, tx);
    if (!purchase) return { outcome: 'not_found' };
    if (purchase.status !== 'PENDING') return { outcome: 'already_handled' };
    await onceOffRepository.markFailed(paymentRef, tx);
    await paymentLedgerService.record(
      {
        type: 'ONCE_OFF_PURCHASE_FAILED',
        amountCents: purchase.amountCents,
        currency: purchase.currency,
        tenantId: purchase.tenantId,
        paystackReference: paymentRef,
        relatedType: 'OnceOffPurchase',
        relatedId: purchase.id,
        payload: ctx.payload,
      },
      tx
    );
    return { outcome: 'failed' };
  },

  // POST /api/once-offs/purchases/:purchaseId/reconcile: the callback page
  // asks Paystack directly; only a definite success goes through the same
  // confirmation as the webhook.
  reconcile: async (user: Buyer, purchaseId: string): Promise<{ status: PaymentAttemptStatus }> => {
    const tenantId = await assertBuyer(user);
    const purchase = await onceOffRepository.findById(purchaseId);
    if (!purchase || purchase.tenantId !== tenantId) throw new HttpError(404, "We couldn't find that once-off payment.");
    if (!CONFIRMABLE_STATUSES.includes(purchase.status) || !purchase.paymentRef) return { status: purchase.status };

    const verified = await verifyOrUnavailable(purchase.paymentRef);
    if (verified.status === 'success') {
      await withPaymentContext('verify', verified.raw, (ctx) => onceOffService.confirmWithinTransaction(ctx, purchase.paymentRef!));
    } else if (VERIFY_NOT_PAID_STATUSES.has(verified.status)) {
      await withPaymentContext('verify', verified.raw, (ctx) => onceOffService.failWithinTransaction(ctx, purchase.paymentRef!));
    } else {
      return { status: purchase.status };
    }
    const after = await onceOffRepository.findById(purchaseId);
    return { status: after?.status ?? purchase.status };
  },

  // ── TAKE BACK: a full refund or a lost chargeback ────────────────────
  // The purchase's days still to come are taken away: the once-off's end
  // moves back by them (later extensions keep their own days, moved
  // earlier). None left: the once-off ends now. A purchase already over or
  // replaced changes nothing in force. Its fulfilment request, if still
  // PROCESSING, is cancelled. The seat drop rule runs after the commit
  // (triggered by the refund: no creator email). Idempotent.
  takeBackWithinTransaction: async (
    ctx: WebhookContext,
    purchaseId: string,
    status: 'REFUNDED' | 'REVERSED',
    now: Date = new Date()
  ): Promise<TakeBackResult> => {
    const { tx } = ctx;
    const purchase = await onceOffRepository.findById(purchaseId, tx);
    if (!purchase) return { effect: 'NOTHING_WAS_GRANTED', details: {} };
    await onceOffRepository.lockRow(tx, purchase.id);
    const current = (await onceOffRepository.findById(purchaseId, tx))!;
    if (current.status === 'REFUNDED' || current.status === 'REVERSED') return { effect: 'ALREADY_TAKEN_BACK', details: { status: current.status } };
    const wasPaid = current.status === 'PAID';
    await onceOffRepository.markTakenBack(current.id, status, tx);
    if (!wasPaid) return { effect: 'NOTHING_WAS_GRANTED', details: { previousStatus: current.status } };

    const cancelled = await fulfilmentRequestService.cancelForOnceOffPurchase(tx, current.id, now);
    const extra = cancelled ? { fulfilmentCancelled: true } : {};

    await onceOffRepository.lockTenant(tx, current.tenantId);
    const tenant = await loadTenant(current.tenantId, tx);
    const ownEnd = current.endsAt;
    const ownStart = current.startsAt;
    if (
      current.supersededAt ||
      !ownEnd ||
      !ownStart ||
      ownEnd.getTime() <= now.getTime() ||
      tenant.onceOffTier !== current.tier ||
      !tenant.onceOffEndsAt ||
      tenant.onceOffEndsAt.getTime() <= now.getTime()
    ) {
      return { effect: 'ONCE_OFF_NOT_CURRENT', details: { tier: current.tier, endsAt: ownEnd, supersededAt: current.supersededAt, ...extra } };
    }

    const removedMs = ownEnd.getTime() - Math.max(ownStart.getTime(), now.getTime());
    const newEnd = new Date(tenant.onceOffEndsAt.getTime() - removedMs);
    // Later extensions keep their own 30 days, moved earlier by what was
    // removed, so a refund of one of them later takes the right days.
    for (const later of await onceOffRepository.findCurrentPaid(current.tenantId, now, tx)) {
      if (later.id === current.id || !later.startsAt || !later.endsAt || later.startsAt.getTime() < ownEnd.getTime()) continue;
      await tx.onceOffPurchase.update({
        where: { id: later.id },
        data: { startsAt: new Date(later.startsAt.getTime() - removedMs), endsAt: new Date(later.endsAt.getTime() - removedMs) },
      });
    }

    ctx.after(async () => {
      await seatLockoutService.applySeatDropSafely(current.tenantId);
    });
    if (newEnd.getTime() <= now.getTime()) {
      await onceOffRepository.setTenantOnceOff(current.tenantId, { onceOffTier: null, onceOffStartsAt: null, onceOffEndsAt: null }, tx);
      return { effect: 'ONCE_OFF_ENDED', details: { tier: current.tier, endedAt: now, ...extra } };
    }
    await onceOffRepository.setTenantOnceOff(
      current.tenantId,
      { onceOffTier: tenant.onceOffTier, onceOffStartsAt: tenant.onceOffStartsAt, onceOffEndsAt: newEnd },
      tx
    );
    return { effect: 'ONCE_OFF_SHORTENED', details: { tier: current.tier, previousEndsAt: tenant.onceOffEndsAt, endsAt: newEnd, ...extra } };
  },

  // ── THE END: the hourly job (payment-maintenance.service.ts) ────────
  // Each organisation whose once-off has ended: its columns cleared (only if
  // the end is still the one read, so a purchase confirmed in between is
  // never undone), then the seat drop rule, emailing the creator if anyone
  // is paused. One organisation failing doesn't stop the rest.
  endExpired: async ({ now = new Date(), tenantIds }: { now?: Date; tenantIds?: string[] } = {}): Promise<{ ended: number; organisationsLocked: number }> => {
    let ended = 0;
    let organisationsLocked = 0;
    for (const row of await onceOffRepository.findEnded(now, tenantIds)) {
      try {
        const cleared = await prisma.$transaction(async (tx) => {
          await onceOffRepository.lockTenant(tx, row.id);
          return (await onceOffRepository.clearIfEnded(row.id, row.onceOffEndsAt!, tx)).count === 1;
        });
        if (!cleared) continue;
        ended++;
        const drop = await seatLockoutService.applySeatDropSafely(row.id, { notifyCreator: true });
        if (drop?.dropped) organisationsLocked++;
      } catch (err) {
        console.error(`[once-off] could not end tenant ${row.id}'s once-off; the next run retries:`, err);
        reportError(err);
      }
    }
    return { ended, organisationsLocked };
  },

  // The hourly stale sweep (payment-maintenance.service.ts).
  findStalePending: onceOffRepository.findStalePending,
  markStaleFailed: async (purchase: { id: string; tenantId: string; paymentRef: string | null; amountCents: number; currency: string }, paystackStatus: string | null) => {
    if (!purchase.paymentRef) return;
    const result = await onceOffRepository.markFailed(purchase.paymentRef);
    if (result.count !== 1) return;
    await paymentLedgerService.record({
      type: 'ONCE_OFF_PURCHASE_FAILED',
      amountCents: purchase.amountCents,
      currency: purchase.currency,
      tenantId: purchase.tenantId,
      paystackReference: purchase.paymentRef,
      relatedType: 'OnceOffPurchase',
      relatedId: purchase.id,
      payload: { stage: 'expired', paystackStatus } as unknown as Prisma.InputJsonValue,
    });
  },
};
