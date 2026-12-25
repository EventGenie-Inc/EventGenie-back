import { type CustomPlanQuotePayment, type Prisma } from '@prisma/client';
import prisma from '../../shared/prisma/prisma.client.js';
import { isFeatureEnabled } from '../../shared/features/feature-flags.js';
import { sendEmail } from '../../shared/messaging/email.engine.js';
import { paymentLedgerService } from '../payment-ledger/payment-ledger.service.js';
import { recordDuplicatePayment, recordUngrantedPayment } from '../payment-reconciliation/payment-mismatch.util.js';
import { type WebhookContext } from '../payment-webhook/payment-webhook.types.js';
import { type TakeBackResult } from '../payment-adjustment/payment-adjustment.types.js';
import { adminAuditService } from '../admin-audit/admin-audit.service.js';
import { ADMIN_AUDIT_ACTIONS } from '../admin-audit/admin-audit.types.js';
import { fulfilmentRequestService } from '../fulfilment-request/fulfilment-request.service.js';
import { seatLockoutService } from '../user/seat-lockout.service.js';
import { customTierRepository } from '../custom-tier/custom-tier.repository.js';
import { addCalendarMonths } from '../subscription-tier-config/credit-period.util.js';
import { customPlanBillingStage, isCustomTierCurrent } from '../subscription-tier-config/effective-plan.util.js';
import { recordQuoteChange } from '../custom-plan-quote/custom-plan-quote.service.js';
import { QUOTE_EVENT_ACTIONS } from '../custom-plan-quote/custom-plan-quote.types.js';
import { customPlanBillingSettingsService } from './custom-plan-billing-settings.service.js';
import { invoiceDocument, renderInvoicePdf } from './custom-plan-invoice-document.util.js';
import { buildInvoiceRefundAlert, buildReceiptEmail } from './custom-plan-invoice-email.util.js';
import { invoiceRepository, tenantAdminEmails } from './custom-plan-invoice.service.js';
import { BILLING_SYSTEM_ACTOR, type InvoiceCustomer } from './custom-plan-invoice.types.js';

// ─────────────────────────────────────────
//  PAYING A MONTHLY INVOICE (Ticket 22, Round 3)
//
//  A payment with an invoiceId is confirmed here, from the quote payments'
//  one confirmation (custom-plan-quote-payment.service.ts's
//  confirmWithinTransaction: the webhook, the callback's reconcile, the
//  stale sweep), after its row lock, the organisation's and the quote's,
//  and its amount check. Then, under the invoice's row lock:
//
//   - the invoice already PAID (another payment): a duplicate. VOID: not
//     granted. For a custom plan the organisation is no longer on (a new
//     quote replaced it): not granted. Each UNDER_REVIEW with one "Refund
//     needed" email to the admin addresses (ADMIN_EMAIL, ADMIN_CC_EMAILS in
//     CC), as Round 1's quotes.
//   - the plan still in force (paid up, or in its grace period): the SAME
//     custom tier is extended to the end of the invoiced period (one
//     calendar month from its end date, if that's later than the invoice
//     says). No new tier, the credit periods unchanged (a renewal makes no
//     fulfilment request, as a subscription's).
//   - fallen back (past its grace end): the same custom tier restored, its
//     settings unchanged, for one calendar month from the payment; the
//     credit periods start again there (a new assignment, as Round 1's
//     first month), with a CUSTOM_PLAN fulfilment request (SMS held until
//     replenished).
//  Either way the grace end becomes the new end date plus the grace days,
//  the invoice PAID, the payment PAID with the month it bought; audited
//  (CUSTOM_PLAN_INVOICE_PAID) and in the quote's history; after commit the
//  seat drop rule and a receipt (the PAID invoice attached) to the billing
//  contact and the tenant admins.
// ─────────────────────────────────────────

const PRODUCT = 'CUSTOM_PLAN' as const;
const RELATED_TYPE = 'CustomPlanQuotePayment';

export type InvoiceConfirmOutcome = 'confirmed' | 'duplicate' | 'not_granted';

const uniqueEmails = (emails: (string | null | undefined)[]): string[] => [
  ...new Set(emails.filter((e): e is string => !!e && !!e.trim()).map((e) => e.trim().toLowerCase())),
];

export const customPlanInvoicePaymentService = {
  confirmWithinTransaction: async (
    ctx: WebhookContext,
    input: {
      payment: CustomPlanQuotePayment;
      quote: { id: string; number: string; tenantId: string };
      transactionId: string | null;
      paidAt: Date | undefined;
      now: Date;
    }
  ): Promise<{ outcome: InvoiceConfirmOutcome }> => {
    const { tx } = ctx;
    const { payment, quote, transactionId, paidAt, now } = input;
    await invoiceRepository.lock(tx, payment.invoiceId!);
    const invoice = (await invoiceRepository.find(payment.invoiceId!, tx))!;
    const tenant = await tx.tenant.findUniqueOrThrow({
      where: { id: payment.tenantId },
      select: {
        name: true,
        customTierId: true,
        customTierEndsAt: true,
        customTierGraceEndsAt: true,
        paystackSubscriptionCode: true,
        subscriptionCancelAtPeriodEnd: true,
      },
    });
    const base = { product: PRODUCT, reference: payment.paymentRef, transactionId, tenantId: payment.tenantId, relatedType: RELATED_TYPE, relatedId: payment.id };
    const refundFacts = { tenantId: payment.tenantId, amountCents: payment.amountCents, reference: payment.paymentRef ?? '', organisationName: tenant.name, number: invoice.number };
    const markUnderReview = () => tx.customPlanQuotePayment.update({ where: { id: payment.id }, data: { status: 'UNDER_REVIEW', paystackTransactionId: transactionId } });
    const notGranted = (reason: string) =>
      recordQuoteChange(tx, quote, {
        from: null,
        to: null,
        action: QUOTE_EVENT_ACTIONS.PAYMENT_NOT_GRANTED,
        actorUserId: null,
        details: { paymentId: payment.id, reference: payment.paymentRef, invoiceId: invoice.id, invoiceNumber: invoice.number, reason },
      });

    if (invoice.status === 'PAID') {
      await markUnderReview();
      const earlier = invoice.paymentId ? await tx.customPlanQuotePayment.findUnique({ where: { id: invoice.paymentId } }) : null;
      await recordDuplicatePayment(ctx, {
        ...base,
        eventId: null,
        amountCents: payment.amountCents,
        currency: payment.currency,
        ...(paidAt && { occurredAt: paidAt }),
        duplicates: { reference: earlier?.paymentRef ?? null, relatedId: earlier?.id ?? null, description: `invoice ${invoice.number}` },
        alert: buildInvoiceRefundAlert({ ...refundFacts, why: 'ALREADY_PAID', earlierReference: earlier?.paymentRef ?? null }),
      });
      await notGranted('ALREADY_PAID');
      return { outcome: 'duplicate' };
    }
    const ungranted = async (why: 'VOID' | 'PLAN_CHANGED', reason: string) => {
      await markUnderReview();
      await recordUngrantedPayment(ctx, {
        ...base,
        amountCents: payment.amountCents,
        currency: payment.currency,
        ...(paidAt && { occurredAt: paidAt }),
        reason,
        alert: buildInvoiceRefundAlert({ ...refundFacts, why }),
      });
      await notGranted(why);
      return { outcome: 'not_granted' as const };
    };
    if (invoice.status === 'VOID') {
      return ungranted('VOID', `Invoice ${invoice.number} was void before this payment arrived, so nothing was granted. Refund it.`);
    }
    if (tenant.customTierId !== invoice.customTierId) {
      return ungranted('PLAN_CHANGED', `Invoice ${invoice.number} is for a custom plan the organisation is no longer on, so nothing was granted. Refund it.`);
    }

    // Extended (still in force) or restored (fallen back).
    const previous = { endsAt: tenant.customTierEndsAt, graceEndsAt: tenant.customTierGraceEndsAt, stage: customPlanBillingStage(tenant, now) };
    const extend = isCustomTierCurrent(tenant, now) && !!tenant.customTierEndsAt;
    const periodStart = extend ? tenant.customTierEndsAt! : now;
    const periodEnd = extend
      ? invoice.periodEnd > tenant.customTierEndsAt!
        ? invoice.periodEnd
        : addCalendarMonths(tenant.customTierEndsAt!, 1)
      : addCalendarMonths(now, 1);
    const graceEndsAt = await customPlanBillingSettingsService.graceEndFor(periodEnd, tx);
    await customTierRepository.assign(
      payment.tenantId,
      { customTierId: invoice.customTierId, endsAt: periodEnd, now, resetBilling: false, newAssignment: !extend, graceEndsAt },
      tx
    );
    await tx.customPlanInvoice.update({ where: { id: invoice.id }, data: { status: 'PAID', paidAt: now, paymentId: payment.id } });
    const paid = await tx.customPlanQuotePayment.update({
      where: { id: payment.id },
      data: { status: 'PAID', paystackTransactionId: transactionId, confirmedAt: now, periodStart, periodEnd, customTierId: invoice.customTierId },
    });

    if (!extend) {
      // A restore starts the credit periods again: that period's plan SMS is
      // new, so it is held until replenished, as a first month's.
      const tier = await customTierRepository.findById(invoice.customTierId, tx);
      await fulfilmentRequestService.createForCustomPlan(ctx, paid, {
        quoteNumber: quote.number,
        customTierId: invoice.customTierId,
        periodStart,
        periodEnd,
        smsEnabled: tier?.smsEnabled === true && isFeatureEnabled('sms'),
        smsAllowance: tier?.maxSmsPerMonth ?? null,
      });
    }
    await paymentLedgerService.record(
      {
        type: 'CUSTOM_PLAN_PAYMENT_SUCCEEDED',
        amountCents: paid.amountCents,
        currency: paid.currency,
        tenantId: paid.tenantId,
        paystackReference: paid.paymentRef,
        relatedType: RELATED_TYPE,
        relatedId: paid.id,
        paystackTransactionId: transactionId,
        ...(paidAt && { occurredAt: paidAt }),
        payload: {
          quoteId: quote.id,
          number: quote.number,
          invoiceId: invoice.id,
          invoiceNumber: invoice.number,
          customTierId: invoice.customTierId,
          periodStart: periodStart.toISOString(),
          periodEnd: periodEnd.toISOString(),
          restored: !extend,
          ...(payment.status === 'FAILED' && { confirmedAfterFailure: true }),
          provider: ctx.payload,
        } as unknown as Prisma.InputJsonValue,
      },
      tx
    );
    const details = {
      invoiceId: invoice.id,
      invoiceNumber: invoice.number,
      paymentId: payment.id,
      reference: payment.paymentRef,
      amountCents: payment.amountCents,
      customTierId: invoice.customTierId,
      periodStart,
      periodEnd,
      graceEndsAt,
      restored: !extend,
      previous,
      viaPayLink: payment.createdById === null,
      renewingSubscriptionAtPayment: !!tenant.paystackSubscriptionCode && !tenant.subscriptionCancelAtPeriodEnd,
    };
    await recordQuoteChange(tx, quote, { from: null, to: null, action: QUOTE_EVENT_ACTIONS.INVOICE_PAID, actorUserId: payment.createdById, details });
    await adminAuditService.record(
      { actorUserId: payment.createdById ?? BILLING_SYSTEM_ACTOR, tenantId: payment.tenantId, action: ADMIN_AUDIT_ACTIONS.CUSTOM_PLAN_INVOICE_PAID, details: { quoteId: quote.id, number: quote.number, ...details } },
      tx
    );
    ctx.after(async () => {
      // Levy, 25 Dec: the members a fallback locked come back, up to the
      // plan's seats, oldest first.
      await seatLockoutService.reinstateFallbackLockedSafely(payment.tenantId, {
        actorUserId: payment.createdById,
        invoiceId: invoice.id,
        invoiceNumber: invoice.number,
      });
      await seatLockoutService.applySeatDropSafely(payment.tenantId);
      await customPlanInvoicePaymentService.emailReceipt(invoice.id, periodEnd, !extend);
    });
    return { outcome: 'confirmed' };
  },

  // A full refund or lost chargeback of an invoice's payment (from the quote
  // payments' take back, after the payment is marked and its PROCESSING
  // fulfilment request cancelled): the month it paid for is taken back when
  // it is the latest one paid (the plan's end date is this payment's period
  // end): the end date moves back to the month's start, or to now if that
  // has passed, with no grace. A later month already paid keeps the plan.
  takeBackWithinTransaction: async (
    ctx: WebhookContext,
    payment: CustomPlanQuotePayment,
    now: Date
  ): Promise<{ effect: TakeBackResult['effect']; details: Record<string, unknown> }> => {
    const { tx } = ctx;
    await tx.$queryRaw`SELECT id FROM "Tenant" WHERE id = ${payment.tenantId} FOR UPDATE`;
    const tenant = await tx.tenant.findUniqueOrThrow({ where: { id: payment.tenantId }, select: { customTierId: true, customTierEndsAt: true, customTierGraceEndsAt: true } });
    const latest =
      !!payment.customTierId &&
      tenant.customTierId === payment.customTierId &&
      !!payment.periodEnd &&
      tenant.customTierEndsAt?.getTime() === payment.periodEnd.getTime();
    if (!latest) return { effect: 'CUSTOM_PLAN_NOT_CURRENT', details: { invoiceId: payment.invoiceId } };
    const newEnd = payment.periodStart && payment.periodStart > now ? payment.periodStart : now;
    await tx.tenant.update({ where: { id: payment.tenantId }, data: { customTierEndsAt: newEnd, customTierGraceEndsAt: newEnd, customTierEndingNoticeSentAt: null } });
    ctx.after(async () => {
      await seatLockoutService.applySeatDropSafely(payment.tenantId);
    });
    return { effect: 'CUSTOM_PLAN_MONTH_TAKEN_BACK', details: { invoiceId: payment.invoiceId, endsAt: newEnd, previousEndsAt: tenant.customTierEndsAt } };
  },

  // The receipt (after commit; never throws): the PAID invoice attached, to
  // the billing contact and each tenant admin. How many went.
  emailReceipt: async (invoiceId: string, planRunsTo: Date, restored: boolean): Promise<number> => {
    try {
      const invoice = await prisma.customPlanInvoice.findUniqueOrThrow({ where: { id: invoiceId }, include: { tenant: { select: { name: true } } } });
      const customer = invoice.customer as unknown as InvoiceCustomer;
      const pdf = await renderInvoicePdf(invoiceDocument(invoice, null));
      let sent = 0;
      for (const to of uniqueEmails([customer.contactEmail, ...(await tenantAdminEmails(invoice.tenantId))])) {
        const result = await sendEmail(
          buildReceiptEmail({
            to,
            organisationName: invoice.tenant.name,
            number: invoice.number,
            amountCents: invoice.amountCents,
            paidAt: invoice.paidAt ?? new Date(),
            planRunsTo,
            restored,
            pdf,
          })
        );
        if (result.ok) sent++;
        else console.error(`[custom plan invoices] the receipt for ${invoice.number} to one recipient failed: ${result.reason}`);
      }
      return sent;
    } catch (err) {
      console.error(`[custom plan invoices] the receipt for invoice ${invoiceId} failed:`, err instanceof Error ? err.message : err);
      return 0;
    }
  },
};
