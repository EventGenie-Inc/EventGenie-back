import { Prisma, type TicketOrderPayment } from '@prisma/client';

// ─────────────────────────────────────────
//  AN ORDER PAID TWICE (EG-80, Round 3)
//
//  A buyer tries again and then pays both attempts: the second payment sells
//  nothing, but Paystack splits it to the organiser like the first. So it is
//  a payment of its own, on its TicketOrderPayment row (status DUPLICATE),
//  that the organiser owes back: the same emails, statement row and "Mark as
//  refunded" as a payment that came after sell-out (SOLD_OUT). The order and
//  its tickets are untouched by any of it.
// ─────────────────────────────────────────

type DuplicateState = Pick<TicketOrderPayment, 'status' | 'duplicatePaidAt' | 'organiserRefundedOn' | 'takenBackAs'>;

export const isDuplicateRefundDue = (p: DuplicateState): boolean =>
  p.status === 'DUPLICATE' && p.duplicatePaidAt !== null && p.organiserRefundedOn === null && p.takenBackAs === null;

// The same, for a query.
export const DUPLICATE_REFUND_DUE = {
  status: 'DUPLICATE',
  duplicatePaidAt: { not: null },
  organiserRefundedOn: null,
  takenBackAs: null,
} satisfies Prisma.TicketOrderPaymentWhereInput;

// The same, by order (set-join.util.ts).
export const DUPLICATE_REFUNDS_DUE = Prisma.sql`
  SELECT p."orderId" AS "k" FROM "TicketOrderPayment" p
  WHERE p."status" = 'DUPLICATE' AND p."duplicatePaidAt" IS NOT NULL AND p."organiserRefundedOn" IS NULL AND p."takenBackAs" IS NULL`;

// An attempt Paystack could still say was paid.
export const isOpenAttempt = (p: Pick<TicketOrderPayment, 'status'>): boolean => p.status === 'INITIATED' || p.status === 'FAILED';

// Settling an order through one attempt: when its other attempts are next
// asked about (ticket-payment-sweep.service.ts), or null when there are none.
const OTHER_ATTEMPT_CHECK_MS = 3 * 60_000;
export const nextCheckOfOthers = (payments: Pick<TicketOrderPayment, 'status' | 'reference'>[], settledBy: string): Date | null =>
  payments.some((p) => p.reference !== settledBy && isOpenAttempt(p)) ? new Date(Date.now() + OTHER_ATTEMPT_CHECK_MS) : null;
