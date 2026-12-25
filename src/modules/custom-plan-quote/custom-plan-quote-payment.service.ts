import crypto from 'crypto';
import { type CustomPlanQuotePayment, type PaymentAttemptStatus, type Prisma } from '@prisma/client';
import prisma from '../../shared/prisma/prisma.client.js';
import { HttpError } from '../../shared/errors/http-error.js';
import { isFeatureEnabled } from '../../shared/features/feature-flags.js';
import * as paystackClient from '../../shared/payments/paystack.client.js';
import { describePaystackFailure, PaystackApiError } from '../../shared/payments/paystack.client.js';
import {
  toPaymentHttpError,
  ORGANISATION_NOT_FOUND_MESSAGE,
  PAYMENT_IN_PROGRESS,
  PAYMENT_IN_PROGRESS_MESSAGE,
  PAYMENT_PROVIDER_UNAVAILABLE,
  PAYMENT_PROVIDER_UNAVAILABLE_MESSAGE,
} from '../../shared/payments/payment-errors.util.js';
import { checkAmount, paidAtOf, transactionIdOf } from '../../shared/payments/paystack-payload.util.js';
import { lockPaymentScope, reuseCutoff } from '../../shared/payments/pending-checkout.util.js';
import { checkoutCancelUrl } from '../../shared/payments/checkout-cancel.util.js';
import { paymentLedgerService } from '../payment-ledger/payment-ledger.service.js';
import { recordAmountMismatch, recordDuplicatePayment, recordUngrantedPayment } from '../payment-reconciliation/payment-mismatch.util.js';
import { withPaymentContext, PAYMENT_TRANSACTION_OPTIONS } from '../payment-webhook/payment-context.util.js';
import { type WebhookContext } from '../payment-webhook/payment-webhook.types.js';
import { type TakeBackResult } from '../payment-adjustment/payment-adjustment.types.js';
import { CONFIRMABLE_STATUSES } from '../event-pass/event-pass.repository.js';
import { fulfilmentRequestService } from '../fulfilment-request/fulfilment-request.service.js';
import { seatLockoutService } from '../user/seat-lockout.service.js';
import { customTierRepository } from '../custom-tier/custom-tier.repository.js';
import { subscriptionService } from '../subscription/subscription.service.js';
import { addCalendarMonths } from '../subscription-tier-config/credit-period.util.js';
import { isCustomTierCurrent, PLAN_LIMIT_KEYS, PLAN_SWITCH_KEYS, type PlanValues } from '../subscription-tier-config/effective-plan.util.js';
import { ADMIN_AUDIT_ACTIONS } from '../admin-audit/admin-audit.types.js';
import {
  assertCustomer,
  assertOpen,
  customPlanQuoteService,
  customTierEndsAtOf,
  isPastValidUntil,
  quoteRepository,
  recordQuoteChange,
  settleExpiry,
  type QuoteActor,
} from './custom-plan-quote.service.js';
import { CUSTOM_PLAN_QUOTE_CODES as CODES, QUOTE_EVENT_ACTIONS, SUBSCRIPTION_RENEWING_MESSAGE } from './custom-plan-quote.types.js';
import { buildQuoteRefundAlert } from './custom-plan-quote-email.util.js';
import { customPlanInvoicePaymentService } from '../custom-plan-invoice/custom-plan-invoice-payment.service.js';
import { customPlanInvoiceService } from '../custom-plan-invoice/custom-plan-invoice.service.js';
import { customPlanBillingSettingsService } from '../custom-plan-invoice/custom-plan-billing-settings.service.js';

// â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
//  ACCEPT AND PAY (Ticket 22, Round 1)
//
//  POST /api/custom-plan-quotes/:id/accept: a tenant admin of the quote's
//  organisation accepts an open quote (SENT â†’ ACCEPTED, audited) and gets a
//  Paystack one-time checkout for the first month, the quote's monthly
//  price. The once-off plans' flow (once-off.service.ts), for a quote: one
//  pending checkout per quote, reused within 30 minutes (accepting again
//  gives the same link); CUSTOM_PLAN_PAYMENT_INITIATED, then SUCCEEDED or
//  FAILED in the ledger; the webhook, the callback page's reconcile and the
//  hourly stale sweep all confirm through confirmWithinTransaction, under
//  the payment's row lock, then the organisation's, then the quote's, so a
//  webhook sent twice grants once.
//
//  Refused at accept: a quote that isn't open (409 NOT_OPEN, or EXPIRED once
//  its valid-until has passed), and an organisation whose Paystack
//  subscription will renew (409 CUSTOM_PLAN_QUOTE_SUBSCRIPTION_RENEWING, "Your
//  subscription renews automatically. Cancel its renewal first, then accept
//  this quote.": so it isn't billed for two plans; the same rule as
//  assigning a custom tier).
//
//  The payment, and only the payment, makes the plan: a new custom tier
//  with the quote's plan settings, assigned for exactly one calendar month
//  from the moment the payment is confirmed (South African months,
//  credit-period.util.ts's addCalendarMonths), its credit periods anchored
//  there; the quote PAID; the payment recorded against the quote (Round 3's
//  invoices build on it); a fulfilment request (kind CUSTOM_PLAN): with SMS
//  in the plan, PROCESSING, and that first period's plan SMS held until it
//  is marked replenished; everything else applies at once.
//
//  A payment arriving after the quote's valid-until (its checkout started
//  in time) is honoured, and recorded as late (paidAfterExpiry, the ledger,
//  the history). A payment for a quote withdrawn or declined while its
//  checkout was open, or a second payment for a quote already paid, grants
//  nothing: UNDER_REVIEW, and one "Refund needed" email to the admin
//  addresses (ADMIN_EMAIL, ADMIN_CC_EMAILS in CC) names the organisation,
//  the quote, the amount and Paystack's reference.
//
//  A full refund or a lost chargeback (payment-adjustment.service.ts): the
//  payment REFUNDED or REVERSED, its PROCESSING request cancelled, and the
//  custom tier it made ended now if it is still the one in force.
// â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€

const generateReference = (): string => `cpq_${crypto.randomBytes(16).toString('hex')}`;
const VERIFY_NOT_PAID_STATUSES = new Set(['failed', 'abandoned']);
const PRODUCT = 'CUSTOM_PLAN' as const;
const RELATED_TYPE = 'CustomPlanQuotePayment';
const TIER_NAME_MAX = 60;

export type CustomPlanConfirmOutcome = 'confirmed' | 'already_handled' | 'not_found' | 'under_review' | 'duplicate' | 'not_granted';

const paymentRepository = {
  findByRef: (paymentRef: string, db: Prisma.TransactionClient | typeof prisma = prisma) =>
    db.customPlanQuotePayment.findUnique({ where: { paymentRef } }),
  lock: async (tx: Prisma.TransactionClient, id: string): Promise<void> => {
    await tx.$queryRaw`SELECT id FROM "CustomPlanQuotePayment" WHERE id = ${id} FOR UPDATE`;
  },
  markFailed: (paymentRef: string, db: Prisma.TransactionClient | typeof prisma = prisma) =>
    db.customPlanQuotePayment.updateMany({ where: { paymentRef, status: 'PENDING' }, data: { status: 'FAILED' } }),
  markUnderReview: (id: string, paystackTransactionId: string | null, db: Prisma.TransactionClient) =>
    db.customPlanQuotePayment.update({ where: { id }, data: { status: 'UNDER_REVIEW', paystackTransactionId } }),
};

const lockTenant = async (tx: Prisma.TransactionClient, tenantId: string): Promise<void> => {
  await tx.$queryRaw`SELECT id FROM "Tenant" WHERE id = ${tenantId} FOR UPDATE`;
};

const verifyOrUnavailable = async (reference: string) => {
  try {
    return await paystackClient.verifyTransaction(reference);
  } catch (err) {
    if (err instanceof PaystackApiError) {
      console.error(`[custom plan quotes] verify failed â€” ref ${reference}:`, err);
      throw new HttpError(503, PAYMENT_PROVIDER_UNAVAILABLE_MESSAGE, PAYMENT_PROVIDER_UNAVAILABLE);
    }
    throw err;
  }
};

// The quote's plan settings as CustomTier columns: every limit and switch,
// nothing else (the ticket commission stays the base plan's: null).
const tierColumnsOf = (settings: PlanValues): Record<string, number | boolean | null> => {
  const data: Record<string, number | boolean | null> = {};
  for (const key of PLAN_LIMIT_KEYS) data[key] = settings[key] ?? null;
  for (const key of PLAN_SWITCH_KEYS) data[key] = settings[key] === true;
  return data;
};

// An active Paystack subscription that will renew (the custom tier
// assignment's own test).
const hasRenewingSubscription = (tenant: { paystackSubscriptionCode: string | null; subscriptionCancelAtPeriodEnd: boolean }): boolean =>
  !!tenant.paystackSubscriptionCode && !tenant.subscriptionCancelAtPeriodEnd;

const ledgerBase = (payment: CustomPlanQuotePayment) => ({
  amountCents: payment.amountCents,
  currency: payment.currency,
  tenantId: payment.tenantId,
  paystackReference: payment.paymentRef,
  relatedType: RELATED_TYPE,
  relatedId: payment.id,
});

export const customPlanQuotePaymentService = {
  // POST /api/custom-plan-quotes/:id/accept
  accept: async (
    actor: QuoteActor,
    quoteId: string,
    callbackUrl: string,
    now: Date = new Date()
  ): Promise<{ authorizationUrl: string; paymentId: string; reused: boolean; amountCents: number; quote: ReturnType<typeof customPlanQuoteService.tenantView> }> => {
    const found = await quoteRepository.find(quoteId);
    if (!found) throw new HttpError(404, 'Quote not found', CODES.NOT_FOUND);
    assertCustomer(actor, found, 'accept');
    await settleExpiry(quoteId, now);

    const tenant = await prisma.tenant.findUnique({
      where: { id: found.tenantId },
      select: { id: true, email: true, paystackSubscriptionCode: true, subscriptionCancelAtPeriodEnd: true },
    });
    if (!tenant) throw new HttpError(404, ORGANISATION_NOT_FOUND_MESSAGE);
    if (hasRenewingSubscription(tenant)) {
      throw new HttpError(409, SUBSCRIPTION_RENEWING_MESSAGE, CODES.SUBSCRIPTION_RENEWING);
    }

    const reference = generateReference();
    const claim = await prisma.$transaction(async (tx) => {
      await lockPaymentScope(tx, `custom-plan-quote:${quoteId}`);
      await quoteRepository.lock(tx, quoteId);
      const quote = (await tx.customPlanQuote.findUnique({ where: { id: quoteId } }))!;
      assertOpen(quote, 'accepted');
      if (quote.status === 'SENT') {
        await tx.customPlanQuote.update({ where: { id: quoteId }, data: { status: 'ACCEPTED', acceptedAt: now, acceptedById: actor.id } });
        await recordQuoteChange(tx, quote, {
          from: 'SENT',
          to: 'ACCEPTED',
          action: QUOTE_EVENT_ACTIONS.ACCEPTED,
          actorUserId: actor.id,
          audit: ADMIN_AUDIT_ACTIONS.CUSTOM_PLAN_QUOTE_ACCEPTED,
          details: { finalCents: quote.finalCents },
        });
      }
      const pending = await tx.customPlanQuotePayment.findFirst({
        where: { quoteId, status: 'PENDING', purchasedAt: { gte: reuseCutoff(now) } },
        orderBy: { purchasedAt: 'desc' },
      });
      if (pending) return { kind: 'existing' as const, payment: pending, quote };
      const payment = await tx.customPlanQuotePayment.create({
        data: { quoteId, tenantId: quote.tenantId, createdById: actor.id, amountCents: quote.finalCents, paymentRef: reference, purchasedAt: now },
      });
      await paymentLedgerService.record(
        {
          type: 'CUSTOM_PLAN_PAYMENT_INITIATED',
          ...ledgerBase(payment),
          payload: { quoteId, number: quote.number } as unknown as Prisma.InputJsonValue,
        },
        tx
      );
      await recordQuoteChange(tx, quote, {
        from: null,
        to: null,
        action: QUOTE_EVENT_ACTIONS.PAYMENT_STARTED,
        actorUserId: actor.id,
        details: { paymentId: payment.id, reference, amountCents: payment.amountCents },
      });
      return { kind: 'new' as const, payment, quote };
    }, PAYMENT_TRANSACTION_OPTIONS);

    const view = customPlanQuoteService.tenantView((await prisma.customPlanQuote.findUniqueOrThrow({ where: { id: quoteId } })), now);
    if (claim.kind === 'existing') {
      if (!claim.payment.authorizationUrl) throw new HttpError(409, PAYMENT_IN_PROGRESS_MESSAGE, PAYMENT_IN_PROGRESS);
      return { authorizationUrl: claim.payment.authorizationUrl, paymentId: claim.payment.id, reused: true, amountCents: claim.payment.amountCents, quote: view };
    }

    const { payment, quote } = claim;
    try {
      const result = await paystackClient.initializeTransaction({
        email: tenant.email,
        amountCents: payment.amountCents,
        currency: 'ZAR',
        reference,
        callbackUrl,
        channels: ['card', 'eft'],
        metadata: { cancel_action: checkoutCancelUrl(callbackUrl, reference), quote: quote.number },
      });
      await prisma.customPlanQuotePayment.update({ where: { id: payment.id }, data: { authorizationUrl: result.authorizationUrl } });
      return { authorizationUrl: result.authorizationUrl, paymentId: payment.id, reused: false, amountCents: payment.amountCents, quote: view };
    } catch (err) {
      const failure = describePaystackFailure(err);
      console.error(`[custom plan quotes] checkout initialization failed â€” quote ${quote.number}, ref ${reference}:`, err);
      await prisma.$transaction(async (tx) => {
        await paymentRepository.markFailed(reference, tx);
        await paymentLedgerService.record(
          {
            type: 'CUSTOM_PLAN_PAYMENT_FAILED',
            ...ledgerBase(payment),
            payload: { stage: 'initialize', quoteId, kind: failure.kind, summary: failure.summary, raw: failure.raw } as unknown as Prisma.InputJsonValue,
          },
          tx
        );
        await recordQuoteChange(tx, quote, {
          from: null,
          to: null,
          action: QUOTE_EVENT_ACTIONS.PAYMENT_FAILED,
          actorUserId: null,
          details: { paymentId: payment.id, stage: 'initialize', summary: failure.summary },
        });
      });
      throw toPaymentHttpError(failure, 'Something went wrong while starting this payment. Please try again.');
    }
  },

  // â”€â”€ CONFIRM: the one place a quote's plan is made â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
  confirmWithinTransaction: async (ctx: WebhookContext, paymentRef: string, now: Date = new Date()): Promise<{ outcome: CustomPlanConfirmOutcome }> => {
    const { tx } = ctx;
    const found = await paymentRepository.findByRef(paymentRef, tx);
    if (!found) return { outcome: 'not_found' };
    await paymentRepository.lock(tx, found.id);
    const payment = (await paymentRepository.findByRef(paymentRef, tx))!;
    if (!CONFIRMABLE_STATUSES.includes(payment.status)) return { outcome: 'already_handled' };

    const transactionId = transactionIdOf(ctx.data);
    const paidAt = paidAtOf(ctx.data);
    const base = { product: PRODUCT, reference: paymentRef, transactionId, tenantId: payment.tenantId, relatedType: RELATED_TYPE, relatedId: payment.id };
    const refundFacts = { tenantId: payment.tenantId, amountCents: payment.amountCents, reference: paymentRef };

    // The organisation's plan changes only under its row lock; the quote's
    // state under its own.
    await lockTenant(tx, payment.tenantId);
    await quoteRepository.lock(tx, payment.quoteId);
    const quote = (await tx.customPlanQuote.findUniqueOrThrow({ where: { id: payment.quoteId }, include: { tenant: { select: { name: true } } } }));
    const notGranted = async (reason: string) =>
      recordQuoteChange(tx, quote, { from: null, to: null, action: QUOTE_EVENT_ACTIONS.PAYMENT_NOT_GRANTED, actorUserId: null, details: { paymentId: payment.id, reference: paymentRef, reason } });

    const check = checkAmount(ctx.data, payment.amountCents, payment.currency);
    if (!check.ok) {
      await paymentRepository.markUnderReview(payment.id, transactionId, tx);
      await recordAmountMismatch(ctx, { ...base, eventId: null, check });
      await notGranted('AMOUNT_MISMATCH');
      return { outcome: 'under_review' };
    }

    // Round 3: a monthly invoice's payment (custom-plan-invoice-payment
    // .service.ts): extends or restores the quote's custom tier.
    if (payment.invoiceId) {
      return customPlanInvoicePaymentService.confirmWithinTransaction(ctx, { payment, quote, transactionId, paidAt, now });
    }

    if (quote.status === 'PAID') {
      await paymentRepository.markUnderReview(payment.id, transactionId, tx);
      const earlier = await tx.customPlanQuotePayment.findFirst({ where: { quoteId: quote.id, status: 'PAID' } });
      await recordDuplicatePayment(ctx, {
        ...base,
        eventId: null,
        amountCents: payment.amountCents,
        currency: payment.currency,
        ...(paidAt && { occurredAt: paidAt }),
        duplicates: { reference: earlier?.paymentRef ?? null, relatedId: earlier?.id ?? null, description: `custom plan quote ${quote.number}` },
        alert: buildQuoteRefundAlert({ ...refundFacts, why: 'ALREADY_PAID', organisationName: quote.tenant.name, number: quote.number, earlierReference: earlier?.paymentRef ?? null }),
      });
      await notGranted('ALREADY_PAID');
      return { outcome: 'duplicate' };
    }
    if (quote.status === 'WITHDRAWN' || quote.status === 'DECLINED') {
      await paymentRepository.markUnderReview(payment.id, transactionId, tx);
      await recordUngrantedPayment(ctx, {
        ...base,
        amountCents: payment.amountCents,
        currency: payment.currency,
        ...(paidAt && { occurredAt: paidAt }),
        reason: `Custom plan quote ${quote.number} was ${quote.status.toLowerCase()} before this payment arrived, so nothing was granted. Refund it.`,
        alert: buildQuoteRefundAlert({ ...refundFacts, why: quote.status, organisationName: quote.tenant.name, number: quote.number }),
      });
      await notGranted(quote.status);
      return { outcome: 'not_granted' };
    }

    // SENT, ACCEPTED or EXPIRED: honoured. One whose valid-until has passed
    // is settled as EXPIRED first, so its history reads in order.
    let fromStatus = quote.status;
    if (isPastValidUntil(quote, now)) {
      await tx.customPlanQuote.update({ where: { id: quote.id }, data: { status: 'EXPIRED', expiredAt: now } });
      await recordQuoteChange(tx, quote, { from: quote.status, to: 'EXPIRED', action: QUOTE_EVENT_ACTIONS.EXPIRED, actorUserId: null, details: { validUntil: quote.validUntil } });
      fromStatus = 'EXPIRED';
    }
    const late = fromStatus === 'EXPIRED';

    const tenant = await tx.tenant.findUniqueOrThrow({
      where: { id: payment.tenantId },
      select: { email: true, customTierId: true, customTierEndsAt: true, customTierGraceEndsAt: true, paystackSubscriptionCode: true, subscriptionCancelAtPeriodEnd: true },
    });
    const settings = quote.planSettings as unknown as PlanValues;
    const periodEnd = addCalendarMonths(now, 1);
    const tier = await tx.customTier.create({
      data: {
        name: `Custom plan ${quote.number}`.slice(0, TIER_NAME_MAX),
        description: `${quote.tenant.name}'s custom plan, from quote ${quote.number}.`.slice(0, 300),
        ...tierColumnsOf(settings),
      } as Prisma.CustomTierCreateInput,
    });
    // Round 3: a billed custom plan has a grace period after its end date.
    const graceEndsAt = await customPlanBillingSettingsService.graceEndFor(periodEnd, tx);
    await customTierRepository.assign(payment.tenantId, { customTierId: tier.id, endsAt: periodEnd, now, resetBilling: false, newAssignment: true, graceEndsAt }, tx);
    await tx.customPlanQuote.update({ where: { id: quote.id }, data: { status: 'PAID', paidAt: now, customTierId: tier.id } });
    const paid = await tx.customPlanQuotePayment.update({
      where: { id: payment.id },
      data: { status: 'PAID', paystackTransactionId: transactionId, confirmedAt: now, periodStart: now, periodEnd, paidAfterExpiry: late, customTierId: tier.id },
    });

    // Round 3: the first month's invoice, issued as PAID; an open invoice
    // for a custom plan this one replaces is voided.
    const voidedInvoices = await customPlanInvoiceService.voidReplaced(tx, payment.tenantId, tier.id, quote.number, now);
    const firstInvoice = await customPlanInvoiceService.issueFirstMonthPaid(tx, {
      payment: paid,
      quote,
      tenant: { name: quote.tenant.name, email: tenant.email },
      customTierId: tier.id,
      periodStart: now,
      periodEnd,
      now,
    });

    await fulfilmentRequestService.createForCustomPlan(ctx, paid, {
      quoteNumber: quote.number,
      customTierId: tier.id,
      periodStart: now,
      periodEnd,
      smsEnabled: settings.smsEnabled === true && isFeatureEnabled('sms'),
      smsAllowance: settings.maxSmsPerMonth ?? null,
    });
    await paymentLedgerService.record(
      {
        type: 'CUSTOM_PLAN_PAYMENT_SUCCEEDED',
        ...ledgerBase(paid),
        paystackTransactionId: transactionId,
        ...(paidAt && { occurredAt: paidAt }),
        payload: {
          quoteId: quote.id,
          number: quote.number,
          customTierId: tier.id,
          periodStart: now.toISOString(),
          periodEnd: periodEnd.toISOString(),
          invoiceNumber: firstInvoice.number,
          paidAfterExpiry: late,
          ...(payment.status === 'FAILED' && { confirmedAfterFailure: true }),
          provider: ctx.payload,
        } as unknown as Prisma.InputJsonValue,
      },
      tx
    );
    await recordQuoteChange(tx, quote, {
      from: fromStatus,
      to: 'PAID',
      action: QUOTE_EVENT_ACTIONS.PAID,
      // Whoever started the payment (the history and the audit log).
      actorUserId: payment.createdById,
      audit: ADMIN_AUDIT_ACTIONS.CUSTOM_PLAN_QUOTE_PAID,
      details: {
        via: 'payment',
        paymentId: payment.id,
        reference: paymentRef,
        amountCents: payment.amountCents,
        customTierId: tier.id,
        periodStart: now,
        periodEnd,
        graceEndsAt,
        invoiceId: firstInvoice.id,
        invoiceNumber: firstInvoice.number,
        ...(voidedInvoices.length && { voidedInvoices }),
        paidAfterExpiry: late,
        previousCustomTier: { customTierId: tenant.customTierId, endsAt: tenant.customTierEndsAt, current: isCustomTierCurrent(tenant, now) },
        // Accepting refuses a renewing subscription; one started since is
        // noted for the super admin, never cancelled here.
        renewingSubscriptionAtPayment: hasRenewingSubscription(tenant),
      },
    });
    // The new plan may have fewer seats (Ticket 14, Round 4). Round 3: the
    // first month's receipt, its PAID invoice attached.
    ctx.after(async () => {
      await seatLockoutService.applySeatDropSafely(payment.tenantId);
      await customPlanInvoicePaymentService.emailReceipt(firstInvoice.id, periodEnd, false);
    });
    return { outcome: 'confirmed' };
  },

  // charge.failed: only a PENDING payment becomes FAILED.
  failWithinTransaction: async (ctx: WebhookContext, paymentRef: string): Promise<{ outcome: 'failed' | 'already_handled' | 'not_found' }> => {
    const { tx } = ctx;
    const payment = await paymentRepository.findByRef(paymentRef, tx);
    if (!payment) return { outcome: 'not_found' };
    if (payment.status !== 'PENDING') return { outcome: 'already_handled' };
    await paymentRepository.markFailed(paymentRef, tx);
    await paymentLedgerService.record({ type: 'CUSTOM_PLAN_PAYMENT_FAILED', ...ledgerBase(payment), payload: ctx.payload }, tx);
    const quote = await tx.customPlanQuote.findUniqueOrThrow({ where: { id: payment.quoteId } });
    await recordQuoteChange(tx, quote, { from: null, to: null, action: QUOTE_EVENT_ACTIONS.PAYMENT_FAILED, actorUserId: null, details: { paymentId: payment.id, stage: 'charge' } });
    return { outcome: 'failed' };
  },

  // POST /api/custom-plan-quotes/payments/:paymentId/reconcile: the callback
  // page asks Paystack; only a definite success goes through the same
  // confirmation as the webhook. customTierEndsAt: when the plan this
  // payment applied runs to, null until it is applied (and for a payment
  // that applied nothing: under review, failed, refunded).
  // Round 3: an invoice's payment also answers invoiceId and invoiceStatus.
  reconcile: async (
    actor: QuoteActor,
    paymentId: string
  ): Promise<{ status: PaymentAttemptStatus; quoteStatus: string; customTierEndsAt: Date | null; invoiceId?: string; invoiceStatus?: string | null }> => {
    const payment = await prisma.customPlanQuotePayment.findUnique({ where: { id: paymentId } });
    if (!payment) throw new HttpError(404, "We couldn't find that payment.");
    assertCustomer(actor, payment, 'pay for');
    await customPlanQuotePaymentService.settleWithPaystack(payment);
    return customPlanQuotePaymentService.reconcileAnswer(paymentId);
  },

  // What a callback page shows about one payment once it has been settled.
  reconcileAnswer: async (paymentId: string) => {
    const after = await prisma.customPlanQuotePayment.findUniqueOrThrow({ where: { id: paymentId }, include: { quote: true, invoice: { select: { status: true } } } });
    const applied = after.status === 'PAID' && !!after.customTierId && after.quote.customTierId === after.customTierId;
    return {
      status: after.status,
      quoteStatus: after.quote.status,
      customTierEndsAt: applied ? await customTierEndsAtOf(after.quote) : null,
      ...(after.invoiceId && { invoiceId: after.invoiceId, invoiceStatus: after.invoice?.status ?? null }),
    };
  },

  // Asks Paystack about a payment still open, and settles it as the webhook
  // would: only a definite success confirms.
  settleWithPaystack: async (payment: CustomPlanQuotePayment): Promise<void> => {
    if (!CONFIRMABLE_STATUSES.includes(payment.status) || !payment.paymentRef) return;
    const verified = await verifyOrUnavailable(payment.paymentRef);
    if (verified.status === 'success') {
      await withPaymentContext('verify', verified.raw, (ctx) => customPlanQuotePaymentService.confirmWithinTransaction(ctx, payment.paymentRef!));
    } else if (VERIFY_NOT_PAID_STATUSES.has(verified.status)) {
      await withPaymentContext('verify', verified.raw, (ctx) => customPlanQuotePaymentService.failWithinTransaction(ctx, payment.paymentRef!));
    }
  },

  // â”€â”€ TAKE BACK: a full refund or a lost chargeback â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
  // Idempotent. The custom tier this payment made ends now if it is still
  // the organisation's current one (back on its billing's plan, as when a
  // super admin takes a tenant off a custom tier); its fulfilment request,
  // if still PROCESSING, is cancelled. The seat drop rule after commit.
  takeBackWithinTransaction: async (ctx: WebhookContext, paymentId: string, status: 'REFUNDED' | 'REVERSED', now: Date = new Date()): Promise<TakeBackResult> => {
    const { tx } = ctx;
    const found = await tx.customPlanQuotePayment.findUnique({ where: { id: paymentId } });
    if (!found) return { effect: 'NOTHING_WAS_GRANTED', details: {} };
    await paymentRepository.lock(tx, paymentId);
    const payment = (await tx.customPlanQuotePayment.findUnique({ where: { id: paymentId } }))!;
    if (payment.status === 'REFUNDED' || payment.status === 'REVERSED') return { effect: 'ALREADY_TAKEN_BACK', details: { status: payment.status } };
    const wasPaid = payment.status === 'PAID';
    await tx.customPlanQuotePayment.update({ where: { id: paymentId }, data: { status } });
    const quote = await tx.customPlanQuote.findUniqueOrThrow({ where: { id: payment.quoteId } });
    if (!wasPaid) {
      await recordQuoteChange(tx, quote, { from: null, to: null, action: QUOTE_EVENT_ACTIONS.PAYMENT_TAKEN_BACK, actorUserId: null, details: { paymentId, status, granted: false } });
      return { effect: 'NOTHING_WAS_GRANTED', details: { previousStatus: payment.status } };
    }

    const cancelled = await fulfilmentRequestService.cancelForCustomPlanPayment(tx, paymentId, now);
    // Round 3: a monthly invoice's payment takes back its month only.
    if (payment.invoiceId) {
      const taken = await customPlanInvoicePaymentService.takeBackWithinTransaction(ctx, payment, now);
      await recordQuoteChange(tx, quote, {
        from: null,
        to: null,
        action: QUOTE_EVENT_ACTIONS.PAYMENT_TAKEN_BACK,
        actorUserId: null,
        details: { paymentId, status, granted: true, invoiceId: payment.invoiceId, effect: taken.effect, ...taken.details, fulfilmentCancelled: cancelled > 0 },
      });
      return { effect: taken.effect, details: { quoteId: quote.id, number: quote.number, ...taken.details, ...(cancelled > 0 && { fulfilmentCancelled: true }) } };
    }
    await lockTenant(tx, payment.tenantId);
    const tenant = await tx.tenant.findUniqueOrThrow({ where: { id: payment.tenantId }, select: { customTierId: true, customTierEndsAt: true } });
    const current = !!payment.customTierId && tenant.customTierId === payment.customTierId && isCustomTierCurrent(tenant, now);
    if (current) {
      await customTierRepository.unassign(payment.tenantId, tx);
      await subscriptionService.settleIfEnded(payment.tenantId, 'CUSTOM_TIER_REMOVED', now, tx);
      ctx.after(async () => {
        await seatLockoutService.applySeatDropSafely(payment.tenantId);
      });
    }
    await recordQuoteChange(tx, quote, {
      from: null,
      to: null,
      action: QUOTE_EVENT_ACTIONS.PAYMENT_TAKEN_BACK,
      actorUserId: null,
      details: { paymentId, status, granted: true, customTierId: payment.customTierId, planEnded: current, fulfilmentCancelled: cancelled > 0 },
    });
    return {
      effect: current ? 'CUSTOM_PLAN_ENDED' : 'CUSTOM_PLAN_NOT_CURRENT',
      details: { quoteId: quote.id, number: quote.number, customTierId: payment.customTierId, ...(cancelled > 0 && { fulfilmentCancelled: true }) },
    };
  },

  // â”€â”€ The hourly stale sweep (payment-maintenance.service.ts) â”€â”€
  findStalePending: (before: Date, tenantIds?: string[]) =>
    prisma.customPlanQuotePayment.findMany({ where: { status: 'PENDING', purchasedAt: { lt: before }, ...(tenantIds && { tenantId: { in: tenantIds } }) } }),

  markStaleFailed: async (payment: CustomPlanQuotePayment, paystackStatus: string | null): Promise<void> => {
    if (!payment.paymentRef) return;
    await prisma.$transaction(async (tx) => {
      if ((await paymentRepository.markFailed(payment.paymentRef!, tx)).count !== 1) return;
      await paymentLedgerService.record(
        { type: 'CUSTOM_PLAN_PAYMENT_FAILED', ...ledgerBase(payment), payload: { stage: 'expired', paystackStatus } as unknown as Prisma.InputJsonValue },
        tx
      );
      const quote = await tx.customPlanQuote.findUniqueOrThrow({ where: { id: payment.quoteId } });
      await recordQuoteChange(tx, quote, { from: null, to: null, action: QUOTE_EVENT_ACTIONS.PAYMENT_FAILED, actorUserId: null, details: { paymentId: payment.id, stage: 'expired', paystackStatus } });
    });
  },

  // A refund or chargeback names this payment (payment-adjustment.repository.ts).
  findByPaymentKeys: (keys: { reference: string | null; transactionId: string | null }, db: Prisma.TransactionClient | typeof prisma = prisma) => {
    const or: Prisma.CustomPlanQuotePaymentWhereInput[] = [];
    if (keys.reference) or.push({ paymentRef: keys.reference });
    if (keys.transactionId) or.push({ paystackTransactionId: keys.transactionId });
    return or.length ? db.customPlanQuotePayment.findFirst({ where: { OR: or } }) : Promise.resolve(null);
  },
};
