import crypto from 'crypto';
import { type CustomPlanInvoice, type CustomPlanInvoiceStatus, type CustomPlanQuotePayment, type PlatformRole, type Prisma } from '@prisma/client';
import prisma from '../../shared/prisma/prisma.client.js';
import { HttpError } from '../../shared/errors/http-error.js';
import { sendEmail } from '../../shared/messaging/email.engine.js';
import { frontendUrl } from '../../shared/utils/frontend-url.util.js';
import { isUniqueViolationOfIndex } from '../../shared/utils/prisma-error.util.js';
import { formatDocumentNumber, nextDocumentNumber } from '../../shared/utils/document-number.util.js';
import * as paystackClient from '../../shared/payments/paystack.client.js';
import { describePaystackFailure } from '../../shared/payments/paystack.client.js';
import { toPaymentHttpError, PAYMENT_IN_PROGRESS, PAYMENT_IN_PROGRESS_MESSAGE } from '../../shared/payments/payment-errors.util.js';
import { lockPaymentScope, reuseCutoff } from '../../shared/payments/pending-checkout.util.js';
import { checkoutCancelUrl } from '../../shared/payments/checkout-cancel.util.js';
import { PAYMENT_TRANSACTION_OPTIONS } from '../payment-webhook/payment-context.util.js';
import { paymentLedgerService } from '../payment-ledger/payment-ledger.service.js';
import { adminAuditService } from '../admin-audit/admin-audit.service.js';
import { ADMIN_AUDIT_ACTIONS } from '../admin-audit/admin-audit.types.js';
import { addCalendarMonths } from '../subscription-tier-config/credit-period.util.js';
import { customPlanBillingStage, type CustomPlanBillingStage } from '../subscription-tier-config/effective-plan.util.js';
import { recordQuoteChange } from '../custom-plan-quote/custom-plan-quote.service.js';
import { QUOTE_EVENT_ACTIONS, QUOTE_MAX_CENTS, QUOTE_MIN_CENTS, REASON_MAX_LENGTH } from '../custom-plan-quote/custom-plan-quote.types.js';
import { customPlanBillingSettingsService } from './custom-plan-billing-settings.service.js';
import { invoiceDocument, renderInvoiceHtml, renderInvoicePdf } from './custom-plan-invoice-document.util.js';
import { buildInvoiceEmail, invoicePayUrl, invoiceViewUrl } from './custom-plan-invoice-email.util.js';
import {
  BILLING_SYSTEM_ACTOR,
  CUSTOM_PLAN_INVOICE_CODES as CODES,
  INVOICE_NUMBER_PREFIX,
  INVOICE_NUMBER_SCOPE,
  INVOICE_SUBSCRIPTION_RENEWING_MESSAGE,
  NOT_PAYABLE_MESSAGE,
  type InvoiceCustomer,
  type InvoiceItem,
  type SendInvoiceInput,
} from './custom-plan-invoice.types.js';

// ─────────────────────────────────────────
//  CUSTOM PLAN INVOICES (Ticket 22, Round 3; behind customTiers)
//
//  A billed custom plan is a custom tier a quote's payment made (Round 1):
//  the organisation's customTierId is a PAID quote's customTierId. The
//  super admin bills its months one at a time ("Send invoice", on the
//  organisation's page); automatic monthly billing comes later.
//
//  SEND INVOICE: the next period, one South African calendar month from the
//  plan's current end date (in grace: from that end date too, since that
//  month is owed; once fallen back: from today). Prefilled from the quote
//  (its monthly price, "Custom plan (quote EVL-Q-…), one month"), editable
//  per invoice: a different amount needs a reason (422
//  CUSTOM_PLAN_INVOICE_ADJUSTMENT_REASON_REQUIRED). Refused (409) until the
//  billing settings are complete (CUSTOM_PLAN_INVOICE_SETTINGS_REQUIRED),
//  for an organisation with no billed custom plan (_NO_CUSTOM_PLAN), and
//  while it has an open invoice (_OPEN_EXISTS: one ISSUED invoice per
//  organisation, held by a lock here and a partial unique index). Numbered
//  EVL-INV-YYYY-NNNN from the gap-free counter, inside the transaction.
//  Due on the period's start. The invoice holds a copy of the issuer and
//  the customer (the quote's request contact, else the organisation's
//  address) as they were. Emailed, with its PDF and the pay link, to the
//  billing contact and the organisation's tenant admins.
//
//  ISSUED → PAID (a payment, custom-plan-invoice-payment.service.ts) or VOID
//  (the super admin, with a reason). A quote's first month gets its own
//  invoice issued as PAID when its payment is confirmed (issueFirstMonthPaid).
//  A new quote's payment makes a new custom tier, and an open invoice for the
//  old one is voided ("Replaced by …").
//
//  PAYING: the in-app "Pay" (a tenant admin) and the emailed pay link (a
//  secret per invoice, no sign-in) both start a Paystack one-time checkout
//  for the invoice's amount through the quote payments' table
//  (CustomPlanQuotePayment with invoiceId), so the webhook, the callback's
//  reconcile, the stale sweep and refunds are Round 1's, idempotent.
//  Refused while a Paystack subscription will renew (409
//  CUSTOM_PLAN_INVOICE_SUBSCRIPTION_RENEWING), as accepting a quote is.
//
//  Every change is in the quote's history and the admin audit log, in the
//  same transaction.
// ─────────────────────────────────────────

type Db = Prisma.TransactionClient | typeof prisma;

const LIST_MAX = 200;
const DESCRIPTION_MAX = 200;
const generateReference = (): string => `cpq_${crypto.randomBytes(16).toString('hex')}`;
// The pay link's secret: 32 random bytes (43 characters), stored only as
// its SHA-256 (Levy, 25 Dec).
const generatePayToken = (): string => crypto.randomBytes(32).toString('base64url');
export const hashPayToken = (token: string): string => crypto.createHash('sha256').update(token, 'utf8').digest('hex');
const PAY_TOKEN_LENGTH = 43;
const OPEN_INDEX = 'CustomPlanInvoice_open_per_tenant_key';

export interface InvoiceActor {
  id: string;
  role: PlatformRole;
  tenantId: string | null;
}

// ── Who gets the emails ──

// The organisation's tenant admins who can act: active, not archived, not
// locked out of a seat. Lower-cased, each once.
export const tenantAdminEmails = async (tenantId: string, db: Db = prisma): Promise<string[]> => {
  const users = await db.user.findMany({
    where: { tenantId, role: 'TENANT_ADMIN', isActive: true, isArchived: false, lockedAt: null },
    select: { email: true },
    orderBy: { createdAt: 'asc' },
  });
  return [...new Set(users.map((u) => u.email.trim().toLowerCase()))];
};

const uniqueEmails = (emails: (string | null | undefined)[]): string[] => [
  ...new Set(emails.filter((e): e is string => !!e && !!e.trim()).map((e) => e.trim().toLowerCase())),
];

// ── The billed custom plan ──

const BILLING_TENANT_SELECT = {
  id: true,
  name: true,
  email: true,
  isInternal: true,
  customTierId: true,
  customTierEndsAt: true,
  customTierGraceEndsAt: true,
  paystackSubscriptionCode: true,
  subscriptionCancelAtPeriodEnd: true,
  customTier: { select: { name: true } },
} as const;

const billedPlanOf = async (tenantId: string, db: Db = prisma) => {
  const tenant = await db.tenant.findUnique({ where: { id: tenantId }, select: BILLING_TENANT_SELECT });
  if (!tenant) throw new HttpError(404, 'Organisation not found');
  const quote =
    tenant.customTierId && !tenant.isInternal
      ? await db.customPlanQuote.findFirst({
          where: { tenantId, customTierId: tenant.customTierId, status: 'PAID' },
          include: { request: { select: { contactName: true, contactEmail: true } } },
        })
      : null;
  return { tenant, quote };
};

const customerOf = (
  tenant: { name: string; email: string },
  request: { contactName: string | null; contactEmail: string | null } | null
): InvoiceCustomer => ({
  organisationName: tenant.name,
  contactName: request?.contactName ?? null,
  contactEmail: request?.contactEmail ?? tenant.email,
});

// The month an invoice sent now bills: from the plan's end date (paid up or
// in grace), or from now once it has fallen back.
export const nextPeriodOf = (
  tenant: { customTierId: string | null; customTierEndsAt: Date | null; customTierGraceEndsAt: Date | null },
  now: Date
): { start: Date; end: Date; stage: CustomPlanBillingStage | null } => {
  const stage = customPlanBillingStage(tenant, now);
  const endsAt = tenant.customTierEndsAt;
  const start = endsAt && (endsAt > now || stage === 'GRACE') ? endsAt : now;
  return { start, end: addCalendarMonths(start, 1), stage };
};

const monthDescription = (quoteNumber: string): string => `Custom plan (quote ${quoteNumber}), one month`;
export const firstMonthDescription = (quoteNumber: string): string => `Custom plan (quote ${quoteNumber}), first month`;

// ── Reading input ──

const parseAmount = (value: unknown, fallback: number): number => {
  if (value === undefined || value === null) return fallback;
  if (typeof value !== 'number' || !Number.isInteger(value) || value < QUOTE_MIN_CENTS || value > QUOTE_MAX_CENTS) {
    throw new HttpError(422, `Enter the amount in whole cents, from ${QUOTE_MIN_CENTS} (R1.00, Paystack's smallest payment) to ${QUOTE_MAX_CENTS}.`, CODES.AMOUNT_INVALID);
  }
  return value;
};

const parseReason = (value: unknown, code: string): string | null => {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string' || value.trim().length > REASON_MAX_LENGTH) {
    throw new HttpError(422, `The reason must be text of up to ${REASON_MAX_LENGTH} characters.`, code);
  }
  return value.trim() || null;
};

const parseDescription = (value: unknown, fallback: string): string => {
  if (value === undefined || value === null) return fallback;
  if (typeof value !== 'string' || !value.trim() || value.trim().length > DESCRIPTION_MAX) {
    throw new HttpError(422, `The description must be text of 1 to ${DESCRIPTION_MAX} characters.`, CODES.DESCRIPTION_INVALID);
  }
  return value.trim();
};

// ── Views ──

type InvoiceWithTenant = CustomPlanInvoice & { tenant: { name: string }; quote: { number: string } };
const WITH_NAMES = { tenant: { select: { name: true } }, quote: { select: { number: true } } } as const;


const baseView = (i: InvoiceWithTenant) => ({
  id: i.id,
  number: i.number,
  kind: i.kind,
  status: i.status,
  tenantId: i.tenantId,
  tenantName: i.tenant.name,
  quoteId: i.quoteId,
  quoteNumber: i.quote.number,
  issuer: i.issuer,
  customer: i.customer,
  items: i.items as unknown as InvoiceItem[],
  amountCents: i.amountCents,
  currency: i.currency,
  periodStart: i.periodStart,
  periodEnd: i.periodEnd,
  issuedAt: i.issuedAt,
  dueAt: i.dueAt,
  paidAt: i.paidAt,
  voidedAt: i.voidedAt,
  voidReason: i.voidReason,
  // Open: the tenant admins pay it in the app (POST …/:id/pay). The emailed
  // pay link's secret is stored hashed, so no view can show the link again.
  payable: i.status === 'ISSUED',
});

const adminView = (i: InvoiceWithTenant) => ({
  ...baseView(i),
  customTierId: i.customTierId,
  adjustmentReason: i.adjustmentReason,
  issuedById: i.issuedById,
  voidedById: i.voidedById,
  paymentId: i.paymentId,
});

export type CustomPlanInvoiceAdminView = ReturnType<typeof adminView>;
export type CustomPlanInvoiceTenantView = ReturnType<typeof baseView>;

const notFound = (): HttpError => new HttpError(404, 'Invoice not found', CODES.NOT_FOUND);

// A tenant admin of the invoice's organisation only: another organisation's
// is a 404; anyone else (a super admin on the customer's routes) a 403.
const assertCustomer = (actor: InvoiceActor, invoice: Pick<CustomPlanInvoice, 'tenantId'>): void => {
  if (actor.role !== 'SUPER_ADMIN' && actor.tenantId !== invoice.tenantId) throw notFound();
  if (actor.role !== 'TENANT_ADMIN') throw new HttpError(403, "Only your organisation's tenant admins can see and pay its invoices.", CODES.FORBIDDEN);
};

export const invoiceRepository = {
  lock: async (tx: Prisma.TransactionClient, id: string): Promise<void> => {
    await tx.$queryRaw`SELECT id FROM "CustomPlanInvoice" WHERE id = ${id} FOR UPDATE`;
  },
  find: (id: string, db: Db = prisma) => db.customPlanInvoice.findUnique({ where: { id }, include: WITH_NAMES }),
};

const hasRenewingSubscription = (tenant: { paystackSubscriptionCode: string | null; subscriptionCancelAtPeriodEnd: boolean }): boolean =>
  !!tenant.paystackSubscriptionCode && !tenant.subscriptionCancelAtPeriodEnd;

const statusWord = (status: CustomPlanInvoiceStatus): string => (status === 'PAID' ? 'paid' : status === 'VOID' ? 'void' : 'open');

// ─────────────────────────────────────────

export const customPlanInvoiceService = {
  // GET /api/admin/tenants/:tenantId/custom-plan-invoices/next: what Send
  // invoice would bill now, and whether it can (refusal: its code and
  // message), for the super admin's form.
  preview: async (tenantId: string, now: Date = new Date()) => {
    const { tenant, quote } = await billedPlanOf(tenantId);
    const missing = await customPlanBillingSettingsService.missing();
    const open = await prisma.customPlanInvoice.findFirst({ where: { tenantId, status: 'ISSUED' }, select: { id: true, number: true } });
    let refusal: { code: string; message: string } | null = null;
    if (missing.length) refusal = { code: CODES.SETTINGS_REQUIRED, message: 'Complete the billing settings first.' };
    else if (!quote) refusal = { code: CODES.NO_CUSTOM_PLAN, message: `${tenant.name} has no custom plan from a quote to invoice.` };
    else if (open) refusal = { code: CODES.OPEN_INVOICE_EXISTS, message: `Invoice ${open.number} is still open. Void it, or wait for it to be paid.` };
    if (!quote) return { tenantId, canSend: false, refusal, settingsMissing: missing, openInvoice: open, quote: null, stage: null };
    const period = nextPeriodOf(tenant, now);
    return {
      tenantId,
      canSend: refusal === null,
      refusal,
      settingsMissing: missing,
      openInvoice: open,
      quote: { id: quote.id, number: quote.number, monthlyCents: quote.finalCents },
      customTier: { id: tenant.customTierId, name: tenant.customTier?.name ?? null, endsAt: tenant.customTierEndsAt, graceEndsAt: tenant.customTierGraceEndsAt },
      stage: period.stage,
      periodStart: period.start,
      periodEnd: period.end,
      dueAt: period.start,
      amountCents: quote.finalCents,
      description: monthDescription(quote.number),
      customer: customerOf(tenant, quote.request),
    };
  },

  // POST /api/admin/tenants/:tenantId/custom-plan-invoices
  send: async (tenantId: string, body: SendInvoiceInput, actorUserId: string, now: Date = new Date()): Promise<CustomPlanInvoiceAdminView & { payUrl: string; emailed: number }> => {
    const b = body ?? {};
    await customPlanBillingSettingsService.requireComplete();
    const first = await billedPlanOf(tenantId);
    if (!first.quote) throw new HttpError(409, `${first.tenant.name} has no custom plan from a quote to invoice.`, CODES.NO_CUSTOM_PLAN);
    const amountCents = parseAmount(b.amountCents, first.quote.finalCents);
    const reason = parseReason(b.adjustmentReason, CODES.ADJUSTMENT_REASON_REQUIRED);
    if (amountCents !== first.quote.finalCents && !reason) {
      throw new HttpError(422, "Give a reason for an amount that differs from the quote's monthly price.", CODES.ADJUSTMENT_REASON_REQUIRED);
    }
    const description = parseDescription(b.description, monthDescription(first.quote.number));

    const payToken = generatePayToken();
    let created: InvoiceWithTenant;
    try {
      created = await prisma.$transaction(async (tx) => {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`custom-plan-invoice:tenant:${tenantId}`}, 0))`;
        const issuer = await customPlanBillingSettingsService.requireComplete(tx);
        const { tenant, quote } = await billedPlanOf(tenantId, tx);
        if (!quote) throw new HttpError(409, `${tenant.name} has no custom plan from a quote to invoice.`, CODES.NO_CUSTOM_PLAN);
        const open = await tx.customPlanInvoice.findFirst({ where: { tenantId, status: 'ISSUED' }, select: { number: true } });
        if (open) throw new HttpError(409, `Invoice ${open.number} is still open. Void it, or wait for it to be paid.`, CODES.OPEN_INVOICE_EXISTS);

        const period = nextPeriodOf(tenant, now);
        const { year, value } = await nextDocumentNumber(tx, INVOICE_NUMBER_SCOPE, now);
        const invoice = await tx.customPlanInvoice.create({
          data: {
            number: formatDocumentNumber(INVOICE_NUMBER_PREFIX, year, value),
            kind: 'MONTHLY',
            tenantId,
            quoteId: quote.id,
            customTierId: tenant.customTierId!,
            status: 'ISSUED',
            issuer: issuer as unknown as Prisma.InputJsonValue,
            customer: customerOf(tenant, quote.request) as unknown as Prisma.InputJsonValue,
            items: [{ description, amountCents }] as unknown as Prisma.InputJsonValue,
            amountCents,
            adjustmentReason: amountCents === quote.finalCents ? null : reason,
            periodStart: period.start,
            periodEnd: period.end,
            issuedAt: now,
            issuedById: actorUserId,
            dueAt: period.start,
            payTokenHash: hashPayToken(payToken),
          },
          include: WITH_NAMES,
        });
        await recordQuoteChange(tx, quote, {
          from: null,
          to: null,
          action: QUOTE_EVENT_ACTIONS.INVOICE_SENT,
          actorUserId,
          audit: ADMIN_AUDIT_ACTIONS.CUSTOM_PLAN_INVOICE_SENT,
          details: {
            invoiceId: invoice.id,
            invoiceNumber: invoice.number,
            amountCents,
            quoteMonthlyCents: quote.finalCents,
            adjustmentReason: invoice.adjustmentReason,
            periodStart: period.start,
            periodEnd: period.end,
            dueAt: period.start,
            stage: period.stage,
          },
        });
        return invoice;
      });
    } catch (err) {
      // The database's own backstop: a second open invoice.
      if (isUniqueViolationOfIndex(err, OPEN_INDEX)) throw new HttpError(409, 'This organisation already has an open invoice.', CODES.OPEN_INVOICE_EXISTS);
      throw err;
    }
    const emailed = await customPlanInvoiceService.emailInvoice(created.id, payToken);
    // The pay link, this once (it is in the email; only its hash is kept).
    return { ...adminView(created), payUrl: invoicePayUrl(payToken), emailed };
  },

  // The invoice email (after commit; never throws): its PDF and the pay
  // link, to the billing contact and each tenant admin. How many went.
  emailInvoice: async (invoiceId: string, payToken: string): Promise<number> => {
    try {
      const invoice = await prisma.customPlanInvoice.findUniqueOrThrow({ where: { id: invoiceId }, include: { tenant: { select: { name: true } } } });
      const customer = invoice.customer as unknown as InvoiceCustomer;
      const pdf = await renderInvoicePdf(invoiceDocument(invoice, invoicePayUrl(payToken)));
      let sent = 0;
      for (const to of uniqueEmails([customer.contactEmail, ...(await tenantAdminEmails(invoice.tenantId))])) {
        const result = await sendEmail(
          buildInvoiceEmail({
            to,
            organisationName: invoice.tenant.name,
            invoiceId: invoice.id,
            number: invoice.number,
            amountCents: invoice.amountCents,
            periodStart: invoice.periodStart,
            periodEnd: invoice.periodEnd,
            dueAt: invoice.dueAt,
            payToken,
            pdf,
          })
        );
        if (result.ok) sent++;
        else console.error(`[custom plan invoices] the email for ${invoice.number} to one recipient failed: ${result.reason}`);
      }
      return sent;
    } catch (err) {
      console.error(`[custom plan invoices] the email for invoice ${invoiceId} failed:`, err instanceof Error ? err.message : err);
      return 0;
    }
  },

  // POST /api/admin/custom-plan-invoices/:id/void { reason } (super admin).
  void: async (id: string, body: { reason?: unknown } | undefined, actorUserId: string, now: Date = new Date()): Promise<CustomPlanInvoiceAdminView> => {
    const reason = parseReason((body ?? {}).reason, CODES.VOID_REASON_REQUIRED);
    if (!reason) throw new HttpError(422, 'Give a reason for voiding the invoice.', CODES.VOID_REASON_REQUIRED);
    if (!(await invoiceRepository.find(id))) throw notFound();
    const voided = await prisma.$transaction(async (tx) => {
      await invoiceRepository.lock(tx, id);
      const before = (await invoiceRepository.find(id, tx))!;
      if (before.status !== 'ISSUED') {
        throw new HttpError(409, `Invoice ${before.number} is ${statusWord(before.status)}, so it can't be voided.`, CODES.NOT_OPEN);
      }
      const after = await tx.customPlanInvoice.update({
        where: { id },
        data: { status: 'VOID', voidedAt: now, voidedById: actorUserId, voidReason: reason },
        include: WITH_NAMES,
      });
      await recordQuoteChange(tx, { id: before.quoteId, number: before.quote.number, tenantId: before.tenantId }, {
        from: null,
        to: null,
        action: QUOTE_EVENT_ACTIONS.INVOICE_VOIDED,
        actorUserId,
        audit: ADMIN_AUDIT_ACTIONS.CUSTOM_PLAN_INVOICE_VOIDED,
        details: { invoiceId: id, invoiceNumber: before.number, amountCents: before.amountCents, reason },
      });
      return after;
    });
    return adminView(voided);
  },

  // ── Inside a quote's first payment (custom-plan-quote-payment.service.ts) ──

  // The first month's invoice, issued as PAID: the issuer as it is now (the
  // settings may not be complete yet: the copy says what was set), the
  // payment's month. Once per payment (paymentId is unique).
  issueFirstMonthPaid: async (
    tx: Prisma.TransactionClient,
    input: {
      payment: Pick<CustomPlanQuotePayment, 'id' | 'tenantId' | 'amountCents' | 'currency' | 'createdById'>;
      quote: { id: string; number: string; tenantId: string; requestId: string | null };
      tenant: { name: string; email: string };
      customTierId: string;
      periodStart: Date;
      periodEnd: Date;
      now: Date;
    }
  ): Promise<CustomPlanInvoice> => {
    const existing = await tx.customPlanInvoice.findUnique({ where: { paymentId: input.payment.id } });
    if (existing) return existing;
    const request = input.quote.requestId
      ? await tx.customTierRequest.findUnique({ where: { id: input.quote.requestId }, select: { contactName: true, contactEmail: true } })
      : null;
    const { year, value } = await nextDocumentNumber(tx, INVOICE_NUMBER_SCOPE, input.now);
    const invoice = await tx.customPlanInvoice.create({
      data: {
        number: formatDocumentNumber(INVOICE_NUMBER_PREFIX, year, value),
        kind: 'FIRST_MONTH',
        tenantId: input.payment.tenantId,
        quoteId: input.quote.id,
        customTierId: input.customTierId,
        status: 'PAID',
        issuer: (await customPlanBillingSettingsService.issuer(tx)) as unknown as Prisma.InputJsonValue,
        customer: customerOf(input.tenant, request) as unknown as Prisma.InputJsonValue,
        items: [{ description: firstMonthDescription(input.quote.number), amountCents: input.payment.amountCents }] as unknown as Prisma.InputJsonValue,
        amountCents: input.payment.amountCents,
        currency: input.payment.currency,
        periodStart: input.periodStart,
        periodEnd: input.periodEnd,
        issuedAt: input.now,
        dueAt: input.periodStart,
        paidAt: input.now,
        paymentId: input.payment.id,
      },
    });
    await recordQuoteChange(tx, input.quote, {
      from: null,
      to: null,
      action: QUOTE_EVENT_ACTIONS.INVOICE_ISSUED_PAID,
      actorUserId: input.payment.createdById,
      details: { invoiceId: invoice.id, invoiceNumber: invoice.number, paymentId: input.payment.id, amountCents: invoice.amountCents },
    });
    await adminAuditService.record(
      {
        actorUserId: input.payment.createdById ?? BILLING_SYSTEM_ACTOR,
        tenantId: input.payment.tenantId,
        action: ADMIN_AUDIT_ACTIONS.CUSTOM_PLAN_INVOICE_ISSUED_PAID,
        details: { invoiceId: invoice.id, invoiceNumber: invoice.number, quoteId: input.quote.id, quoteNumber: input.quote.number, paymentId: input.payment.id, amountCents: invoice.amountCents },
      },
      tx
    );
    return invoice;
  },

  // A new quote's tier replaces the organisation's: its open invoice for
  // the old tier can no longer be honoured, so it is voided (by the system).
  voidReplaced: async (tx: Prisma.TransactionClient, tenantId: string, newCustomTierId: string, byQuoteNumber: string, now: Date): Promise<string[]> => {
    const open = await tx.customPlanInvoice.findMany({ where: { tenantId, status: 'ISSUED', customTierId: { not: newCustomTierId } }, include: WITH_NAMES });
    for (const invoice of open) {
      const reason = `Replaced by custom plan quote ${byQuoteNumber}.`;
      await tx.customPlanInvoice.update({ where: { id: invoice.id }, data: { status: 'VOID', voidedAt: now, voidReason: reason } });
      await recordQuoteChange(tx, { id: invoice.quoteId, number: invoice.quote.number, tenantId }, {
        from: null,
        to: null,
        action: QUOTE_EVENT_ACTIONS.INVOICE_VOIDED,
        actorUserId: null,
        details: { invoiceId: invoice.id, invoiceNumber: invoice.number, reason },
      });
      await adminAuditService.record(
        { actorUserId: BILLING_SYSTEM_ACTOR, tenantId, action: ADMIN_AUDIT_ACTIONS.CUSTOM_PLAN_INVOICE_VOIDED, details: { invoiceId: invoice.id, invoiceNumber: invoice.number, reason } },
        tx
      );
    }
    return open.map((i) => i.number);
  },

  // ── Paying ──

  // A Paystack checkout for an open invoice: the in-app Pay (a tenant
  // admin, `actor`) or the pay link (nobody signed in, null). One pending
  // checkout per invoice, reused within 30 minutes.
  startPayment: async (
    invoiceId: string,
    actor: { id: string } | null,
    callbackUrl: string,
    now: Date = new Date()
  ): Promise<{ authorizationUrl: string; paymentId: string; reused: boolean; amountCents: number; invoiceNumber: string }> => {
    const found = await invoiceRepository.find(invoiceId);
    if (!found) throw notFound();
    const tenant = await prisma.tenant.findUniqueOrThrow({
      where: { id: found.tenantId },
      select: { email: true, customTierId: true, paystackSubscriptionCode: true, subscriptionCancelAtPeriodEnd: true },
    });
    if (hasRenewingSubscription(tenant)) throw new HttpError(409, INVOICE_SUBSCRIPTION_RENEWING_MESSAGE, CODES.SUBSCRIPTION_RENEWING);

    const reference = generateReference();
    const claim = await prisma.$transaction(async (tx) => {
      await lockPaymentScope(tx, `custom-plan-invoice:${invoiceId}`);
      await invoiceRepository.lock(tx, invoiceId);
      const invoice = (await invoiceRepository.find(invoiceId, tx))!;
      if (invoice.status !== 'ISSUED') {
        throw new HttpError(409, `Invoice ${invoice.number} is ${statusWord(invoice.status)}, so it can't be paid.`, CODES.NOT_OPEN);
      }
      if (tenant.customTierId !== invoice.customTierId) {
        throw new HttpError(409, `Invoice ${invoice.number} is for a custom plan your organisation is no longer on. Contact us.`, CODES.PLAN_CHANGED);
      }
      const pending = await tx.customPlanQuotePayment.findFirst({
        where: { invoiceId, status: 'PENDING', purchasedAt: { gte: reuseCutoff(now) } },
        orderBy: { purchasedAt: 'desc' },
      });
      if (pending) return { kind: 'existing' as const, payment: pending, invoice };
      const payment = await tx.customPlanQuotePayment.create({
        data: { quoteId: invoice.quoteId, invoiceId, tenantId: invoice.tenantId, createdById: actor?.id ?? null, amountCents: invoice.amountCents, paymentRef: reference, purchasedAt: now },
      });
      await paymentLedgerService.record(
        {
          type: 'CUSTOM_PLAN_PAYMENT_INITIATED',
          amountCents: payment.amountCents,
          currency: payment.currency,
          tenantId: payment.tenantId,
          paystackReference: reference,
          relatedType: 'CustomPlanQuotePayment',
          relatedId: payment.id,
          payload: { quoteId: invoice.quoteId, number: invoice.quote.number, invoiceId, invoiceNumber: invoice.number } as unknown as Prisma.InputJsonValue,
        },
        tx
      );
      await recordQuoteChange(tx, { id: invoice.quoteId, number: invoice.quote.number, tenantId: invoice.tenantId }, {
        from: null,
        to: null,
        action: QUOTE_EVENT_ACTIONS.PAYMENT_STARTED,
        actorUserId: actor?.id ?? null,
        details: { paymentId: payment.id, reference, amountCents: payment.amountCents, invoiceId, invoiceNumber: invoice.number, viaPayLink: !actor },
      });
      return { kind: 'new' as const, payment, invoice };
    }, PAYMENT_TRANSACTION_OPTIONS);

    if (claim.kind === 'existing') {
      if (!claim.payment.authorizationUrl) throw new HttpError(409, PAYMENT_IN_PROGRESS_MESSAGE, PAYMENT_IN_PROGRESS);
      return { authorizationUrl: claim.payment.authorizationUrl, paymentId: claim.payment.id, reused: true, amountCents: claim.payment.amountCents, invoiceNumber: claim.invoice.number };
    }
    const { payment, invoice } = claim;
    try {
      const customer = invoice.customer as unknown as InvoiceCustomer;
      const result = await paystackClient.initializeTransaction({
        email: customer.contactEmail || tenant.email,
        amountCents: payment.amountCents,
        currency: 'ZAR',
        reference,
        callbackUrl,
        channels: ['card', 'eft'],
        metadata: { cancel_action: checkoutCancelUrl(callbackUrl, reference), invoice: invoice.number },
      });
      await prisma.customPlanQuotePayment.update({ where: { id: payment.id }, data: { authorizationUrl: result.authorizationUrl } });
      return { authorizationUrl: result.authorizationUrl, paymentId: payment.id, reused: false, amountCents: payment.amountCents, invoiceNumber: invoice.number };
    } catch (err) {
      const failure = describePaystackFailure(err);
      console.error(`[custom plan invoices] checkout initialization failed — invoice ${invoice.number}, ref ${reference}:`, err);
      await prisma.$transaction(async (tx) => {
        await tx.customPlanQuotePayment.updateMany({ where: { paymentRef: reference, status: 'PENDING' }, data: { status: 'FAILED' } });
        await paymentLedgerService.record(
          {
            type: 'CUSTOM_PLAN_PAYMENT_FAILED',
            amountCents: payment.amountCents,
            currency: payment.currency,
            tenantId: payment.tenantId,
            paystackReference: reference,
            relatedType: 'CustomPlanQuotePayment',
            relatedId: payment.id,
            payload: { stage: 'initialize', invoiceId, kind: failure.kind, summary: failure.summary, raw: failure.raw } as unknown as Prisma.InputJsonValue,
          },
          tx
        );
        await recordQuoteChange(tx, { id: invoice.quoteId, number: invoice.quote.number, tenantId: invoice.tenantId }, {
          from: null,
          to: null,
          action: QUOTE_EVENT_ACTIONS.PAYMENT_FAILED,
          actorUserId: null,
          details: { paymentId: payment.id, invoiceId, stage: 'initialize', summary: failure.summary },
        });
      });
      throw toPaymentHttpError(failure, 'Something went wrong while starting this payment. Please try again.');
    }
  },

  // POST /api/custom-plan-invoices/:id/pay (a tenant admin of the organisation).
  pay: async (actor: InvoiceActor, invoiceId: string, now: Date = new Date()) => {
    const invoice = await invoiceRepository.find(invoiceId);
    if (!invoice) throw notFound();
    assertCustomer(actor, invoice);
    return customPlanInvoiceService.startPayment(invoiceId, { id: actor.id }, frontendUrl(`/billing/custom-plan/invoices/${invoiceId}/callback`), now);
  },

  // The pay link: the invoice its secret names (404 for any other).
  // Only while ISSUED: once PAID or VOID, 410 "This invoice is no longer
  // payable." (Levy, 25 Dec).
  findByPayToken: async (token: string) => {
    const invoice =
      typeof token === 'string' && token.length === PAY_TOKEN_LENGTH
        ? await prisma.customPlanInvoice.findUnique({ where: { payTokenHash: hashPayToken(token) }, include: WITH_NAMES })
        : null;
    if (!invoice) throw notFound();
    if (invoice.status !== 'ISSUED') throw new HttpError(410, NOT_PAYABLE_MESSAGE, CODES.NOT_PAYABLE);
    return invoice;
  },

  // GET /api/custom-plan-invoices/pay/:token: what the pay link's page
  // shows before going to Paystack. Nothing else about the organisation.
  publicView: async (token: string) => {
    const i = await customPlanInvoiceService.findByPayToken(token);
    // Only these (Levy, 25 Dec).
    return {
      organisationName: i.tenant.name,
      number: i.number,
      periodStart: i.periodStart,
      periodEnd: i.periodEnd,
      amountCents: i.amountCents,
    };
  },

  // POST /api/custom-plan-invoices/pay/:token: start (or reuse) the checkout.
  payByToken: async (token: string, now: Date = new Date()) => {
    const invoice = await customPlanInvoiceService.findByPayToken(token);
    // Paystack returns to a page without the secret (?reference=…).
    return customPlanInvoiceService.startPayment(invoice.id, null, frontendUrl('/pay/invoice/callback'), now);
  },

  // ── Reads ──

  // GET /api/admin/custom-plan-invoices[?tenantId=&status=]: newest first.
  listForAdmin: async (query: Record<string, unknown>): Promise<CustomPlanInvoiceAdminView[]> => {
    const where: Prisma.CustomPlanInvoiceWhereInput = {};
    const status = query['status'];
    if (status !== undefined && status !== '') {
      const all: CustomPlanInvoiceStatus[] = ['ISSUED', 'PAID', 'VOID'];
      if (typeof status !== 'string' || !all.includes(status as CustomPlanInvoiceStatus)) {
        throw new HttpError(422, `status must be one of ${all.join(', ')}.`, CODES.STATUS_INVALID);
      }
      where.status = status as CustomPlanInvoiceStatus;
    }
    if (typeof query['tenantId'] === 'string' && query['tenantId']) where.tenantId = query['tenantId'];
    const rows = await prisma.customPlanInvoice.findMany({ where, orderBy: [{ issuedAt: 'desc' }, { id: 'desc' }], take: LIST_MAX, include: WITH_NAMES });
    return rows.map(adminView);
  },

  // GET /api/admin/custom-plan-invoices/:id: with its payments.
  getForAdmin: async (id: string) => {
    const invoice = await invoiceRepository.find(id);
    if (!invoice) throw notFound();
    const payments = await prisma.customPlanQuotePayment.findMany({
      where: { OR: [{ invoiceId: id }, ...(invoice.paymentId ? [{ id: invoice.paymentId }] : [])] },
      orderBy: { purchasedAt: 'asc' },
    });
    return {
      ...adminView(invoice),
      payments: payments.map((p) => ({
        id: p.id,
        status: p.status,
        amountCents: p.amountCents,
        paymentRef: p.paymentRef,
        purchasedAt: p.purchasedAt,
        confirmedAt: p.confirmedAt,
        periodStart: p.periodStart,
        periodEnd: p.periodEnd,
      })),
    };
  },

  // GET /api/custom-plan-invoices: the organisation's own, newest first.
  listForTenant: async (actor: InvoiceActor): Promise<CustomPlanInvoiceTenantView[]> => {
    if (!actor.tenantId) throw new HttpError(400, 'User has no associated tenant');
    const rows = await prisma.customPlanInvoice.findMany({ where: { tenantId: actor.tenantId }, orderBy: [{ issuedAt: 'desc' }, { id: 'desc' }], take: LIST_MAX, include: WITH_NAMES });
    return rows.map(baseView);
  },

  getForTenant: async (actor: InvoiceActor, id: string): Promise<CustomPlanInvoiceTenantView> => {
    const invoice = await invoiceRepository.find(id);
    if (!invoice) throw notFound();
    assertCustomer(actor, invoice);
    return baseView(invoice);
  },

  // The invoice as a PDF or an HTML page: the customer's (a tenant admin of
  // the organisation) or the super admin's (`actor` null).
  document: async (actor: InvoiceActor | null, id: string, format: 'pdf' | 'html'): Promise<{ filename: string; contentType: string; body: Buffer | string }> => {
    const invoice = await invoiceRepository.find(id);
    if (!invoice) throw notFound();
    if (actor) assertCustomer(actor, invoice);
    // Open: paid in the app (the emailed link's secret isn't kept).
    const doc = invoiceDocument(invoice, invoice.status === 'ISSUED' ? invoiceViewUrl(invoice.id) : null);
    return format === 'pdf'
      ? { filename: `${invoice.number}.pdf`, contentType: 'application/pdf', body: await renderInvoicePdf(doc) }
      : { filename: `${invoice.number}.html`, contentType: 'text/html; charset=utf-8', body: renderInvoiceHtml(doc) };
  },

  // The open invoice for the organisation's current custom tier (reminders).
  openInvoiceOf: (tenantId: string, customTierId: string, db: Db = prisma) =>
    db.customPlanInvoice.findFirst({ where: { tenantId, customTierId, status: 'ISSUED' }, select: { id: true, number: true, amountCents: true, dueAt: true } }),
};
