import { type FulfilmentRequest, type FulfilmentRequestKind, type FulfilmentRequestStatus, type Prisma, type SubscriptionPeriod, type SubscriptionTier } from '@prisma/client';
import prisma from '../../shared/prisma/prisma.client.js';
import { HttpError } from '../../shared/errors/http-error.js';
import { adminAuditService } from '../admin-audit/admin-audit.service.js';
import { ADMIN_AUDIT_ACTIONS } from '../admin-audit/admin-audit.types.js';
import { type WebhookContext } from '../payment-webhook/payment-webhook.types.js';
import { fulfilmentRequestRepository } from './fulfilment-request.repository.js';
import { sendFulfilmentRequestEmail } from './fulfilment-request-email.util.js';
import { describeItems, type CreditItem, type CustomPlanItem, type OnceOffItem, type PlanItem } from './fulfilment-request.types.js';

// ─────────────────────────────────────────
//  SMS FULFILMENT REQUESTS (Ticket 14, Round 7b; decided by Levy, 17 Dec)
//
//  Levy buys SMS stock from the provider by hand, so every credit purchase
//  and every plan subscribe or upgrade reaches him, with a record, and SMS
//  is not usable until he says he has replenished it. Customers are never
//  told why: they see "Processing" (GET /api/credits, sms.processing).
//
//  A request is created, once per source (sourceKey), for:
//    - every successful credit purchase (credit-purchase.service.ts's
//      confirm, in the webhook's transaction);
//    - every plan subscribe or upgrade (subscription.service.ts's
//      subscription.create handler, which the sync uses too). Monthly
//      renewals and downgrades create none.
//    - every paid once-off plan (Round 8, once-off.service.ts's confirm):
//      held like a subscribe, for the once-off's own credit period.
//    - every paid custom plan quote (Ticket 22, custom-plan-quote-payment
//      .service.ts's confirm): held like a once-off, for the custom tier's
//      first credit period.
//  No SMS involved: AUTO_APPROVED, everything credited at once. SMS involved:
//  PROCESSING. Bought SMS is a held lot (MessageCreditLot.held), shown, not
//  usable; on a subscribe or upgrade, the plan's SMS for that credit period
//  (periodStart) is held. Everything else in the purchase is usable at once.
//  The next period's plan SMS is never held.
//
//  "Mark as replenished" (super admin): FULFILLED, the held SMS released, an
//  audit entry; under the request's row lock, so two clicks release once. A
//  full refund or lost chargeback of a PROCESSING request: CANCELLED, its
//  pending SMS removed (credit-purchase.service.ts's take back; a
//  subscription's ends the plan). Requests are never deleted.
//
//  Every request emails the admin addresses after commit (an account email,
//  no credits used): the organisation, what was bought, the amount, the
//  status and a link to the organisation in the super admin.
// ─────────────────────────────────────────

export const FULFILMENT_NOT_PROCESSING = 'FULFILMENT_NOT_PROCESSING';
export const FULFILMENT_REQUEST_INVALID = 'FULFILMENT_REQUEST_INVALID';

const STATUSES: FulfilmentRequestStatus[] = ['AUTO_APPROVED', 'PROCESSING', 'FULFILLED', 'CANCELLED'];
const NOTE_MAX = 1000;
const LIST_MAX = 200;

export interface FulfilmentRequestView {
  id: string;
  tenantId: string;
  tenantName: string;
  kind: FulfilmentRequestKind;
  status: FulfilmentRequestStatus;
  description: string;
  items: Prisma.JsonValue;
  plan: { tier: SubscriptionTier; period: SubscriptionPeriod } | null;
  smsInvolved: boolean;
  // Bought SMS, or the plan's SMS a period (null with smsInvolved: unlimited).
  smsQuantity: number | null;
  periodStart: string | null;
  amountCents: number;
  currency: string;
  paymentRef: string | null;
  boughtBy: { id: string; name: string; email: string } | null;
  createdAt: string;
  fulfilledAt: string | null;
  fulfilledBy: { id: string; name: string; email: string } | null;
  note: string | null;
  cancelledAt: string | null;
}

type RowWithTenant = FulfilmentRequest & { tenant: { id: string; name: string } };

const toViews = async (rows: RowWithTenant[]): Promise<FulfilmentRequestView[]> => {
  const ids = [...new Set(rows.flatMap((r) => [r.boughtById, r.fulfilledById]).filter((id): id is string => !!id))];
  const users = new Map((await fulfilmentRequestRepository.findUsers(ids)).map((u) => [u.id, { id: u.id, name: u.username, email: u.email }]));
  return rows.map((r) => ({
    id: r.id,
    tenantId: r.tenantId,
    tenantName: r.tenant.name,
    kind: r.kind,
    status: r.status,
    description: describeItems(r.items),
    items: r.items,
    plan: r.planTier && r.planPeriod ? { tier: r.planTier, period: r.planPeriod } : null,
    smsInvolved: r.smsInvolved,
    smsQuantity: r.smsQuantity,
    periodStart: r.periodStart?.toISOString() ?? null,
    amountCents: r.amountCents,
    currency: r.currency,
    paymentRef: r.paymentRef,
    boughtBy: r.boughtById ? users.get(r.boughtById) ?? null : null,
    createdAt: r.createdAt.toISOString(),
    fulfilledAt: r.fulfilledAt?.toISOString() ?? null,
    fulfilledBy: r.fulfilledById ? users.get(r.fulfilledById) ?? null : null,
    note: r.note,
    cancelledAt: r.cancelledAt?.toISOString() ?? null,
  }));
};

const parseStatus = (value: unknown): FulfilmentRequestStatus | null => {
  if (value === undefined || value === null || value === '') return null;
  if (typeof value === 'string' && (STATUSES as string[]).includes(value)) return value as FulfilmentRequestStatus;
  throw new HttpError(422, `status must be one of ${STATUSES.join(', ')}.`, FULFILMENT_REQUEST_INVALID);
};

const parseNote = (body: unknown): string | null => {
  const note = body && typeof body === 'object' ? (body as Record<string, unknown>)['note'] : undefined;
  if (note === undefined || note === null) return null;
  if (typeof note !== 'string') throw new HttpError(422, 'The note must be text.', FULFILMENT_REQUEST_INVALID);
  const trimmed = note.trim();
  if (trimmed.length > NOTE_MAX) throw new HttpError(422, `The note can be at most ${NOTE_MAX} characters.`, FULFILMENT_REQUEST_INVALID);
  return trimmed || null;
};

const emailAfterCommit = (ctx: Pick<WebhookContext, 'after'>, requestId: string): void => {
  ctx.after(async () => {
    await sendFulfilmentRequestEmail(requestId);
  });
};

export const fulfilmentRequestService = {
  // A paid credit purchase (in the webhook's transaction, before its lots are
  // created): its request, PROCESSING when it includes SMS. The caller holds
  // the SMS lots when it is. Once per purchase.
  createForCreditPurchase: async (
    ctx: Pick<WebhookContext, 'tx' | 'after'>,
    purchase: { id: string; tenantId: string; createdById: string | null; amountCents: number; currency: string; paymentRef: string | null },
    items: CreditItem[]
  ): Promise<FulfilmentRequest> => {
    const sourceKey = `credits:${purchase.id}`;
    const existing = await fulfilmentRequestRepository.findBySourceKey(ctx.tx, sourceKey);
    if (existing) return existing;
    const sms = items.filter((i) => i.creditType === 'SMS').reduce((n, i) => n + i.quantity, 0);
    const request = await fulfilmentRequestRepository.create(ctx.tx, {
      tenantId: purchase.tenantId,
      kind: 'CREDIT_PURCHASE',
      status: sms > 0 ? 'PROCESSING' : 'AUTO_APPROVED',
      sourceKey,
      creditPurchaseId: purchase.id,
      boughtById: purchase.createdById,
      items: items as unknown as Prisma.InputJsonValue,
      smsInvolved: sms > 0,
      smsQuantity: sms > 0 ? sms : null,
      amountCents: purchase.amountCents,
      currency: purchase.currency,
      paymentRef: purchase.paymentRef,
    });
    emailAfterCommit(ctx, request.id);
    return request;
  },

  // A plan subscribe or upgrade (subscription.create, in its transaction).
  // SMS involved when the new plan has SMS (switched on, and not 0 a
  // period): PROCESSING, and that period's plan SMS held. Once per
  // subscription.
  createForPlan: async (
    ctx: Pick<WebhookContext, 'tx' | 'after'>,
    input: {
      tenantId: string;
      kind: Extract<FulfilmentRequestKind, 'PLAN_SUBSCRIBE' | 'PLAN_UPGRADE'>;
      subscriptionCode: string;
      tier: SubscriptionTier;
      period: SubscriptionPeriod;
      smsEnabled: boolean;
      smsAllowance: number | null;
      periodStart: Date;
      amountCents: number;
      paymentRef: string | null;
      boughtById: string | null;
    }
  ): Promise<FulfilmentRequest> => {
    const sourceKey = `subscription:${input.subscriptionCode}`;
    const existing = await fulfilmentRequestRepository.findBySourceKey(ctx.tx, sourceKey);
    if (existing) return existing;
    const smsInvolved = input.smsEnabled && input.smsAllowance !== 0;
    const item: PlanItem = { plan: { tier: input.tier, period: input.period, smsAllowance: input.smsAllowance, smsEnabled: input.smsEnabled } };
    const request = await fulfilmentRequestRepository.create(ctx.tx, {
      tenantId: input.tenantId,
      kind: input.kind,
      status: smsInvolved ? 'PROCESSING' : 'AUTO_APPROVED',
      sourceKey,
      boughtById: input.boughtById,
      items: [item] as unknown as Prisma.InputJsonValue,
      planTier: input.tier,
      planPeriod: input.period,
      smsInvolved,
      smsQuantity: smsInvolved ? input.smsAllowance : null,
      periodStart: input.periodStart,
      amountCents: input.amountCents,
      paymentRef: input.paymentRef,
    });
    emailAfterCommit(ctx, request.id);
    return request;
  },

  // A paid once-off (Round 8; once-off.service.ts's confirm, in the webhook's
  // transaction): like a subscribe. SMS involved when the tier has SMS
  // (switched on, and not 0 a period): PROCESSING, and the plan's SMS of the
  // credit period starting at `periodStart` (the first 30-day block the
  // purchase granted) held until it is marked replenished. Once per purchase.
  createForOnceOff: async (
    ctx: Pick<WebhookContext, 'tx' | 'after'>,
    purchase: { id: string; tenantId: string; createdById: string | null; tier: SubscriptionTier; amountCents: number; currency: string; paymentRef: string | null },
    input: { kind: OnceOffItem['onceOff']['kind']; startsAt: Date; endsAt: Date; smsEnabled: boolean; smsAllowance: number | null }
  ): Promise<FulfilmentRequest> => {
    const sourceKey = `once-off:${purchase.id}`;
    const existing = await fulfilmentRequestRepository.findBySourceKey(ctx.tx, sourceKey);
    if (existing) return existing;
    const smsInvolved = input.smsEnabled && input.smsAllowance !== 0;
    const item: OnceOffItem = {
      onceOff: {
        tier: purchase.tier,
        kind: input.kind,
        startsAt: input.startsAt.toISOString(),
        endsAt: input.endsAt.toISOString(),
        smsAllowance: input.smsAllowance,
        smsEnabled: input.smsEnabled,
      },
    };
    const request = await fulfilmentRequestRepository.create(ctx.tx, {
      tenantId: purchase.tenantId,
      kind: 'ONCE_OFF',
      status: smsInvolved ? 'PROCESSING' : 'AUTO_APPROVED',
      sourceKey,
      onceOffPurchaseId: purchase.id,
      boughtById: purchase.createdById,
      items: [item] as unknown as Prisma.InputJsonValue,
      planTier: purchase.tier,
      smsInvolved,
      smsQuantity: smsInvolved ? input.smsAllowance : null,
      periodStart: input.startsAt,
      amountCents: purchase.amountCents,
      currency: purchase.currency,
      paymentRef: purchase.paymentRef,
    });
    emailAfterCommit(ctx, request.id);
    return request;
  },

  // A custom plan quote's month paid (Ticket 22; custom-plan-quote-payment
  // .service.ts's confirm, in the webhook's transaction): like a once-off.
  // SMS involved when the quote's plan has SMS (switched on, and not 0 a
  // period): PROCESSING, and the plan's SMS of the credit period starting
  // at `periodStart` (the custom tier's assignment, its first period) held
  // until it is marked replenished. Everything else applies at once. Once
  // per payment.
  createForCustomPlan: async (
    ctx: Pick<WebhookContext, 'tx' | 'after'>,
    payment: { id: string; tenantId: string; createdById: string | null; amountCents: number; currency: string; paymentRef: string | null },
    input: { quoteNumber: string; customTierId: string; periodStart: Date; periodEnd: Date; smsEnabled: boolean; smsAllowance: number | null }
  ): Promise<FulfilmentRequest> => {
    const sourceKey = `custom-plan:${payment.id}`;
    const existing = await fulfilmentRequestRepository.findBySourceKey(ctx.tx, sourceKey);
    if (existing) return existing;
    const smsInvolved = input.smsEnabled && input.smsAllowance !== 0;
    const item: CustomPlanItem = {
      customPlan: {
        quoteNumber: input.quoteNumber,
        customTierId: input.customTierId,
        startsAt: input.periodStart.toISOString(),
        endsAt: input.periodEnd.toISOString(),
        smsAllowance: input.smsAllowance,
        smsEnabled: input.smsEnabled,
      },
    };
    const request = await fulfilmentRequestRepository.create(ctx.tx, {
      tenantId: payment.tenantId,
      kind: 'CUSTOM_PLAN',
      status: smsInvolved ? 'PROCESSING' : 'AUTO_APPROVED',
      sourceKey,
      customPlanPaymentId: payment.id,
      boughtById: payment.createdById,
      items: [item] as unknown as Prisma.InputJsonValue,
      smsInvolved,
      smsQuantity: smsInvolved ? input.smsAllowance : null,
      periodStart: input.periodStart,
      amountCents: payment.amountCents,
      currency: payment.currency,
      paymentRef: payment.paymentRef,
    });
    emailAfterCommit(ctx, request.id);
    return request;
  },

  cancelForCustomPlanPayment: async (tx: Prisma.TransactionClient, customPlanPaymentId: string, now: Date = new Date()): Promise<number> =>
    (await fulfilmentRequestRepository.cancelForCustomPlanPayment(tx, customPlanPaymentId, now)).count,

  cancelForOnceOffPurchase: async (tx: Prisma.TransactionClient, onceOffPurchaseId: string, now: Date = new Date()): Promise<number> =>
    (await fulfilmentRequestRepository.cancelForOnceOffPurchase(tx, onceOffPurchaseId, now)).count,

  // A full refund or lost chargeback (payment-adjustment.service.ts, in its
  // transaction): a PROCESSING request becomes CANCELLED. Its pending SMS
  // goes with the purchase's unused credits (credit-purchase.service.ts).
  cancelForCreditPurchase: async (tx: Prisma.TransactionClient, creditPurchaseId: string, now: Date = new Date()): Promise<number> =>
    (await fulfilmentRequestRepository.cancelForCreditPurchase(tx, creditPurchaseId, now)).count,

  cancelPlanHolds: async (tx: Prisma.TransactionClient, tenantId: string, now: Date = new Date()): Promise<number> =>
    (await fulfilmentRequestRepository.cancelPlanHolds(tx, tenantId, now)).count,

  isPlanSmsHeld: fulfilmentRequestRepository.isPlanSmsHeld,

  // POST /api/admin/fulfilment-requests/:id/mark-replenished { note? }.
  // PROCESSING: FULFILLED, the held SMS released, audited. Already FULFILLED:
  // as it is (nothing released or audited twice). AUTO_APPROVED or
  // CANCELLED: 409.
  markReplenished: async (id: string, actorUserId: string, body: unknown, now: Date = new Date()): Promise<{ request: FulfilmentRequestView; alreadyFulfilled: boolean }> => {
    const note = parseNote(body);
    const alreadyFulfilled = await prisma.$transaction(async (tx) => {
      const found = await fulfilmentRequestRepository.findById(id, tx);
      if (!found) throw new HttpError(404, 'Request not found');
      await fulfilmentRequestRepository.lockRow(tx, id);
      const current = (await fulfilmentRequestRepository.findById(id, tx))!;
      if (current.status === 'FULFILLED') return true;
      if (current.status !== 'PROCESSING') {
        throw new HttpError(409, `This request is ${current.status === 'CANCELLED' ? 'cancelled' : 'already credited (no SMS to replenish)'}.`, FULFILMENT_NOT_PROCESSING);
      }
      await fulfilmentRequestRepository.markFulfilled(tx, id, { fulfilledAt: now, fulfilledById: actorUserId, note });
      const released = await fulfilmentRequestRepository.releaseLots(tx, id);
      await adminAuditService.record(
        {
          actorUserId,
          tenantId: current.tenantId,
          action: ADMIN_AUDIT_ACTIONS.FULFILMENT_REQUEST_FULFILLED,
          details: { requestId: id, kind: current.kind, smsQuantity: current.smsQuantity, lotsReleased: released.count, note },
        },
        tx
      );
      return false;
    });
    const row = (await fulfilmentRequestRepository.findById(id))!;
    const [view] = await toViews([row]);
    return { request: view!, alreadyFulfilled };
  },

  // GET /api/admin/tenants/:tenantId/fulfilment-requests[?status=]: newest
  // first (up to 200).
  listForTenant: async (tenantId: string, query: Record<string, unknown>): Promise<FulfilmentRequestView[]> =>
    toViews(await fulfilmentRequestRepository.findForTenant(tenantId, parseStatus(query['status']), LIST_MAX)),

  // GET /api/admin/fulfilment-requests/processing: every organisation's,
  // newest first (up to 200), and how many there are (the dashboard).
  listProcessing: async (): Promise<{ count: number; items: FulfilmentRequestView[] }> => {
    const [count, rows] = await Promise.all([fulfilmentRequestRepository.countProcessing(), fulfilmentRequestRepository.findProcessing(LIST_MAX)]);
    return { count, items: await toViews(rows) };
  },

  countProcessing: fulfilmentRequestRepository.countProcessing,
};
