import { Prisma, type TicketOrderJobKind } from '@prisma/client';
import prisma from '../../shared/prisma/prisma.client.js';

// The queue of ticket-order-job.worker.ts, in the database: the shape of
// EmailSendItem's (email-send.repository.ts), which is tied to invitations.

export interface ClaimedTicketJob {
  id: string;
  orderId: string;
  kind: TicketOrderJobKind;
  recipientUserId: string;
  attempts: number;
  leaseUntil: Date;
}

const ERROR_MAX_LENGTH = 500;
// As findTenantAdminEmails (payment-account.repository.ts).
export const ACTIVE_TENANT_ADMIN = { role: 'TENANT_ADMIN', isActive: true, isArchived: false } as const;
const forEvents = (eventIds: string[] | undefined) => (eventIds ? Prisma.sql`AND "eventId" IN (${Prisma.join(eventIds)})` : Prisma.empty);

export const ticketOrderJobRepository = {
  // In the confirmation's transaction. One of a kind per order, ever.
  enqueue: (tx: Prisma.TransactionClient, order: { id: string; eventId: string }, kind: TicketOrderJobKind) =>
    tx.ticketOrderJob.createMany({ data: [{ orderId: order.id, eventId: order.eventId, kind }], skipDuplicates: true }),

  // Paid after its tickets sold out: e-velope's admins, the buyer and each of
  // the organisation's Tenant Admins are told, once each.
  enqueueSoldOut: async (tx: Prisma.TransactionClient, order: { id: string; eventId: string; tenantId: string }) => {
    const admins = await tx.user.findMany({ where: { tenantId: order.tenantId, ...ACTIVE_TENANT_ADMIN }, select: { id: true } });
    const job = { orderId: order.id, eventId: order.eventId };
    await tx.ticketOrderJob.createMany({
      data: [
        { ...job, kind: 'SOLD_OUT_REFUND_ALERT' },
        { ...job, kind: 'SOLD_OUT_BUYER' },
        ...admins.map((a) => ({ ...job, kind: 'SOLD_OUT_ORGANISER' as const, recipientUserId: a.id })),
      ],
      skipDuplicates: true,
    });
  },

  // An order's second payment: the same three are told, once each for that
  // payment (its id is part of the job's unique key).
  enqueuePaidTwice: async (tx: Prisma.TransactionClient, order: { id: string; eventId: string; tenantId: string }, paymentId: string) => {
    const admins = await tx.user.findMany({ where: { tenantId: order.tenantId, ...ACTIVE_TENANT_ADMIN }, select: { id: true } });
    const job = { orderId: order.id, eventId: order.eventId, recipientUserId: paymentId };
    await tx.ticketOrderJob.createMany({
      data: [
        { ...job, kind: 'PAID_TWICE_REFUND_ALERT' },
        { ...job, kind: 'PAID_TWICE_BUYER' },
        ...admins.map((a) => ({ ...job, kind: 'PAID_TWICE_ORGANISER' as const, recipientUserId: `${paymentId}:${a.id}` })),
      ],
      skipDuplicates: true,
    });
  },

  // Paid orders whose email never went and that have no job: paid on the
  // release before EG-80, or during its deploy.
  enqueueMissing: (eventIds?: string[]) =>
    prisma.$executeRaw`
      INSERT INTO "TicketOrderJob" ("id", "orderId", "eventId", "kind")
      SELECT gen_random_uuid()::text, o."id", o."eventId", 'CONFIRMATION_EMAIL' FROM "TicketOrder" o
      WHERE o."paidAt" IS NOT NULL AND o."confirmationEmailSentAt" IS NULL
        AND (o."status" = 'PAID' OR (o."status" = 'UNDER_REVIEW' AND o."reviewReason" = 'DISPUTE'))
        ${eventIds ? Prisma.sql`AND o."eventId" IN (${Prisma.join(eventIds)})` : Prisma.empty}
        AND NOT EXISTS (SELECT 1 FROM "TicketOrderJob" j WHERE j."orderId" = o."id" AND j."kind" = 'CONFIRMATION_EMAIL')
      LIMIT 200
      ON CONFLICT DO NOTHING`,

  // Up to `limit` due jobs, leased: SKIP LOCKED in a MATERIALIZED CTE, so any
  // number of servers never take the same one. Each take is an attempt.
  claimDue: (now: Date, leaseUntil: Date, limit: number, eventIds?: string[]): Promise<ClaimedTicketJob[]> =>
    prisma.$queryRaw<ClaimedTicketJob[]>`
      WITH due AS MATERIALIZED (
        SELECT "id" FROM "TicketOrderJob"
        WHERE (("status" = 'QUEUED' AND "nextAttemptAt" <= ${now}) OR ("status" = 'SENDING' AND "leaseUntil" < ${now}))
          ${forEvents(eventIds)}
        ORDER BY "nextAttemptAt" ASC, "createdAt" ASC
        LIMIT ${limit}
        FOR UPDATE SKIP LOCKED
      )
      UPDATE "TicketOrderJob" AS j SET "status" = 'SENDING', "leaseUntil" = ${leaseUntil}, "attempts" = j."attempts" + 1
      FROM due WHERE j."id" = due."id"
      RETURNING j."id", j."orderId", j."kind", j."recipientUserId", j."attempts", j."leaseUntil"`,

  // Outcomes, each only while this worker still holds the lease.
  finish: (job: ClaimedTicketJob, status: 'SENT' | 'SKIPPED' | 'FAILED', now: Date, error: string | null = null) =>
    prisma.ticketOrderJob.updateMany({
      where: { id: job.id, status: 'SENDING', leaseUntil: job.leaseUntil },
      data: { status, finishedAt: now, leaseUntil: null, lastError: error?.slice(0, ERROR_MAX_LENGTH) ?? null },
    }),
  retry: (job: ClaimedTicketJob, nextAttemptAt: Date, error: string) =>
    prisma.ticketOrderJob.updateMany({
      where: { id: job.id, status: 'SENDING', leaseUntil: job.leaseUntil },
      data: { status: 'QUEUED', nextAttemptAt, leaseUntil: null, lastError: error.slice(0, ERROR_MAX_LENGTH) },
    }),

  // For the super admin's system health.
  summary: async (now: Date) => {
    const rows = await prisma.$queryRaw<{ waiting: number; sending: number; retrying: number; failed: number; sentLastHour: number; oldestWaitingAt: Date | null }[]>`
      SELECT COUNT(*) FILTER (WHERE "status" = 'QUEUED')::int AS "waiting",
        COUNT(*) FILTER (WHERE "status" = 'SENDING')::int AS "sending",
        COUNT(*) FILTER (WHERE "status" = 'QUEUED' AND "attempts" > 0)::int AS "retrying",
        COUNT(*) FILTER (WHERE "status" = 'FAILED')::int AS "failed",
        COUNT(*) FILTER (WHERE "status" = 'SENT' AND "finishedAt" > ${new Date(now.getTime() - 3_600_000)})::int AS "sentLastHour",
        MIN("createdAt") FILTER (WHERE "status" IN ('QUEUED', 'SENDING')) AS "oldestWaitingAt"
      FROM "TicketOrderJob"
      WHERE "status" IN ('QUEUED', 'SENDING', 'FAILED') OR "finishedAt" > ${new Date(now.getTime() - 3_600_000)}`;
    return rows[0]!;
  },
};
