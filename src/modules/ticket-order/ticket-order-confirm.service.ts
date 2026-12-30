import crypto from 'crypto';
import { type IssuedTicketStatus, type Prisma, type TicketCancelReasonCode } from '@prisma/client';
import { checkAmount, paidAtOf, transactionIdOf } from '../../shared/payments/paystack-payload.util.js';
import { paymentLedgerService } from '../payment-ledger/payment-ledger.service.js';
import { paymentAlertService } from '../payment-alert/payment-alert.service.js';
import { recordAmountMismatch, recordDuplicatePayment, recordUngrantedPayment, formatRand, isTicketLoss } from '../payment-reconciliation/payment-mismatch.util.js';
import { paymentReconciliationRepository } from '../payment-reconciliation/payment-reconciliation.repository.js';
import { type WebhookContext } from '../payment-webhook/payment-webhook.types.js';
import { runPostCommit, type PostCommitWork } from '../payment-webhook/payment-context.util.js';
import { ticketOrderRepository, type OrderRow } from './ticket-order.repository.js';
import { orderMoney, paystackChargeOf } from './ticket-order-money.util.js';
import { ticketOrderJobRepository } from './ticket-order-job.repository.js';
import { ticketOrderJobWorker } from './ticket-order-job.worker.js';
import { ticketStockRepository, type StockLine } from './ticket-stock.repository.js';
import { buyerGuestService } from './buyer-guest.service.js';
import { nextCheckOfOthers } from './duplicate-payment.util.js';
import { attendingCount } from '../event-day/attending-count.js';

// ─────────────────────────────────────────
//  CONFIRMING A TICKET ORDER (ticket sales Round B; STEERING "Ticket sales")
//
//  charge.success (the webhook) and a verify (the order status page) both
//  come here, inside one transaction with the order's row locked, so two
//  arriving together confirm it once. By the paid reference:
//   - a reference already handled: nothing (a redelivery);
//   - the order already paid through ANOTHER reference: a second payment
//     (duplicate-payment.util.ts), no tickets, the order untouched. Paystack
//     paid it to the organiser, who owes it back: the same three are told as
//     for SOLD_OUT, by the queue;
//   - the amount, currency, subaccount or split not the order's snapshot:
//     UNDER_REVIEW (PAYMENT_MISMATCH), alerted, no tickets, its stock freed;
//   - paid after its hold was given back, with too little stock left for it
//     (EG-80): UNDER_REVIEW (SOLD_OUT), no tickets. The buyer, the
//     organisation's Tenant Admins (the refund is theirs to pay) and the
//     super admin are told, by the queue;
//   - otherwise PAID: the hold becomes sold stock (or, after it was given
//     back, new stock if there is enough), one IssuedTicket per
//     unit with a short number, and the ledger: TICKET_PAYMENT_SUCCEEDED with
//     Paystack's actual fee and its difference from the calculated one, and
//     COMMISSION_TAKEN. A real loss (Paystack's fee above e-velope's whole
//     charge) is a NEGATIVE_NET PaymentMismatch and an alert; a fee that
//     only eats into the commission is the fee difference, totalled daily.
//  The buyer becomes a guest of the event (buyer-guest.service.ts), in the
//  same transaction.
//
//  SHORT (EG-80): the payment, the tickets' rows and codes, and a job for the
//  background queue (ticket-order-job.worker.ts), then Paystack is answered.
//  The PDF and the emails are the queue's. Rows are locked in the one order
//  ticket-stock.repository.ts sets, the stock last.
// ─────────────────────────────────────────

export type TicketConfirmOutcome = 'confirmed' | 'already_handled' | 'not_found' | 'under_review' | 'duplicate' | 'sold_out';

// The order's reviewReason when its tickets were gone by the time it was paid.
export const SOLD_OUT = 'SOLD_OUT';

// Paystack's subaccount on a split payment: { subaccount_code } or a bare code.
const subaccountOf = (data: Record<string, unknown>): string | null => {
  const sub = data['subaccount'];
  if (typeof sub === 'string') return sub || null;
  if (sub && typeof sub === 'object') {
    const code = (sub as Record<string, unknown>)['subaccount_code'];
    return typeof code === 'string' ? code : null;
  }
  return null;
};

// What the subaccount received and the charge kept, when Paystack says.
const splitOf = (data: Record<string, unknown>): { subaccountCents: number | null; transactionChargeCents: number | null; bearer: string | null } => {
  const split = data['fees_split'];
  if (!split || typeof split !== 'object') return { subaccountCents: null, transactionChargeCents: null, bearer: null };
  const s = split as Record<string, unknown>;
  const params = (s['params'] && typeof s['params'] === 'object' ? s['params'] : {}) as Record<string, unknown>;
  const num = (v: unknown): number | null => (typeof v === 'number' ? v : typeof v === 'string' && /^\d+$/.test(v) ? Number(v) : null);
  return { subaccountCents: num(s['subaccount']), transactionChargeCents: num(params['transaction_charge']), bearer: typeof params['bearer'] === 'string' ? params['bearer'] : null };
};

// What the subaccount's share may be. Guests pay the fees: exactly the
// tickets' price. The organiser pays (EG-63): the price less e-velope's
// charge, and less Paystack's fee. Paystack's docs don't say whether the
// share it reports is before or after its own fee, so either is right; a
// paid buyer is never held up over it (bearer is checked on its own).
const expectedShares = (order: OrderRow, actualFeeCents: number | null): number[] => {
  if (order.feePayer === 'GUESTS') return [order.subtotalCents];
  const beforeFee = order.totalCents - paystackChargeOf(order);
  return [beforeFee - (actualFeeCents ?? order.processingFeeCents), beforeFee];
};

const feesOf = (data: Record<string, unknown>): number | null => (typeof data['fees'] === 'number' ? (data['fees'] as number) : null);

// "TK-7QK4-M2XP": no 0/O, 1/I/L. 32^8 ≈ 10^12 per prefix; unique index too.
const NUMBER_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
const newTicketNumber = (): string => {
  const bytes = crypto.randomBytes(8);
  const chars = [...bytes].map((b) => NUMBER_ALPHABET[b % NUMBER_ALPHABET.length]).join('');
  return `TK-${chars.slice(0, 4)}-${chars.slice(4)}`;
};

const releaseHoldWithinTransaction = async (tx: Prisma.TransactionClient, orderId: string): Promise<void> => {
  const order = await tx.ticketOrder.findUnique({ where: { id: orderId }, include: { items: true } });
  if (!order || order.holdReleasedAt !== null) return;
  await tx.ticketOrder.update({ where: { id: orderId }, data: { holdReleasedAt: new Date() } });
  await ticketStockRepository.release(tx, order.eventId, order.items);
};

// The tickets of an order that are still VALID become `status`, freeing
// their places. Returns how many were voided.
const voidTickets = async (
  tx: Prisma.TransactionClient,
  order: OrderRow,
  status: Exclude<IssuedTicketStatus, 'VALID'>,
  ticketIds: string[] | null,
  extra: { cancelReason?: string; cancelledByUserId?: string; cancelReasonCode?: TicketCancelReasonCode; refundRecordId?: string } = {}
): Promise<string[]> => {
  const targets = order.tickets.filter((t) => t.status === 'VALID' && (ticketIds === null || ticketIds.includes(t.id)));
  if (targets.length === 0) return [];
  const now = new Date();
  // Before their invite is touched or the stock is: the one lock order. The
  // event is shared first: the rows written after this name it too.
  await tx.$queryRaw`SELECT "id" FROM "Event" WHERE "id" = ${order.eventId} FOR KEY SHARE`;
  // An invited guest with no ticket left counts by their own reply again.
  const attending = await attendingCount.begin(tx, order.eventId, order.guestId ? [order.guestId] : []);
  await tx.issuedTicket.updateMany({
    where: { id: { in: targets.map((t) => t.id) }, status: 'VALID' },
    data: { status, voidedAt: now, ...extra },
  });
  // The buyer's guest (Ticket 9, Round A): a purchase-created guest whose
  // last valid ticket this was is now not attending (buyer-guest.service.ts).
  if (order.guestId) await buyerGuestService.syncWithinTransaction(tx, order.guestId);
  const freed = order.items
    .map((i): StockLine => ({ ...i, quantity: targets.filter((t) => t.orderItemId === i.id).length }))
    .filter((l) => l.quantity > 0);
  await ticketStockRepository.unsell(tx, order.eventId, freed, await attending.delta());
  return targets.map((t) => t.id);
};

export const ticketOrderConfirmService = {
  releaseHoldWithinTransaction,
  voidTickets,

  confirmWithinTransaction: async (ctx: WebhookContext, reference: string): Promise<{ outcome: TicketConfirmOutcome }> => {
    const { tx, data } = ctx;
    const payment = await ticketOrderRepository.findPaymentByReference(reference, tx);
    if (!payment) return { outcome: 'not_found' };
    await ticketOrderRepository.lock(tx, payment.orderId);
    const order = (await ticketOrderRepository.findById(payment.orderId, tx))!;
    const current = order.payments.find((p) => p.reference === reference)!;
    if (current.status === 'SUCCEEDED' || current.status === 'DUPLICATE' || current.status === 'MISMATCH') return { outcome: 'already_handled' };

    const transactionId = transactionIdOf(data);
    const occurredAt = paidAtOf(data);

    // Paid already, through another reference: a second payment.
    if (order.paidReference && order.paidReference !== reference) {
      await tx.ticketOrderPayment.update({
        where: { id: current.id },
        data: { status: 'DUPLICATE', duplicatePaidAt: occurredAt ?? new Date(), paystackTransactionId: transactionId, actualFeeCents: feesOf(data) },
      });
      await recordDuplicatePayment(ctx, {
        product: 'TICKET',
        reference,
        transactionId,
        tenantId: order.tenantId,
        eventId: order.eventId,
        relatedType: 'TicketOrder',
        relatedId: order.id,
        amountCents: order.totalCents,
        currency: order.currency,
        ...(occurredAt && { occurredAt }),
        duplicates: { reference: order.paidReference, relatedId: order.id, description: `ticket order ${order.id} for this event` },
        alert: 'queued',
      });
      await ticketOrderJobRepository.enqueuePaidTwice(tx, order, current.id);
      ctx.after(async () => ticketOrderJobWorker.wake());
      return { outcome: 'duplicate' };
    }

    // Settled by this payment, whatever comes of it: its other attempts could
    // still be paid too, and a webhook can be lost.
    const paymentCheckDueAt = nextCheckOfOthers(order.payments, reference);

    // The money, the subaccount and the split, against the snapshot.
    const amount = checkAmount(data, order.totalCents, order.currency);
    const subaccount = subaccountOf(data);
    const split = splitOf(data);
    const splitProblems: string[] = [];
    if (subaccount !== order.subaccountCode) splitProblems.push(`subaccount ${subaccount ?? 'missing'}, expected ${order.subaccountCode}`);
    const shares = expectedShares(order, feesOf(data));
    if (split.subaccountCents !== null && !shares.includes(split.subaccountCents)) {
      splitProblems.push(`subaccount share ${split.subaccountCents}, expected ${shares.join(' or ')}`);
    }
    if (order.feePayer === 'ORGANISER' && split.bearer !== null && split.bearer !== 'subaccount') {
      splitProblems.push(`Paystack's fee paid by ${split.bearer}, expected subaccount`);
    }
    if (split.transactionChargeCents !== null && split.transactionChargeCents !== paystackChargeOf(order)) {
      splitProblems.push(`transaction charge ${split.transactionChargeCents}, expected ${paystackChargeOf(order)}`);
    }

    if (!amount.ok || splitProblems.length > 0) {
      await tx.ticketOrderPayment.update({ where: { id: current.id }, data: { status: 'MISMATCH' } });
      await tx.ticketOrder.update({
        where: { id: order.id },
        data: { status: 'UNDER_REVIEW', reviewReason: 'PAYMENT_MISMATCH', paidReference: reference, paystackTransactionId: transactionId, paymentCheckDueAt },
      });
      if (!amount.ok) {
        await recordAmountMismatch(ctx, {
          product: 'TICKET',
          reference,
          transactionId,
          tenantId: order.tenantId,
          eventId: order.eventId,
          relatedType: 'TicketOrder',
          relatedId: order.id,
          check: amount,
        });
      } else {
        await paymentLedgerService.record(
          {
            type: 'PAYMENT_AMOUNT_MISMATCH',
            amountCents: order.totalCents,
            currency: order.currency,
            tenantId: order.tenantId,
            eventId: order.eventId,
            paystackReference: reference,
            paystackTransactionId: transactionId,
            relatedType: 'TicketOrder',
            relatedId: order.id,
            payload: { product: 'TICKET', reason: 'SPLIT_MISMATCH', problems: splitProblems, provider: ctx.payload } as unknown as Prisma.InputJsonValue,
          },
          tx
        );
        await paymentReconciliationRepository.createMismatch(
          {
            source: 'WEBHOOK',
            kind: 'SPLIT_MISMATCH',
            paystackReference: reference,
            paystackTransactionId: transactionId,
            tenantId: order.tenantId,
            eventId: order.eventId,
            expectedAmountCents: shares[0]!,
            actualAmountCents: split.subaccountCents,
            currency: order.currency,
            details: { product: 'TICKET', relatedType: 'TicketOrder', relatedId: order.id, problems: splitProblems },
          },
          tx
        );
        ctx.after(async () => {
          await paymentAlertService.send({
            kind: 'AMOUNT_MISMATCH',
            subject: "A ticket payment's split didn't match its order",
            lines: [
              'The payment was recorded and the order is under review: no tickets were issued.',
              "Check the payment in Paystack's dashboard, and refund it there if needed.",
            ],
            facts: [`Reference: ${reference}`, `Order: ${order.id}`, `Event: ${order.eventId}`, ...splitProblems],
          });
        });
      }
      await releaseHoldWithinTransaction(tx, order.id);
      return { outcome: 'under_review' };
    }

    // ── Paid ──
    // The hold still stands (past its 30 minutes too: it is only given back
    // once Paystack has said unpaid), or it was given back and there may be
    // nothing left.
    const fromHold = order.holdReleasedAt === null;
    const buyer = await buyerGuestService.lockBuyer(tx, order);
    if (!fromHold) await ticketStockRepository.ensureDayCountsWithin(tx, order.eventId, order.items);
    // A buyer who had replied: their tickets count from now on, not the reply.
    const attending = buyer || order.guestId ? await attendingCount.begin(tx, order.eventId, [order.guestId ?? buyer!.id]) : null;
    if (!fromHold && (await ticketStockRepository.sellIfRoom(tx, order.eventId, order.items)) !== null) {
      await tx.ticketOrderPayment.update({ where: { id: current.id }, data: { status: 'SUCCEEDED' } });
      await tx.ticketOrder.update({
        where: { id: order.id },
        data: {
          status: 'UNDER_REVIEW',
          // No paidAt: nothing was sold. The payout statement lists it from
          // soldOutPaidAt, since Paystack did pay the organiser.
          reviewReason: SOLD_OUT,
          soldOutPaidAt: occurredAt ?? new Date(),
          paidReference: reference,
          paystackTransactionId: transactionId,
          actualFeeCents: feesOf(data),
          paymentCheckDueAt,
        },
      });
      await recordUngrantedPayment(ctx, {
        product: 'TICKET',
        reference,
        transactionId,
        tenantId: order.tenantId,
        eventId: order.eventId,
        relatedType: 'TicketOrder',
        relatedId: order.id,
        amountCents: order.totalCents,
        currency: order.currency,
        ...(occurredAt && { occurredAt }),
        reason: 'It was paid after its 30-minute hold had run out, and its tickets had sold out meanwhile.',
        alert: 'queued',
      });
      await ticketOrderJobRepository.enqueueSoldOut(tx, order);
      ctx.after(async () => ticketOrderJobWorker.wake());
      return { outcome: 'sold_out' };
    }

    let index = 0;
    const count = order.items.reduce((sum, i) => sum + i.quantity, 0);
    await tx.issuedTicket.createMany({
      data: order.items.flatMap((item) =>
        Array.from({ length: item.quantity }, () => ({
          orderId: order.id,
          eventId: order.eventId,
          ticketTypeId: item.ticketTypeId,
          orderItemId: item.id,
          number: newTicketNumber(),
          indexInOrder: ++index,
        }))
      ),
    });

    const actualFeeCents = feesOf(data);
    const now = new Date();
    await tx.ticketOrderPayment.update({ where: { id: current.id }, data: { status: 'SUCCEEDED' } });
    await tx.ticketOrder.update({
      where: { id: order.id },
      data: {
        status: 'PAID',
        reviewReason: null,
        paidAt: occurredAt ?? now,
        paidReference: reference,
        paystackTransactionId: transactionId,
        actualFeeCents,
        holdReleasedAt: order.holdReleasedAt ?? now,
        paymentCheckDueAt,
      },
    });
    // The buyer becomes a guest of the event, with their tickets (Ticket 9,
    // Round A): only here, once the payment is confirmed, in this same
    // transaction, so a redelivered webhook or a verify racing it (the
    // reference already handled, above) never makes a second guest.
    await buyerGuestService.linkWithinTransaction(tx, order, buyer, now);

    const feeDifferenceCents = actualFeeCents === null ? null : actualFeeCents - order.processingFeeCents;
    // e-velope's net beyond its commission: its charge, less the commission,
    // less what Paystack actually took (nothing of e-velope's when the
    // organiser's subaccount pays Paystack, EG-63).
    const evelopePaidCents = order.feePayer === 'ORGANISER' ? 0 : actualFeeCents;
    const netCents = evelopePaidCents === null ? null : paystackChargeOf(order) - order.commissionCents - evelopePaidCents;
    await paymentLedgerService.record(
      {
        type: 'TICKET_PAYMENT_SUCCEEDED',
        amountCents: order.totalCents,
        currency: order.currency,
        tenantId: order.tenantId,
        eventId: order.eventId,
        paystackReference: reference,
        paystackTransactionId: transactionId,
        relatedType: 'TicketOrder',
        relatedId: order.id,
        ...(occurredAt && { occurredAt }),
        payload: {
          tickets: count,
          feePayer: order.feePayer,
          bookingFeeCents: orderMoney(order).bookingFeeCents,
          // With Paystack's real fee when the organiser paid it.
          organiserNetCents: orderMoney({ ...order, actualFeeCents }).netCents,
          subtotalCents: order.subtotalCents,
          commissionCents: order.commissionCents,
          platformFixedFeeCents: order.platformFixedFeeCents,
          transactionChargeCents: order.transactionChargeCents,
          paystackChargeCents: paystackChargeOf(order),
          calculatedProcessingFeeCents: order.processingFeeCents,
          actualFeeCents,
          feeDifferenceCents,
          netCents,
          subaccountCode: order.subaccountCode,
          lateAfterHold: !fromHold,
          provider: ctx.payload,
        } as unknown as Prisma.InputJsonValue,
      },
      tx
    );
    await paymentLedgerService.record(
      {
        type: 'COMMISSION_TAKEN',
        amountCents: order.commissionCents + order.platformFixedFeeCents,
        currency: order.currency,
        tenantId: order.tenantId,
        eventId: order.eventId,
        paystackReference: reference,
        paystackTransactionId: transactionId,
        relatedType: 'TicketOrder',
        relatedId: order.id,
        payload: { commissionCents: order.commissionCents, platformFixedFeeCents: order.platformFixedFeeCents } as unknown as Prisma.InputJsonValue,
      },
      tx
    );

    // A real loss only: Paystack's fee above e-velope's whole charge. A fee
    // above the calculated one that still leaves e-velope something (an
    // international card) is the fee difference above, totalled daily.
    if (actualFeeCents !== null && isTicketLoss(actualFeeCents, order.transactionChargeCents, order.feePayer)) {
      const lossCents = actualFeeCents - order.transactionChargeCents;
      await paymentReconciliationRepository.createMismatch(
        {
          source: 'WEBHOOK',
          kind: 'NEGATIVE_NET',
          paystackReference: reference,
          paystackTransactionId: transactionId,
          tenantId: order.tenantId,
          eventId: order.eventId,
          expectedAmountCents: order.transactionChargeCents,
          actualAmountCents: actualFeeCents,
          currency: order.currency,
          details: { product: 'TICKET', relatedType: 'TicketOrder', relatedId: order.id, lossCents, netCents, transactionChargeCents: order.transactionChargeCents, commissionCents: order.commissionCents },
        },
        tx
      );
      ctx.after(async () => {
        await paymentAlertService.send({
          kind: 'RECONCILIATION',
          subject: "A ticket payment's fee was more than we charged for it",
          lines: [
            `Paystack's fee (${formatRand(actualFeeCents)}) was above e-velope's whole charge on this order (${formatRand(order.transactionChargeCents)}), so e-velope lost ${formatRand(lossCents)} on it.`,
            "Check the payment's channel in Paystack.",
          ],
          facts: [`Reference: ${reference}`, `Order: ${order.id}`, `Charge: ${formatRand(order.transactionChargeCents)}`, `Commission: ${formatRand(order.commissionCents)}`],
        });
      });
    }

    await ticketOrderJobRepository.enqueue(tx, order, 'CONFIRMATION_EMAIL');
    ctx.after(async () => ticketOrderJobWorker.wake());
    // Last: the busiest rows, held only until the commit.
    if (fromHold) await ticketStockRepository.sellHeld(tx, order.eventId, order.items, await attending?.delta());
    else await attending?.finish();
    return { outcome: 'confirmed' };
  },

  // charge.failed (or a verify saying failed or abandoned): that attempt is
  // FAILED; if it was the order's latest and the order still PENDING, the
  // order is FAILED and its hold given back. A success later is still
  // honoured (confirmWithinTransaction).
  failWithinTransaction: async (ctx: WebhookContext, reference: string): Promise<{ outcome: 'failed' | 'already_handled' | 'not_found' }> => {
    const { tx } = ctx;
    const payment = await ticketOrderRepository.findPaymentByReference(reference, tx);
    if (!payment) return { outcome: 'not_found' };
    await ticketOrderRepository.lock(tx, payment.orderId);
    const order = (await ticketOrderRepository.findById(payment.orderId, tx))!;
    const current = order.payments.find((p) => p.reference === reference)!;
    if (current.status !== 'INITIATED') return { outcome: 'already_handled' };
    await tx.ticketOrderPayment.update({ where: { id: current.id }, data: { status: 'FAILED' } });
    await paymentLedgerService.record(
      {
        type: 'TICKET_PAYMENT_FAILED',
        amountCents: order.totalCents,
        currency: order.currency,
        tenantId: order.tenantId,
        eventId: order.eventId,
        paystackReference: reference,
        relatedType: 'TicketOrder',
        relatedId: order.id,
        payload: ctx.payload,
      },
      tx
    );
    const latest = order.payments[order.payments.length - 1]!;
    if (order.status === 'PENDING' && latest.reference === reference) {
      await tx.ticketOrder.update({ where: { id: order.id }, data: { status: 'FAILED' } });
      await releaseHoldWithinTransaction(tx, order.id);
    }
    return { outcome: 'failed' };
  },

  // A full refund or a lost chargeback (payment-adjustment.service.ts): every
  // ticket still VALID is voided (its QR stops working, its place is freed),
  // and the order is REFUNDED or REVERSED. Idempotent. An order the organiser
  // had recorded as refunded themselves (EG-80) is still taken back: until
  // now Paystack had paid them for it.
  takeBackWithinTransaction: async (
    ctx: WebhookContext,
    orderId: string,
    status: 'REFUNDED' | 'REVERSED'
  ): Promise<{ voided: number; alreadyTakenBack: boolean }> => {
    const { tx } = ctx;
    await ticketOrderRepository.lock(tx, orderId);
    const order = (await ticketOrderRepository.findById(orderId, tx))!;
    if ((order.status === 'REFUNDED' && !order.organiserRefundedOn) || order.status === 'REVERSED') return { voided: 0, alreadyTakenBack: true };
    const voided = await voidTickets(tx, order, status, null);
    await tx.ticketOrder.update({
      where: { id: orderId },
      data: { status, organiserRefundedOn: null, ...(status === 'REVERSED' && { disputeStatus: 'LOST' }), reviewReason: null },
    });
    return { voided: voided.length, alreadyTakenBack: false };
  },

  // The same for an order's second payment: only that payment is taken back.
  // The order's tickets were paid for by the first, and stay.
  takeBackDuplicateWithinTransaction: async (
    ctx: WebhookContext,
    paymentId: string,
    status: 'REFUNDED' | 'REVERSED'
  ): Promise<{ alreadyTakenBack: boolean }> => {
    const { tx } = ctx;
    const { orderId } = await tx.ticketOrderPayment.findUniqueOrThrow({ where: { id: paymentId } });
    await ticketOrderRepository.lock(tx, orderId);
    const { count } = await tx.ticketOrderPayment.updateMany({ where: { id: paymentId, takenBackAs: null }, data: { takenBackAs: status, organiserRefundedOn: null } });
    return { alreadyTakenBack: count === 0 };
  },

  // A chargeback opened: UNDER_REVIEW (DISPUTE), the tickets stay valid.
  disputeOpenedWithinTransaction: async (ctx: WebhookContext, orderId: string): Promise<void> => {
    await ticketOrderRepository.lock(ctx.tx, orderId);
    await ctx.tx.ticketOrder.updateMany({
      where: { id: orderId, status: { in: ['PAID', 'UNDER_REVIEW'] }, OR: [{ reviewReason: null }, { reviewReason: 'DISPUTE' }] },
      data: { status: 'UNDER_REVIEW', reviewReason: 'DISPUTE', disputeStatus: 'OPEN' },
    });
  },

  // Won: back to normal.
  disputeWonWithinTransaction: async (ctx: WebhookContext, orderId: string): Promise<void> => {
    await ticketOrderRepository.lock(ctx.tx, orderId);
    await ctx.tx.ticketOrder.updateMany({
      where: { id: orderId, status: 'UNDER_REVIEW', reviewReason: 'DISPUTE' },
      data: { status: 'PAID', reviewReason: null, disputeStatus: 'WON' },
    });
    await ctx.tx.ticketOrder.updateMany({ where: { id: orderId, disputeStatus: 'OPEN' }, data: { disputeStatus: 'WON' } });
  },

  // Runs post-commit work collected outside a webhook (tests, the verify).
  runAfter: async (work: PostCommitWork[]): Promise<void> => runPostCommit(work),
};
