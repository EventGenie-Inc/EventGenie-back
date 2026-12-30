import prisma from '../../shared/prisma/prisma.client.js';
import * as paystackClient from '../../shared/payments/paystack.client.js';
import { PaystackApiError } from '../../shared/payments/paystack.client.js';
import { reportError } from '../../shared/monitoring/error-reporting.js';
import { PAYMENT_TRANSACTION_OPTIONS, withPaymentContext } from '../payment-webhook/payment-context.util.js';
import { ticketOrderRepository, type OrderRow } from './ticket-order.repository.js';
import { ticketOrderConfirmService } from './ticket-order-confirm.service.js';
import { isOpenAttempt } from './duplicate-payment.util.js';

// ─────────────────────────────────────────
//  NOBODY PAID IS LEFT WITHOUT TICKETS (EG-80, Round 2)
//
//  A webhook can be lost, or fail every time Paystack sends it. So every
//  unpaid order is checked with Paystack itself: first a few minutes after
//  checkout, then further and further apart (CHECK_AFTER_MINUTES) until
//  STOP_AFTER_MS past its last attempt, whatever its status: an order that
//  expired or failed can still have been paid. Every reference it ever had
//  is asked about.
//
//  Paid: confirmed by the webhook's own path (confirmWithinTransaction,
//  which does nothing for a reference already handled), so a webhook, the
//  buyer's own page and this sweep together issue tickets once.
//
//  A settled order with another attempt still open is asked about too, as
//  long as an unpaid one (Round 3): the buyer may have paid both, and the
//  organiser then owes the second one back (duplicate-payment.util.ts).
//
//  A HOLD IS GIVEN BACK ONLY HERE, and only once its 30 minutes are up AND
//  Paystack has answered for every reference that it wasn't paid. No answer
//  (Paystack down, a wrong key, a rate limit): the hold stays and it is
//  asked again in a minute. A payment still going through (a bank transfer)
//  keeps it up to STILL_PAYING_GRACE_MS longer.
//
//  Claimed with SKIP LOCKED and a lease, so any number of servers never
//  check one order twice at once, and a server that dies leaves it to the
//  next after LEASE_MS.
// ─────────────────────────────────────────

const MINUTE = 60_000;
export const CHECK_AFTER_MINUTES = [3, 5, 10, 15, 30, 60, 120, 240, 480, 720];
export const STOP_AFTER_MS = 72 * 60 * MINUTE;
export const STILL_PAYING_GRACE_MS = 30 * MINUTE;
const LEASE_MS = 5 * MINUTE;
const BATCH = 40;
const AT_ONCE = 8;
const RUN_FOR_MS = 50_000;

export const firstPaymentCheckAt = (now: Date): Date => new Date(now.getTime() + CHECK_AFTER_MINUTES[0]! * MINUTE);

type Answer = 'paid' | 'failed' | 'not_paid' | 'still_paying' | 'no_answer';

// Paystack's word on one reference. Only its own "no such transaction" is a
// no: a refused key (401) says nothing about the payment.
const ask = async (reference: string): Promise<{ answer: Answer; raw?: Record<string, unknown> }> => {
  try {
    const verified = await paystackClient.verifyTransaction(reference);
    const raw = verified.raw as unknown as Record<string, unknown>;
    if (verified.status === 'success') return { answer: 'paid', raw };
    if (verified.status === 'failed') return { answer: 'failed', raw };
    // "abandoned" is Paystack's word for not paid yet: the buyer may still be
    // on its page. Never a failure here.
    if (['abandoned', 'reversed'].includes(verified.status)) return { answer: 'not_paid' };
    return { answer: 'still_paying' };
  } catch (err) {
    if (err instanceof PaystackApiError && err.kind === 'rejected' && (err.httpStatus === 400 || err.httpStatus === 404)) return { answer: 'not_paid' };
    if (!(err instanceof PaystackApiError)) reportError(err);
    return { answer: 'no_answer' };
  }
};

const isUnpaid = (order: { status: string }): boolean => ['PENDING', 'FAILED', 'EXPIRED'].includes(order.status);

const nextCheck = (order: OrderRow, now: Date): Date | null => {
  const age = now.getTime() - order.payments.at(-1)!.createdAt.getTime();
  const wait = CHECK_AFTER_MINUTES[Math.min(order.paymentCheckCount, CHECK_AFTER_MINUTES.length - 1)]! * MINUTE;
  if (order.holdReleasedAt !== null) return age > STOP_AFTER_MS ? null : new Date(now.getTime() + wait);
  // Holding stock: looked at as soon as its time is up.
  const due = Math.min(now.getTime() + wait, Math.max(order.holdExpiresAt.getTime(), now.getTime() + MINUTE));
  return new Date(due);
};

// Its time is up and Paystack says unpaid: the stock goes back.
const release = (orderId: string, now: Date): Promise<boolean> =>
  prisma.$transaction(async (tx) => {
    await ticketOrderRepository.lock(tx, orderId);
    const order = await tx.ticketOrder.findUnique({ where: { id: orderId } });
    if (!order || order.holdReleasedAt !== null || order.holdExpiresAt > now) return false;
    if (order.status !== 'PENDING' && order.status !== 'FAILED') return false;
    if (order.status === 'PENDING') await tx.ticketOrder.update({ where: { id: orderId }, data: { status: 'EXPIRED' } });
    await ticketOrderConfirmService.releaseHoldWithinTransaction(tx, orderId);
    return true;
  }, PAYMENT_TRANSACTION_OPTIONS);

type Outcome = 'confirmed' | 'expired' | 'waiting';

const check = async (orderId: string, leaseUntil: Date, now: Date): Promise<Outcome> => {
  let order = (await ticketOrderRepository.findById(orderId))!;
  if (!order.payments.some(isOpenAttempt)) {
    await ticketOrderRepository.planPaymentCheck(orderId, leaseUntil, null);
    return 'waiting';
  }
  const settled = !isUnpaid(order);
  const answers: Answer[] = [];
  for (const payment of [...order.payments].reverse()) {
    if (!isOpenAttempt(payment)) continue;
    const { answer, raw } = await ask(payment.reference);
    if (answer === 'paid') {
      await withPaymentContext('sweep', raw!, (ctx) => ticketOrderConfirmService.confirmWithinTransaction(ctx, payment.reference));
      // Its other attempts: a check of their own, planned by the confirmation.
      if (!settled) return 'confirmed';
      continue;
    }
    if (answer === 'failed' && payment.status === 'INITIATED') {
      await withPaymentContext('sweep', raw!, (ctx) => ticketOrderConfirmService.failWithinTransaction(ctx, payment.reference));
    }
    answers.push(answer);
  }
  if (answers.includes('no_answer')) {
    await ticketOrderRepository.planPaymentCheck(orderId, leaseUntil, new Date(now.getTime() + MINUTE));
    return 'waiting';
  }
  if (settled) {
    const fresh = (await ticketOrderRepository.findById(orderId))!;
    await ticketOrderRepository.planPaymentCheck(orderId, leaseUntil, fresh.payments.some(isOpenAttempt) ? nextCheck(fresh, now) : null);
    return 'waiting';
  }
  const stillPaying = answers.includes('still_paying') && now.getTime() < order.holdExpiresAt.getTime() + STILL_PAYING_GRACE_MS;
  const released = !stillPaying && (await release(orderId, now));
  order = (await ticketOrderRepository.findById(orderId))!;
  if (isUnpaid(order)) await ticketOrderRepository.planPaymentCheck(orderId, leaseUntil, nextCheck(order, now));
  return released ? 'expired' : 'waiting';
};

export const ticketPaymentSweepService = {
  // Every order due a check, a batch at a time, for at most RUN_FOR_MS: the
  // rest a minute later.
  runOnce: async (now: Date = new Date(), eventIds?: string[]): Promise<{ checked: number; confirmed: number; expired: number }> => {
    const totals = { checked: 0, confirmed: 0, expired: 0 };
    const started = Date.now();
    while (Date.now() - started < RUN_FOR_MS) {
      const leaseUntil = new Date(now.getTime() + LEASE_MS);
      const due = await ticketOrderRepository.claimPaymentChecks(now, leaseUntil, BATCH, eventIds);
      if (due.length === 0) break;
      const next = due.values();
      const worker = async (): Promise<void> => {
        for (const { id } of next) {
          try {
            const outcome = await check(id, leaseUntil, now);
            totals.checked++;
            if (outcome !== 'waiting') totals[outcome]++;
          } catch (err) {
            // Never given up: asked again in a minute.
            console.error(`[ticket-order] payment check of order ${id} failed:`, err instanceof Error ? err.message : err);
            reportError(err);
            await ticketOrderRepository.planPaymentCheck(id, leaseUntil, new Date(now.getTime() + MINUTE)).catch(() => undefined);
          }
        }
      };
      await Promise.all(Array.from({ length: AT_ONCE }, worker));
    }
    return totals;
  },
};
