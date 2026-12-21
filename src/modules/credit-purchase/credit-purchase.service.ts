import crypto from 'crypto';
import { type Prisma, type PaymentAttemptStatus, type PlatformRole } from '@prisma/client';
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
import { tenantRepository } from '../tenant/tenant.repository.js';
import { paymentLedgerService } from '../payment-ledger/payment-ledger.service.js';
import { paymentAlertService } from '../payment-alert/payment-alert.service.js';
import { recordAmountMismatch, recordDuplicatePayment, formatRand } from '../payment-reconciliation/payment-mismatch.util.js';
import { withPaymentContext, PAYMENT_TRANSACTION_OPTIONS } from '../payment-webhook/payment-context.util.js';
import { type WebhookContext } from '../payment-webhook/payment-webhook.types.js';
import { type TakeBackResult } from '../payment-adjustment/payment-adjustment.types.js';
import { CONFIRMABLE_STATUSES } from '../event-pass/event-pass.repository.js';
import { canBuyCredits } from './credit-buyer.util.js';
import { messageCreditService } from '../message-credit/message-credit.service.js';
import { messageCreditRepository } from '../message-credit/message-credit.repository.js';
import { type ChannelBalance, type CreditType } from '../message-credit/message-credit.types.js';
import { creditPriceSettingsService } from './credit-price-settings.service.js';
import { creditPurchaseRepository } from './credit-purchase.repository.js';
import { fulfilmentRequestService } from '../fulfilment-request/fulfilment-request.service.js';
import {
  CREDIT_ORDER_CODES,
  describeLines,
  orderFromLines,
  parseCreditOrder,
  priceCreditOrder,
  sameOrder,
  type CreditOrder,
  type PricedLine,
  type PricedOrder,
} from './credit-pricing.util.js';

// ─────────────────────────────────────────
//  BUYING EXTRA CREDITS (Ticket 14, Part E; Round 7)
//
//  POST /api/credits/purchase/quote   what an order costs and what the
//                                     organisation would have after it
//  POST /api/credits/purchase         the Paystack checkout
//  POST /api/credits/purchase/:id/reconcile   the callback page's check
//
//  Only the organisation's tenant admins and its creator buy (event admins
//  read the balance, GET /api/credits, but never buy). The organisation's
//  own credits: never an event's.
//
//  The one-time Paystack flow is the SMS bundle's (event-pass.service.ts),
//  scoped to the organisation instead of an event:
//   - the order is priced again here from the super admin's settings
//     (credit-pricing.util.ts): nothing the frontend sends about money is
//     read; a minimum not met is 422 CREDIT_ORDER_BELOW_MINIMUM;
//   - one pending checkout per organisation (pending-checkout.util.ts): the
//     same order again within 30 minutes reuses its link, another order is
//     409 PAYMENT_ALREADY_PENDING; the check and the new row under one lock;
//   - a CREDIT_PURCHASE_INITIATED ledger row with the purchase; Paystack is
//     called after that transaction (card and EFT);
//   - confirmed ONLY inside a payment transaction (the webhook's
//     charge.success, the reconcile, the stale sweep), idempotently: the
//     purchase row is locked and only a PENDING or FAILED one is confirmed,
//     so a webhook sent twice (or a webhook racing the reconcile) grants
//     once. Paystack's amount and currency must be what was asked, or it
//     goes UNDER_REVIEW and nothing is granted. Confirming writes the lots
//     (MessageCreditLot, one per line) and CREDIT_PURCHASE_SUCCEEDED, which
//     billing history shows;
//   - a full refund or a lost chargeback (payment-adjustment.service.ts)
//     calls takeBackWithinTransaction: what is left of the purchase's lots is
//     removed; what was already used stays used (never taken negative),
//     recorded on the lot and in the ledger row, and the super admin alerted.
// ─────────────────────────────────────────

const generateReference = (): string => `cred_${crypto.randomBytes(16).toString('hex')}`;

export const CREDITS_PURCHASE_FORBIDDEN = 'CREDITS_PURCHASE_FORBIDDEN';
const FORBIDDEN_MESSAGE = "Only your organisation's admins can buy credits.";

const reuseMinutes = Math.round(PENDING_CHECKOUT_REUSE_MS / 60_000);
const VERIFY_NOT_PAID_STATUSES = new Set(['failed', 'abandoned']);

export type CreditConfirmOutcome = 'confirmed' | 'already_handled' | 'not_found' | 'under_review' | 'duplicate';

interface Buyer {
  id: string;
  role: PlatformRole;
  tenantId: string | null;
}

// Tenant admins of the organisation, and its creator whatever their role
// (canBuyCredits, the rule GET /api/credits answers `canBuyCredits` with).
// A super admin has no organisation of its own (400), like every billing
// route; anyone else 403.
const assertBuyer = async (user: Buyer): Promise<string> => {
  if (!user.tenantId) throw new HttpError(400, NO_ORGANISATION_MESSAGE);
  if (await canBuyCredits(user)) return user.tenantId;
  throw new HttpError(403, FORBIDDEN_MESSAGE, CREDITS_PURCHASE_FORBIDDEN);
};

// A line for a feature that is switched off can't be bought.
const assertOffered = (order: CreditOrder): void => {
  if (order.sms > 0 && !isFeatureEnabled('sms')) {
    throw new HttpError(422, "SMS credits can't be bought right now.", CREDIT_ORDER_CODES.NOT_OFFERED);
  }
  if (order.announcementPacks && !isFeatureEnabled('announcements')) {
    throw new HttpError(422, "Announcement packs can't be bought right now.", CREDIT_ORDER_CODES.NOT_OFFERED);
  }
};

const priceOf = async (body: unknown): Promise<{ order: CreditOrder; priced: PricedOrder }> => {
  const order = parseCreditOrder(body);
  assertOffered(order);
  return { order, priced: priceCreditOrder(order, await creditPriceSettingsService.getPrices()) };
};

const linesOf = (purchase: { lines: Prisma.JsonValue }): PricedLine[] => purchase.lines as unknown as PricedLine[];

// "After this purchase you'll have", for one type.
export interface CreditAfterPurchase {
  // What the order adds.
  adding: number;
  // Rounds and announcements: the guests each one bought covers.
  guests: number | null;
  unlimited: boolean;
  // Bought credits left now and after.
  boughtNow: number;
  boughtAfter: number;
  // Plan left this period plus bought, now and after (null: the plan is
  // unlimited).
  availableNow: number | null;
  availableAfter: number | null;
  // Round 9, SMS only: shown but not usable yet ("Processing"), now and
  // after. SMS bought is always held (Round 7b: a purchase with SMS creates
  // a PROCESSING request), so it is added here, never to boughtAfter or
  // availableAfter.
  processingNow?: number;
  processingAfter?: number;
}

export interface CreditPurchaseQuote extends PricedOrder {
  after: {
    email: CreditAfterPurchase;
    sms: CreditAfterPurchase;
    reminderRounds: CreditAfterPurchase;
    announcements: CreditAfterPurchase;
  };
}

const afterOf = (balance: ChannelBalance, lines: PricedLine[], type: CreditType): CreditAfterPurchase => {
  const line = lines.find((l) => l.creditType === type);
  const adding = line?.credits ?? 0;
  if (type === 'SMS') {
    // Held until fulfilled (Round 7b): usable now and after are the same.
    const processingNow = balance.processing ?? 0;
    return {
      adding,
      guests: line?.guests ?? null,
      unlimited: balance.unlimited,
      boughtNow: balance.bought,
      boughtAfter: balance.bought,
      availableNow: balance.available,
      availableAfter: balance.available,
      processingNow,
      processingAfter: processingNow + adding,
    };
  }
  return {
    adding,
    guests: line?.guests ?? null,
    unlimited: balance.unlimited,
    boughtNow: balance.bought,
    boughtAfter: balance.bought + adding,
    availableNow: balance.available,
    availableAfter: balance.available === null ? null : balance.available + adding,
  };
};

const verifyOrUnavailable = async (reference: string) => {
  try {
    return await paystackClient.verifyTransaction(reference);
  } catch (err) {
    if (err instanceof PaystackApiError) {
      console.error(`[credits] verify failed — ref ${reference}:`, err);
      throw new HttpError(503, PAYMENT_PROVIDER_UNAVAILABLE_MESSAGE, PAYMENT_PROVIDER_UNAVAILABLE);
    }
    throw err;
  }
};

export const creditPurchaseService = {
  assertBuyer,

  // POST /api/credits/purchase/quote: never trusted for payment; the
  // purchase prices it again.
  quote: async (user: Buyer, body: unknown): Promise<CreditPurchaseQuote> => {
    const tenantId = await assertBuyer(user);
    const { priced } = await priceOf(body);
    const balance = await messageCreditService.getBalance(tenantId);
    return {
      ...priced,
      after: {
        email: afterOf(balance.email, priced.lines, 'EMAIL'),
        sms: afterOf(balance.sms, priced.lines, 'SMS'),
        reminderRounds: afterOf(balance.reminderRounds, priced.lines, 'REMINDER_ROUND'),
        announcements: afterOf(balance.announcements, priced.lines, 'ANNOUNCEMENT'),
      },
    };
  },

  // POST /api/credits/purchase: the checkout.
  purchase: async (
    user: Buyer,
    body: unknown,
    callbackUrl: string
  ): Promise<{ authorizationUrl: string; purchaseId: string; reused: boolean; amountCents: number }> => {
    const tenantId = await assertBuyer(user);
    const { order, priced } = await priceOf(body);
    if (!priced.ok) {
      throw new HttpError(422, priced.problems.map((p) => p.message).join(' '), CREDIT_ORDER_CODES.BELOW_MINIMUM, {
        problems: priced.problems,
        totalCents: priced.totalCents,
      });
    }
    const tenant = await tenantRepository.findById(tenantId);
    if (!tenant) throw new HttpError(404, ORGANISATION_NOT_FOUND_MESSAGE);

    const reference = generateReference();
    const claim = await prisma.$transaction(async (tx) => {
      await lockPaymentScope(tx, `credits:${tenantId}`);
      const pending = await creditPurchaseRepository.findRecentPending(tenantId, reuseCutoff(), tx);
      if (pending) return { kind: 'existing' as const, pending };
      const purchase = await creditPurchaseRepository.create(
        { tenantId, createdById: user.id, amountCents: priced.totalCents, lines: priced.lines, paymentRef: reference },
        tx
      );
      await paymentLedgerService.record(
        {
          type: 'CREDIT_PURCHASE_INITIATED',
          amountCents: priced.totalCents,
          currency: 'ZAR',
          tenantId,
          paystackReference: reference,
          relatedType: 'CreditPurchase',
          relatedId: purchase.id,
          payload: { lines: priced.lines } as unknown as Prisma.InputJsonValue,
        },
        tx
      );
      return { kind: 'new' as const, purchase };
    }, PAYMENT_TRANSACTION_OPTIONS);

    if (claim.kind === 'existing') {
      const { pending } = claim;
      const pendingLines = linesOf(pending);
      if (!sameOrder(orderFromLines(pendingLines), order)) {
        throw alreadyPendingError(
          `You've already started buying credits (${describeLines(pendingLines)}). Finish that payment, or choose again after ${reuseMinutes} minutes.`,
          {
            product: 'CREDITS',
            purchaseId: pending.id,
            passTier: null,
            smsCount: null,
            plan: null,
            isPlanChange: false,
            amountCents: pending.amountCents,
            startedAt: pending.purchasedAt,
            canStartAnotherAt: reuseEndsAt(pending.purchasedAt),
            authorizationUrl: pending.authorizationUrl,
            credits: pendingLines,
          }
        );
      }
      if (!pending.authorizationUrl) throw new HttpError(409, PAYMENT_IN_PROGRESS_MESSAGE, PAYMENT_IN_PROGRESS);
      return { authorizationUrl: pending.authorizationUrl, purchaseId: pending.id, reused: true, amountCents: pending.amountCents };
    }

    const { purchase } = claim;
    try {
      const result = await paystackClient.initializeTransaction({
        email: tenant.email,
        amountCents: priced.totalCents,
        currency: 'ZAR',
        reference,
        callbackUrl,
        channels: ['card', 'eft'],
        metadata: { cancel_action: checkoutCancelUrl(callbackUrl, reference) },
      });
      await creditPurchaseRepository.saveAuthorizationUrl(purchase.id, result.authorizationUrl);
      return { authorizationUrl: result.authorizationUrl, purchaseId: purchase.id, reused: false, amountCents: priced.totalCents };
    } catch (err) {
      const failure = describePaystackFailure(err);
      console.error(`[credits] checkout initialization failed — tenant ${tenantId}, ref ${reference}:`, err);
      await creditPurchaseRepository.markFailed(reference);
      await paymentLedgerService.record({
        type: 'CREDIT_PURCHASE_FAILED',
        amountCents: priced.totalCents,
        currency: 'ZAR',
        tenantId,
        paystackReference: reference,
        relatedType: 'CreditPurchase',
        relatedId: purchase.id,
        payload: { stage: 'initialize', kind: failure.kind, summary: failure.summary, raw: failure.raw } as unknown as Prisma.InputJsonValue,
      });
      throw toPaymentHttpError(failure, 'Something went wrong while starting this purchase. Please try again.');
    }
  },

  // ── CONFIRM: the one place bought credits are granted ─────────────
  confirmWithinTransaction: async (ctx: WebhookContext, paymentRef: string): Promise<{ outcome: CreditConfirmOutcome }> => {
    const { tx } = ctx;
    const found = await creditPurchaseRepository.findByPaymentRef(paymentRef, tx);
    if (!found) return { outcome: 'not_found' };
    await creditPurchaseRepository.lockRow(tx, found.id);
    const purchase = await creditPurchaseRepository.findByPaymentRef(paymentRef, tx);
    if (!purchase || !CONFIRMABLE_STATUSES.includes(purchase.status)) return { outcome: 'already_handled' };

    const transactionId = transactionIdOf(ctx.data);
    const check = checkAmount(ctx.data, purchase.amountCents, purchase.currency);
    if (!check.ok) {
      await creditPurchaseRepository.markUnderReview(purchase.id, transactionId, tx);
      await recordAmountMismatch(ctx, {
        product: 'CREDITS',
        reference: paymentRef,
        transactionId,
        tenantId: purchase.tenantId,
        eventId: null,
        relatedType: 'CreditPurchase',
        relatedId: purchase.id,
        check,
      });
      return { outcome: 'under_review' };
    }

    const lines = linesOf(purchase);
    const paidAt = paidAtOf(ctx.data);

    // A double payment, as for an SMS bundle: this checkout was abandoned
    // (FAILED) and the same order, started after it, is already PAID: it was
    // replaced, so this late payment grants nothing. A deliberate second
    // purchase of the same order (its own checkout, never FAILED) is always
    // granted.
    if (purchase.status === 'FAILED') {
      const order = orderFromLines(lines);
      const replacement = (await creditPurchaseRepository.findPaidAfter(purchase.tenantId, purchase.purchasedAt, tx)).find((p) =>
        sameOrder(orderFromLines(linesOf(p)), order)
      );
      if (replacement) {
        await creditPurchaseRepository.markUnderReview(purchase.id, transactionId, tx);
        await recordDuplicatePayment(ctx, {
          product: 'CREDITS',
          reference: paymentRef,
          transactionId,
          tenantId: purchase.tenantId,
          eventId: null,
          relatedType: 'CreditPurchase',
          relatedId: purchase.id,
          amountCents: purchase.amountCents,
          currency: purchase.currency,
          ...(paidAt && { occurredAt: paidAt }),
          duplicates: { reference: replacement.paymentRef, relatedId: replacement.id, description: `credits (${describeLines(lines)})` },
        });
        return { outcome: 'duplicate' };
      }
    }

    const now = new Date();
    await creditPurchaseRepository.markPaid(purchase.id, transactionId, now, tx);
    // Round 7b: the fulfilment request (emailed to the admins after commit).
    // With SMS in it, PROCESSING: the SMS lot is held until it is marked
    // replenished; everything else is usable at once.
    const request = await fulfilmentRequestService.createForCreditPurchase(
      ctx,
      purchase,
      lines.map((line) => ({ creditType: line.creditType, quantity: line.credits, guests: line.guests }))
    );
    await creditPurchaseRepository.createLots(tx, purchase, lines, now, { requestId: request.id, holdSms: request.status === 'PROCESSING' });
    await paymentLedgerService.record(
      {
        type: 'CREDIT_PURCHASE_SUCCEEDED',
        amountCents: purchase.amountCents,
        currency: purchase.currency,
        tenantId: purchase.tenantId,
        paystackReference: paymentRef,
        paystackTransactionId: transactionId,
        relatedType: 'CreditPurchase',
        relatedId: purchase.id,
        ...(paidAt && { occurredAt: paidAt }),
        // Read by billing-history-presenter.util.ts.
        payload: {
          lines,
          description: describeLines(lines),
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
    const purchase = await creditPurchaseRepository.findByPaymentRef(paymentRef, tx);
    if (!purchase) return { outcome: 'not_found' };
    if (purchase.status !== 'PENDING') return { outcome: 'already_handled' };
    await creditPurchaseRepository.markFailed(paymentRef, tx);
    await paymentLedgerService.record(
      {
        type: 'CREDIT_PURCHASE_FAILED',
        amountCents: purchase.amountCents,
        currency: purchase.currency,
        tenantId: purchase.tenantId,
        paystackReference: paymentRef,
        relatedType: 'CreditPurchase',
        relatedId: purchase.id,
        payload: ctx.payload,
      },
      tx
    );
    return { outcome: 'failed' };
  },

  // POST /api/credits/purchase/:purchaseId/reconcile: the callback page asks
  // Paystack directly (never trusting the redirect); only a definite
  // success goes through the same confirmation as the webhook.
  reconcile: async (user: Buyer, purchaseId: string): Promise<{ status: PaymentAttemptStatus }> => {
    const tenantId = await assertBuyer(user);
    const purchase = await creditPurchaseRepository.findById(purchaseId);
    if (!purchase || purchase.tenantId !== tenantId) throw new HttpError(404, "We couldn't find that credits payment.");
    if (!CONFIRMABLE_STATUSES.includes(purchase.status) || !purchase.paymentRef) return { status: purchase.status };

    const verified = await verifyOrUnavailable(purchase.paymentRef);
    if (verified.status === 'success') {
      await withPaymentContext('verify', verified.raw, (ctx) => creditPurchaseService.confirmWithinTransaction(ctx, purchase.paymentRef!));
    } else if (VERIFY_NOT_PAID_STATUSES.has(verified.status)) {
      await withPaymentContext('verify', verified.raw, (ctx) => creditPurchaseService.failWithinTransaction(ctx, purchase.paymentRef!));
    } else {
      return { status: purchase.status };
    }
    const after = await creditPurchaseRepository.findById(purchaseId);
    return { status: after?.status ?? purchase.status };
  },

  // ── TAKE BACK: a full refund or a lost chargeback ────────────────────
  // What is left of the purchase's lots is removed; what was used stays
  // used. Under the organisation's credit lock, so no send takes from a lot
  // while it is counted. Idempotent: a purchase already REFUNDED or
  // REVERSED is left as it is.
  takeBackWithinTransaction: async (
    ctx: WebhookContext,
    purchaseId: string,
    status: 'REFUNDED' | 'REVERSED'
  ): Promise<TakeBackResult> => {
    const { tx } = ctx;
    const purchase = await creditPurchaseRepository.findById(purchaseId, tx);
    if (!purchase) return { effect: 'NOTHING_WAS_GRANTED', details: {} };
    await creditPurchaseRepository.lockRow(tx, purchase.id);
    const current = (await creditPurchaseRepository.findById(purchaseId, tx))!;
    if (current.status === 'REFUNDED' || current.status === 'REVERSED') return { effect: 'ALREADY_TAKEN_BACK', details: { status: current.status } };
    const wasPaid = current.status === 'PAID';
    await creditPurchaseRepository.markTakenBack(current.id, status, tx);
    if (!wasPaid) return { effect: 'NOTHING_WAS_GRANTED', details: { previousStatus: current.status } };

    await messageCreditRepository.lockTenantCredits(tx, current.tenantId);
    const lots = await creditPurchaseRepository.findLiveLotsOfPurchase(tx, current.id);
    const used = await messageCreditRepository.sumUsedByLot(tx, lots.map((l) => l.id));
    const now = new Date();
    const removed: Partial<Record<CreditType, number>> = {};
    const alreadyUsed: Partial<Record<CreditType, number>> = {};
    for (const lot of lots) {
      const usedOfLot = Math.min(lot.quantity, Math.max(0, used.get(lot.id) ?? 0));
      const left = lot.quantity - usedOfLot;
      await creditPurchaseRepository.removeLot(tx, lot.id, { removedAt: now, removedQuantity: left, usedAtRemoval: usedOfLot });
      removed[lot.creditType] = (removed[lot.creditType] ?? 0) + left;
      if (usedOfLot > 0) alreadyUsed[lot.creditType] = (alreadyUsed[lot.creditType] ?? 0) + usedOfLot;
    }

    if (Object.keys(alreadyUsed).length) {
      const lines = Object.entries(alreadyUsed).map(([type, n]) => `${type}: ${n} already used`);
      ctx.after(async () => {
        await paymentAlertService.send({
          kind: 'REFUND',
          subject: 'Refunded credits had already been used',
          lines: [
            `This credits purchase was ${status === 'REFUNDED' ? 'refunded' : 'reversed by a chargeback'}. What was left of it has been removed; some had already been used and stays used (nothing was taken below zero).`,
            'Decide whether anything more should be done.',
          ],
          facts: [
            `Reference: ${current.paymentRef ?? 'unknown'}`,
            `Amount: ${formatRand(current.amountCents, current.currency)}`,
            `Tenant: ${current.tenantId}`,
            ...lines,
          ],
        });
      });
    }
    // Round 7b: a request still PROCESSING is CANCELLED (its held SMS was
    // unused, so removed above).
    const cancelled = await fulfilmentRequestService.cancelForCreditPurchase(tx, current.id, now);
    return { effect: 'CREDITS_REMOVED', details: { removed, alreadyUsed, ...(cancelled && { fulfilmentCancelled: true }) } };
  },

  // The hourly stale sweep (payment-maintenance.service.ts).
  findStalePending: creditPurchaseRepository.findStalePending,
  markStaleFailed: async (purchase: { id: string; tenantId: string; paymentRef: string | null; amountCents: number; currency: string }, paystackStatus: string | null) => {
    if (!purchase.paymentRef) return;
    const result = await creditPurchaseRepository.markFailed(purchase.paymentRef);
    if (result.count !== 1) return;
    await paymentLedgerService.record({
      type: 'CREDIT_PURCHASE_FAILED',
      amountCents: purchase.amountCents,
      currency: purchase.currency,
      tenantId: purchase.tenantId,
      paystackReference: purchase.paymentRef,
      relatedType: 'CreditPurchase',
      relatedId: purchase.id,
      payload: { stage: 'expired', paystackStatus } as unknown as Prisma.InputJsonValue,
    });
  },
};
