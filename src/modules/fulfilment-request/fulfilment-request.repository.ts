import { type FulfilmentRequestStatus, type Prisma } from '@prisma/client';
import prisma from '../../shared/prisma/prisma.client.js';

type Db = Prisma.TransactionClient | typeof prisma;

const PLAN_KINDS = ['PLAN_SUBSCRIBE', 'PLAN_UPGRADE'] as const;
// The kinds that hold a period's plan SMS: a subscribe or upgrade, a
// once-off (Round 8) and a custom plan quote's month (Ticket 22), each for
// its own period start.
const PLAN_HOLD_KINDS = [...PLAN_KINDS, 'ONCE_OFF', 'CUSTOM_PLAN'] as const;

const WITH_TENANT = { tenant: { select: { id: true, name: true } } } as const;

export const fulfilmentRequestRepository = {
  create: (db: Db, data: Prisma.FulfilmentRequestUncheckedCreateInput) => db.fulfilmentRequest.create({ data }),

  findBySourceKey: (db: Db, sourceKey: string) => db.fulfilmentRequest.findUnique({ where: { sourceKey } }),

  findById: (id: string, db: Db = prisma) => db.fulfilmentRequest.findUnique({ where: { id }, include: WITH_TENANT }),

  // The row lock mark-replenished takes, so two clicks release once.
  lockRow: async (tx: Prisma.TransactionClient, id: string): Promise<void> => {
    await tx.$queryRaw`SELECT id FROM "FulfilmentRequest" WHERE id = ${id} FOR UPDATE`;
  },

  markFulfilled: (tx: Prisma.TransactionClient, id: string, data: { fulfilledAt: Date; fulfilledById: string; note: string | null }) =>
    tx.fulfilmentRequest.update({ where: { id }, data: { status: 'FULFILLED', ...data } }),

  // Held bought SMS released (its lots usable from now).
  releaseLots: (tx: Prisma.TransactionClient, requestId: string) =>
    tx.messageCreditLot.updateMany({ where: { fulfilmentRequestId: requestId, held: true }, data: { held: false } }),

  // A refunded or charged-back purchase still PROCESSING: CANCELLED.
  cancelForCreditPurchase: (tx: Prisma.TransactionClient, creditPurchaseId: string, now: Date) =>
    tx.fulfilmentRequest.updateMany({ where: { creditPurchaseId, status: 'PROCESSING' }, data: { status: 'CANCELLED', cancelledAt: now } }),

  // A refunded or charged-back subscription: its plan holds still PROCESSING.
  cancelPlanHolds: (tx: Prisma.TransactionClient, tenantId: string, now: Date) =>
    tx.fulfilmentRequest.updateMany({
      where: { tenantId, kind: { in: [...PLAN_KINDS] }, status: 'PROCESSING' },
      data: { status: 'CANCELLED', cancelledAt: now },
    }),

  // A refunded or charged-back once-off purchase still PROCESSING (Round 8).
  cancelForOnceOffPurchase: (tx: Prisma.TransactionClient, onceOffPurchaseId: string, now: Date) =>
    tx.fulfilmentRequest.updateMany({ where: { onceOffPurchaseId, status: 'PROCESSING' }, data: { status: 'CANCELLED', cancelledAt: now } }),

  // A refunded or charged-back custom plan payment still PROCESSING (Ticket 22).
  cancelForCustomPlanPayment: (tx: Prisma.TransactionClient, customPlanPaymentId: string, now: Date) =>
    tx.fulfilmentRequest.updateMany({ where: { customPlanPaymentId, status: 'PROCESSING' }, data: { status: 'CANCELLED', cancelledAt: now } }),

  // Whether the plan's SMS for this period is held (a subscribe, upgrade or
  // once-off in it still PROCESSING). A once-off's periods start on its own
  // dates, so its hold never covers the subscription's periods, nor the
  // other way round.
  isPlanSmsHeld: async (db: Db, tenantId: string, periodStart: Date): Promise<boolean> =>
    (await db.fulfilmentRequest.count({
      where: { tenantId, kind: { in: [...PLAN_HOLD_KINDS] }, status: 'PROCESSING', smsInvolved: true, periodStart },
    })) > 0,

  findForTenant: (tenantId: string, status: FulfilmentRequestStatus | null, take: number) =>
    prisma.fulfilmentRequest.findMany({
      where: { tenantId, ...(status && { status }) },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take,
      include: WITH_TENANT,
    }),

  findProcessing: (take: number) =>
    prisma.fulfilmentRequest.findMany({
      where: { status: 'PROCESSING' },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take,
      include: WITH_TENANT,
    }),

  countProcessing: () => prisma.fulfilmentRequest.count({ where: { status: 'PROCESSING' } }),

  findUsers: (ids: string[]) =>
    ids.length ? prisma.user.findMany({ where: { id: { in: ids } }, select: { id: true, username: true, email: true } }) : Promise.resolve([]),
};
