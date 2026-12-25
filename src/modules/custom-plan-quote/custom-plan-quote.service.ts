import { Prisma, type CustomPlanQuote, type CustomPlanQuoteStatus, type PlatformRole } from '@prisma/client';
import prisma from '../../shared/prisma/prisma.client.js';
import { HttpError } from '../../shared/errors/http-error.js';
import { sendEmail } from '../../shared/messaging/email.engine.js';
import { parseClientDateTime } from '../../shared/utils/date-input.util.js';
import { endOfSastDay } from '../../shared/utils/sast-date.util.js';
import { formatDocumentNumber, nextDocumentNumber, QUOTE_NUMBER_PREFIX, QUOTE_NUMBER_SCOPE } from '../../shared/utils/document-number.util.js';
import { adminAuditService } from '../admin-audit/admin-audit.service.js';
import { ADMIN_AUDIT_ACTIONS, type AdminAuditAction } from '../admin-audit/admin-audit.types.js';
import { PLAN_LIMIT_KEYS, resolveTenantPlan, type PlanLimitKey, type PlanSwitchKey, type PlanValues } from '../subscription-tier-config/effective-plan.util.js';
import { ONCE_OFF_TENANT_FIELDS } from '../once-off/once-off.repository.js';
import { offeredLimitKeys, offeredSwitchKeys, parseWantedFeatures, parseWantedLimits } from '../subscription-tier-config/plan-setting-catalogue.util.js';
import { customPlanPriceService } from './custom-plan-price.service.js';
import { calculateLineItems, planSettingsFor } from './custom-plan-calculator.util.js';
import { buildQuoteSentEmail } from './custom-plan-quote-email.util.js';
import {
  CUSTOM_PLAN_QUOTE_CODES as CODES,
  OPEN_QUOTE_STATUSES,
  QUOTE_DEFAULT_VALID_DAYS,
  QUOTE_EVENT_ACTIONS,
  QUOTE_MAX_CENTS,
  QUOTE_MAX_VALID_DAYS,
  QUOTE_MIN_CENTS,
  REASON_MAX_LENGTH,
  type Calculation,
  type CalculateInput,
  type QuoteLineItem,
  type SendQuoteInput,
} from './custom-plan-quote.types.js';

// ─────────────────────────────────────────
//  CUSTOM PLAN QUOTES (Ticket 22, Round 1; behind customTiers)
//
//  The super admin prices a custom plan (the calculator: from a request's
//  ticks and limits, or from scratch for an organisation), then sends it as
//  a quote: numbered EVL-Q-YYYY-NNNN (gap-free, document-number.util.ts),
//  with its line items, the monthly price asked, every plan setting the
//  custom tier will get, and a valid-until (14 days unless chosen). The
//  customer is emailed and sees it in the app.
//
//  States: SENT → ACCEPTED (a tenant admin of that organisation; starts the
//  payment, custom-plan-quote-payment.service.ts) → PAID (the payment, and
//  only the payment). SENT or ACCEPTED (open) → WITHDRAWN (the super admin,
//  or a new quote for the same request replacing it), DECLINED (a tenant
//  admin), EXPIRED (its valid-until passed: settled by the next action on
//  it, its read, or the hourly custom tier sweep). At most one open quote
//  per request (and per organisation among those from scratch): held by a
//  lock here and a partial unique index in the database.
//
//  Every state change is in the quote's own history (CustomPlanQuoteEvent:
//  who, when, from, to, details) and, when a person made it, in the admin
//  audit log against the organisation, in the same transaction.
//
//  Round 3 adds monthly invoices, the extension, the grace days and the
//  fall-back to the plan underneath; nothing here assumes there is only
//  ever one month.
// ─────────────────────────────────────────

const DAY_MS = 24 * 60 * 60 * 1000;
const LIST_MAX = 200;

type Db = Prisma.TransactionClient | typeof prisma;

export interface QuoteActor {
  id: string;
  role: PlatformRole;
  tenantId: string | null;
}

// ── Reading input ──

const reasonOf = (value: unknown, code: string, label: string): string | null => {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string' || value.trim().length > REASON_MAX_LENGTH) {
    throw new HttpError(422, `${label} must be text of up to ${REASON_MAX_LENGTH} characters.`, code);
  }
  return value.trim() || null;
};

// 'YYYY-MM-DD': the end of that South African day (Round 3: the quote email
// dates it in SAST, so the date given is the date printed); an ISO
// date-time: that moment. In the future, and at most a year away.
export const parseValidUntil = (raw: unknown, now: Date): Date => {
  if (raw === undefined || raw === null || raw === '') return new Date(now.getTime() + QUOTE_DEFAULT_VALID_DAYS * DAY_MS);
  const invalid = new HttpError(422, `Choose a valid-until date in the future, up to ${QUOTE_MAX_VALID_DAYS} days away.`, CODES.VALID_UNTIL_INVALID);
  if (typeof raw !== 'string') throw invalid;
  const value = raw.trim();
  const at = /^\d{4}-\d{2}-\d{2}$/.test(value) ? endOfSastDay(value) : parseClientDateTime(value);
  if (Number.isNaN(at.getTime()) || at <= now || at.getTime() > now.getTime() + QUOTE_MAX_VALID_DAYS * DAY_MS) throw invalid;
  return at;
};

const parseFinalCents = (value: unknown, subtotalCents: number): number => {
  if (value === undefined || value === null) return subtotalCents;
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0 || value > QUOTE_MAX_CENTS) {
    throw new HttpError(422, `Enter the monthly price in whole cents, from 0 to ${QUOTE_MAX_CENTS}.`, CODES.PRICE_INVALID);
  }
  return value;
};

// A request's stored ticks and limits, read again through today's
// catalogue: a setting no longer on offer drops out.
const storedFeatures = (stored: string[]): PlanSwitchKey[] => offeredSwitchKeys().filter((k) => stored.includes(k));
const storedLimits = (stored: Prisma.JsonValue | null): Partial<Record<PlanLimitKey, number | null>> => {
  if (!stored || typeof stored !== 'object' || Array.isArray(stored)) return {};
  const out: Partial<Record<PlanLimitKey, number | null>> = {};
  for (const key of offeredLimitKeys()) {
    const v = (stored as Record<string, unknown>)[key];
    if (key in stored && (v === null || (typeof v === 'number' && Number.isInteger(v) && v >= 0))) out[key] = v as number | null;
  }
  return out;
};

// ── Views ──

export const isPastValidUntil = (quote: Pick<CustomPlanQuote, 'status' | 'validUntil'>, now: Date): boolean =>
  OPEN_QUOTE_STATUSES.includes(quote.status) && quote.validUntil.getTime() <= now.getTime();

// The status as it stands now: an open quote past its valid-until is
// EXPIRED even before anything has settled it.
export const effectiveStatus = (quote: Pick<CustomPlanQuote, 'status' | 'validUntil'>, now: Date = new Date()): CustomPlanQuoteStatus =>
  isPastValidUntil(quote, now) ? 'EXPIRED' : quote.status;

type QuoteWithTenant = CustomPlanQuote & { tenant: { id: string; name: string } };

const WITH_TENANT = { tenant: { select: { id: true, name: true } } } as const;

// The super admin's: everything.
const adminView = (q: QuoteWithTenant, now: Date) => ({
  id: q.id,
  number: q.number,
  tenantId: q.tenantId,
  tenantName: q.tenant.name,
  requestId: q.requestId,
  status: effectiveStatus(q, now),
  lineItems: q.lineItems as unknown as QuoteLineItem[],
  subtotalCents: q.subtotalCents,
  finalCents: q.finalCents,
  adjustmentReason: q.adjustmentReason,
  currency: q.currency,
  planSettings: q.planSettings as unknown as PlanValues,
  validUntil: q.validUntil,
  sentAt: q.sentAt,
  sentById: q.sentById,
  acceptedAt: q.acceptedAt,
  acceptedById: q.acceptedById,
  paidAt: q.paidAt,
  declinedAt: q.declinedAt,
  declineReason: q.declineReason,
  withdrawnAt: q.withdrawnAt,
  withdrawReason: q.withdrawReason,
  expiredAt: q.expiredAt,
  replacedById: q.replacedById,
  customTierId: q.customTierId,
  createdAt: q.createdAt,
});

// The customer's: what the plan includes and its monthly price. Not the
// per-line prices, the subtotal, the flags or the adjustment's reason, which
// are the super admin's working.
const tenantView = (q: CustomPlanQuote, now: Date) => ({
  id: q.id,
  number: q.number,
  requestId: q.requestId,
  status: effectiveStatus(q, now),
  items: (q.lineItems as unknown as QuoteLineItem[]).map((i) => ({ kind: i.kind, key: i.key, label: i.label, quantity: i.quantity })),
  monthlyCents: q.finalCents,
  currency: q.currency,
  planSettings: q.planSettings as unknown as PlanValues,
  validUntil: q.validUntil,
  sentAt: q.sentAt,
  acceptedAt: q.acceptedAt,
  paidAt: q.paidAt,
  declinedAt: q.declinedAt,
  withdrawnAt: q.withdrawnAt,
  expiredAt: q.expiredAt,
});

export type CustomPlanQuoteAdminView = ReturnType<typeof adminView>;
export type CustomPlanQuoteTenantView = ReturnType<typeof tenantView>;

// ─────────────────────────────────────────
//  THE CUSTOM TIER'S END DATE (Ticket 22, Round 1, from the frontend audit)
//
//  When the plan a quote's payment made runs to: null until it is applied
//  (not paid yet). While it is the organisation's custom tier, the tenant's
//  own customTierEndsAt (so Round 3's monthly extension shows as it moves);
//  once replaced by another custom tier, the end of its last paid month; a
//  payment refunded or reversed (the tier ended then): null.
// ─────────────────────────────────────────
export const customTierEndsAtOf = async (
  quote: Pick<CustomPlanQuote, 'id' | 'tenantId' | 'status' | 'customTierId'>,
  db: Prisma.TransactionClient | typeof prisma = prisma
): Promise<Date | null> => {
  if (quote.status !== 'PAID' || !quote.customTierId) return null;
  const tenant = await db.tenant.findUnique({ where: { id: quote.tenantId }, select: { customTierId: true, customTierEndsAt: true } });
  if (tenant && tenant.customTierId === quote.customTierId) return tenant.customTierEndsAt;
  const last = await db.customPlanQuotePayment.findFirst({ where: { quoteId: quote.id, status: 'PAID' }, orderBy: { periodEnd: 'desc' }, select: { periodEnd: true } });
  return last?.periodEnd ?? null;
};

const notFound = (): HttpError => new HttpError(404, 'Quote not found', CODES.NOT_FOUND);

// ── Writing a state change ──

export const quoteRepository = {
  lock: async (tx: Prisma.TransactionClient, id: string): Promise<void> => {
    await tx.$queryRaw`SELECT id FROM "CustomPlanQuote" WHERE id = ${id} FOR UPDATE`;
  },
  find: (id: string, db: Db = prisma) => db.customPlanQuote.findUnique({ where: { id }, include: WITH_TENANT }),
};

// The quote's history, and the admin audit log when a person made it.
export const recordQuoteChange = async (
  tx: Prisma.TransactionClient,
  quote: Pick<CustomPlanQuote, 'id' | 'number' | 'tenantId'>,
  change: {
    from: CustomPlanQuoteStatus | null;
    to: CustomPlanQuoteStatus | null;
    action: (typeof QUOTE_EVENT_ACTIONS)[keyof typeof QUOTE_EVENT_ACTIONS];
    actorUserId: string | null;
    details?: Record<string, unknown>;
    audit?: AdminAuditAction;
  }
): Promise<void> => {
  const details = JSON.parse(JSON.stringify(change.details ?? {})) as Prisma.InputJsonValue;
  await tx.customPlanQuoteEvent.create({
    data: {
      quoteId: quote.id,
      tenantId: quote.tenantId,
      fromStatus: change.from,
      toStatus: change.to,
      action: change.action,
      actorUserId: change.actorUserId,
      details,
    },
  });
  if (change.audit && change.actorUserId) {
    await adminAuditService.record(
      {
        actorUserId: change.actorUserId,
        tenantId: quote.tenantId,
        action: change.audit,
        details: { quoteId: quote.id, number: quote.number, from: change.from, to: change.to, ...(change.details ?? {}) },
      },
      tx
    );
  }
};

// An open quote past its valid-until becomes EXPIRED (no actor: the
// system), under its row lock. Whether it did.
const expireWithinTransaction = async (tx: Prisma.TransactionClient, id: string, now: Date): Promise<boolean> => {
  await quoteRepository.lock(tx, id);
  const quote = await tx.customPlanQuote.findUnique({ where: { id } });
  if (!quote || !isPastValidUntil(quote, now)) return false;
  await tx.customPlanQuote.update({ where: { id }, data: { status: 'EXPIRED', expiredAt: now } });
  await recordQuoteChange(tx, quote, {
    from: quote.status,
    to: 'EXPIRED',
    action: QUOTE_EVENT_ACTIONS.EXPIRED,
    actorUserId: null,
    details: { validUntil: quote.validUntil },
  });
  return true;
};

export const settleExpiry = (id: string, now: Date = new Date()): Promise<boolean> =>
  prisma.$transaction((tx) => expireWithinTransaction(tx, id, now));

// Refuses an action on a quote that isn't open (409; EXPIRED its own code).
export const assertOpen = (quote: Pick<CustomPlanQuote, 'status' | 'number'>, verb: string): void => {
  if (OPEN_QUOTE_STATUSES.includes(quote.status)) return;
  if (quote.status === 'EXPIRED') throw new HttpError(409, `Quote ${quote.number} has expired, so it can't be ${verb}.`, CODES.EXPIRED);
  throw new HttpError(409, `Quote ${quote.number} is ${quote.status.toLowerCase()}, so it can't be ${verb}.`, CODES.NOT_OPEN);
};

// A tenant admin of the quote's organisation, and only one: a quote of
// another organisation is a 404 (it isn't theirs to know of); anyone else
// of the organisation, or a super admin, a 403.
export const assertCustomer = (actor: QuoteActor, quote: Pick<CustomPlanQuote, 'tenantId'>, verb: string): void => {
  if (actor.role !== 'SUPER_ADMIN' && actor.tenantId !== quote.tenantId) throw notFound();
  if (actor.role !== 'TENANT_ADMIN') {
    throw new HttpError(403, `Only your organisation's tenant admins can ${verb} a quote.`, CODES.FORBIDDEN);
  }
};

// ─────────────────────────────────────────

export const customPlanQuoteService = {
  // POST /api/admin/custom-plan-quotes/calculate (also the send's first
  // step): the line items, their subtotal and the final price, nothing
  // written.
  calculate: async (body: CalculateInput, now: Date = new Date()): Promise<Calculation> => {
    const b = body ?? {};
    const hasRequest = b.requestId !== undefined && b.requestId !== null;
    const hasTenant = b.tenantId !== undefined && b.tenantId !== null;
    if (hasRequest === hasTenant) {
      throw new HttpError(422, 'Price a request (requestId) or an organisation from scratch (tenantId), one of the two.', CODES.TARGET_INVALID);
    }

    let tenantId: string;
    let requestId: string | null = null;
    let features: PlanSwitchKey[];
    let limits: Partial<Record<PlanLimitKey, number | null>>;
    if (hasRequest) {
      const request = typeof b.requestId === 'string' ? await prisma.customTierRequest.findUnique({ where: { id: b.requestId } }) : null;
      if (!request) throw new HttpError(404, 'Request not found', CODES.TARGET_INVALID);
      tenantId = request.tenantId;
      requestId = request.id;
      features = b.features !== undefined ? parseWantedFeatures(b.features, CODES.FEATURES_INVALID) : storedFeatures(request.wantedFeatures);
      limits = b.limits !== undefined ? parseWantedLimits(b.limits, CODES.LIMITS_INVALID) ?? {} : storedLimits(request.wantedLimits);
    } else {
      tenantId = typeof b.tenantId === 'string' ? b.tenantId : '';
      features = parseWantedFeatures(b.features, CODES.FEATURES_INVALID);
      limits = parseWantedLimits(b.limits, CODES.LIMITS_INVALID) ?? {};
    }
    const tenant = tenantId ? await prisma.tenant.findUnique({ where: { id: tenantId }, select: ONCE_OFF_TENANT_FIELDS }) : null;
    if (!tenant) throw new HttpError(404, 'Organisation not found', CODES.TARGET_INVALID);
    if (tenant.isInternal) throw new HttpError(422, "The internal e-velope organisation can't be quoted a custom plan.", CODES.TARGET_INVALID);

    // What the organisation has now: the limits not asked keep it.
    const current = await resolveTenantPlan(tenant, now);
    const { lineItems, subtotalCents } = calculateLineItems(features, limits, await customPlanPriceService.readAll());
    const finalCents = parseFinalCents(b.finalCents, subtotalCents);
    const reason = reasonOf(b.adjustmentReason, CODES.ADJUSTMENT_REASON_REQUIRED, 'The reason');
    if (finalCents !== subtotalCents && !reason) {
      throw new HttpError(
        422,
        'Give a reason for a final price that differs from the subtotal.',
        CODES.ADJUSTMENT_REASON_REQUIRED
      );
    }
    return {
      tenantId,
      requestId,
      features,
      limits,
      lineItems,
      subtotalCents,
      finalCents,
      adjustmentReason: finalCents === subtotalCents ? null : reason,
      hasUnpricedItems: lineItems.some((i) => i.flag !== null),
      currency: 'ZAR',
      planSettings: planSettingsFor(features, limits, current.values),
      limitsFromCurrentPlan: PLAN_LIMIT_KEYS.filter((k) => !(k in limits)),
      currentPlanName: current.name,
    };
  },

  // POST /api/admin/custom-plan-quotes: calculated, numbered and sent. An
  // open quote for the same request (or, from scratch, the same
  // organisation's open one from scratch) is replaced: WITHDRAWN, pointing
  // to this one (or EXPIRED, if its date had already passed).
  send: async (body: SendQuoteInput, actorUserId: string, now: Date = new Date()): Promise<CustomPlanQuoteAdminView & { emailed: boolean }> => {
    const calc = await customPlanQuoteService.calculate(body, now);
    if (calc.finalCents < QUOTE_MIN_CENTS) {
      throw new HttpError(422, 'A quote must ask at least R1.00 a month: Paystack takes no smaller payment.', CODES.PRICE_INVALID);
    }
    const validUntil = parseValidUntil((body ?? {}).validUntil, now);

    const quote = await prisma.$transaction(async (tx) => {
      // One send at a time per request (or organisation, from scratch), so
      // the replacing below sees every open quote.
      const scope = calc.requestId ? `request:${calc.requestId}` : `tenant:${calc.tenantId}`;
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`custom-plan-quote:${scope}`}, 0))`;
      const open = await tx.customPlanQuote.findMany({
        where: { status: { in: [...OPEN_QUOTE_STATUSES] }, ...(calc.requestId ? { requestId: calc.requestId } : { tenantId: calc.tenantId, requestId: null }) },
      });
      for (const old of open) {
        if (await expireWithinTransaction(tx, old.id, now)) continue;
        await tx.customPlanQuote.update({ where: { id: old.id }, data: { status: 'WITHDRAWN', withdrawnAt: now, withdrawnById: actorUserId, withdrawReason: 'Replaced by a new quote.' } });
      }

      const { year, value } = await nextDocumentNumber(tx, QUOTE_NUMBER_SCOPE, now);
      const created = await tx.customPlanQuote.create({
        data: {
          number: formatDocumentNumber(QUOTE_NUMBER_PREFIX, year, value),
          tenantId: calc.tenantId,
          requestId: calc.requestId,
          status: 'SENT',
          lineItems: calc.lineItems as unknown as Prisma.InputJsonValue,
          subtotalCents: calc.subtotalCents,
          finalCents: calc.finalCents,
          adjustmentReason: calc.adjustmentReason,
          planSettings: calc.planSettings as unknown as Prisma.InputJsonValue,
          validUntil,
          sentAt: now,
          sentById: actorUserId,
        },
        include: WITH_TENANT,
      });
      await recordQuoteChange(tx, created, {
        from: null,
        to: 'SENT',
        action: QUOTE_EVENT_ACTIONS.SENT,
        actorUserId,
        audit: ADMIN_AUDIT_ACTIONS.CUSTOM_PLAN_QUOTE_SENT,
        details: {
          requestId: calc.requestId,
          lineItems: calc.lineItems,
          subtotalCents: calc.subtotalCents,
          finalCents: calc.finalCents,
          adjustmentReason: calc.adjustmentReason,
          planSettings: calc.planSettings,
          validUntil,
          replaces: open.map((o) => o.number),
        },
      });
      for (const old of open) {
        const after = await tx.customPlanQuote.findUniqueOrThrow({ where: { id: old.id } });
        if (after.status !== 'WITHDRAWN') continue;
        await tx.customPlanQuote.update({ where: { id: old.id }, data: { replacedById: created.id } });
        await recordQuoteChange(tx, old, {
          from: old.status,
          to: 'WITHDRAWN',
          action: QUOTE_EVENT_ACTIONS.REPLACED,
          actorUserId,
          audit: ADMIN_AUDIT_ACTIONS.CUSTOM_PLAN_QUOTE_WITHDRAWN,
          details: { replacedBy: { id: created.id, number: created.number } },
        });
      }
      return created;
    });

    const emailed = await customPlanQuoteService.emailSent(quote.id);
    return { ...adminView(quote, now), emailed };
  },

  // The quote's email to the customer: the request's contact, else the
  // organisation's address. After commit; never throws.
  emailSent: async (quoteId: string): Promise<boolean> => {
    try {
      const quote = await prisma.customPlanQuote.findUniqueOrThrow({
        where: { id: quoteId },
        include: { tenant: { select: { name: true, email: true } }, request: { select: { contactEmail: true, contactName: true } } },
      });
      const result = await sendEmail(
        buildQuoteSentEmail({
          to: quote.request?.contactEmail ?? quote.tenant.email,
          contactName: quote.request?.contactName ?? null,
          organisationName: quote.tenant.name,
          quoteId: quote.id,
          number: quote.number,
          items: (quote.lineItems as unknown as QuoteLineItem[]).map((i) => ({ label: i.label, quantity: i.quantity })),
          monthlyCents: quote.finalCents,
          validUntil: quote.validUntil,
        })
      );
      if (!result.ok) console.error(`[custom plan quotes] the email for quote ${quote.number} failed: ${result.reason}`);
      return result.ok;
    } catch (err) {
      console.error(`[custom plan quotes] the email for quote ${quoteId} failed:`, err instanceof Error ? err.message : err);
      return false;
    }
  },

  // POST /api/admin/custom-plan-quotes/:id/withdraw { reason? } (super admin).
  withdraw: async (id: string, body: { reason?: unknown } | undefined, actorUserId: string, now: Date = new Date()): Promise<CustomPlanQuoteAdminView> => {
    const reason = reasonOf((body ?? {}).reason, CODES.REASON_INVALID, 'The reason');
    if (!(await quoteRepository.find(id))) throw notFound();
    await settleExpiry(id, now);
    const quote = await prisma.$transaction(async (tx) => {
      await quoteRepository.lock(tx, id);
      const before = (await quoteRepository.find(id, tx))!;
      assertOpen(before, 'withdrawn');
      const after = await tx.customPlanQuote.update({
        where: { id },
        data: { status: 'WITHDRAWN', withdrawnAt: now, withdrawnById: actorUserId, withdrawReason: reason },
        include: WITH_TENANT,
      });
      await recordQuoteChange(tx, before, {
        from: before.status,
        to: 'WITHDRAWN',
        action: QUOTE_EVENT_ACTIONS.WITHDRAWN,
        actorUserId,
        audit: ADMIN_AUDIT_ACTIONS.CUSTOM_PLAN_QUOTE_WITHDRAWN,
        details: { reason },
      });
      return after;
    });
    return adminView(quote, now);
  },

  // POST /api/custom-plan-quotes/:id/decline { reason? } (a tenant admin of
  // the organisation).
  decline: async (actor: QuoteActor, id: string, body: { reason?: unknown } | undefined, now: Date = new Date()): Promise<CustomPlanQuoteTenantView> => {
    const reason = reasonOf((body ?? {}).reason, CODES.REASON_INVALID, 'The reason');
    const found = await quoteRepository.find(id);
    if (!found) throw notFound();
    assertCustomer(actor, found, 'decline');
    await settleExpiry(id, now);
    const quote = await prisma.$transaction(async (tx) => {
      await quoteRepository.lock(tx, id);
      const before = (await quoteRepository.find(id, tx))!;
      assertOpen(before, 'declined');
      const after = await tx.customPlanQuote.update({
        where: { id },
        data: { status: 'DECLINED', declinedAt: now, declinedById: actor.id, declineReason: reason },
      });
      await recordQuoteChange(tx, before, {
        from: before.status,
        to: 'DECLINED',
        action: QUOTE_EVENT_ACTIONS.DECLINED,
        actorUserId: actor.id,
        audit: ADMIN_AUDIT_ACTIONS.CUSTOM_PLAN_QUOTE_DECLINED,
        details: { reason },
      });
      return after;
    });
    return tenantView(quote, now);
  },

  // ── Reads ──

  // GET /api/admin/custom-plan-quotes[?status=&tenantId=&requestId=]: newest
  // first, up to 200. status is the stored one (EXPIRED settles hourly).
  list: async (query: Record<string, unknown>, now: Date = new Date()): Promise<CustomPlanQuoteAdminView[]> => {
    const where: Prisma.CustomPlanQuoteWhereInput = {};
    const status = query['status'];
    if (status !== undefined && status !== '') {
      const all: CustomPlanQuoteStatus[] = ['SENT', 'ACCEPTED', 'PAID', 'EXPIRED', 'WITHDRAWN', 'DECLINED'];
      if (typeof status !== 'string' || !all.includes(status as CustomPlanQuoteStatus)) {
        throw new HttpError(422, `status must be one of ${all.join(', ')}.`, CODES.STATUS_INVALID);
      }
      where.status = status as CustomPlanQuoteStatus;
    }
    if (typeof query['tenantId'] === 'string' && query['tenantId']) where.tenantId = query['tenantId'];
    if (typeof query['requestId'] === 'string' && query['requestId']) where.requestId = query['requestId'];
    const rows = await prisma.customPlanQuote.findMany({ where, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: LIST_MAX, include: WITH_TENANT });
    return rows.map((q) => adminView(q, now));
  },

  // GET /api/admin/custom-plan-quotes/:id: with its history and payments.
  getForAdmin: async (id: string, now: Date = new Date()) => {
    await settleExpiry(id, now);
    const quote = await quoteRepository.find(id);
    if (!quote) throw notFound();
    const [events, payments] = await Promise.all([
      prisma.customPlanQuoteEvent.findMany({ where: { quoteId: id }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] }),
      prisma.customPlanQuotePayment.findMany({ where: { quoteId: id }, orderBy: { purchasedAt: 'asc' } }),
    ]);
    return {
      ...adminView(quote, now),
      history: events.map((e) => ({ action: e.action, from: e.fromStatus, to: e.toStatus, actorUserId: e.actorUserId, details: e.details, at: e.createdAt })),
      payments: payments.map((p) => ({
        id: p.id,
        status: p.status,
        amountCents: p.amountCents,
        currency: p.currency,
        paymentRef: p.paymentRef,
        purchasedAt: p.purchasedAt,
        confirmedAt: p.confirmedAt,
        periodStart: p.periodStart,
        periodEnd: p.periodEnd,
        paidAfterExpiry: p.paidAfterExpiry,
        customTierId: p.customTierId,
      })),
    };
  },

  // GET /api/custom-plan-quotes: the organisation's own, newest first.
  listForTenant: async (actor: QuoteActor, now: Date = new Date()): Promise<CustomPlanQuoteTenantView[]> => {
    if (!actor.tenantId) throw new HttpError(400, 'User has no associated tenant');
    const rows = await prisma.customPlanQuote.findMany({ where: { tenantId: actor.tenantId }, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: LIST_MAX });
    return rows.map((q) => tenantView(q, now));
  },

  // GET /api/custom-plan-quotes/:id: one of the organisation's own, with
  // customTierEndsAt (null until paid; customTierEndsAtOf).
  getForTenant: async (actor: QuoteActor, id: string, now: Date = new Date()): Promise<CustomPlanQuoteTenantView & { customTierEndsAt: Date | null }> => {
    if (!actor.tenantId) throw new HttpError(400, 'User has no associated tenant');
    const quote = await prisma.customPlanQuote.findUnique({ where: { id } });
    if (!quote || quote.tenantId !== actor.tenantId) throw notFound();
    return { ...tenantView(quote, now), customTierEndsAt: await customTierEndsAtOf(quote) };
  },

  tenantView,

  // The hourly sweep (custom-tier-ending.service.ts): every open quote past
  // its valid-until settled as EXPIRED. `tenantIds`: only these (tests).
  expireDue: async (now: Date = new Date(), { tenantIds }: { tenantIds?: string[] } = {}): Promise<number> => {
    const due = await prisma.customPlanQuote.findMany({
      where: { status: { in: [...OPEN_QUOTE_STATUSES] }, validUntil: { lte: now }, ...(tenantIds && { tenantId: { in: tenantIds } }) },
      select: { id: true },
    });
    let expired = 0;
    for (const { id } of due) if (await settleExpiry(id, now)) expired++;
    return expired;
  },
};
