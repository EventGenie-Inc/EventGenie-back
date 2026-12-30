import crypto from 'crypto';
import { type Prisma } from '@prisma/client';
import prisma from '../../shared/prisma/prisma.client.js';
import { HttpError } from '../../shared/errors/http-error.js';
import { isFeatureEnabled } from '../../shared/features/feature-flags.js';
import * as paystackClient from '../../shared/payments/paystack.client.js';
import { describePaystackFailure, PaystackApiError } from '../../shared/payments/paystack.client.js';
import { lockPaymentScope, START_TAKES_AT_MOST_MS } from '../../shared/payments/pending-checkout.util.js';
import { checkoutCancelUrl } from '../../shared/payments/checkout-cancel.util.js';
import { PAYMENT_PROVIDER_UNAVAILABLE, PAYMENT_PROVIDER_UNAVAILABLE_MESSAGE } from '../../shared/payments/payment-errors.util.js';
import { normalizeEmail, isValidEmail } from '../../shared/utils/email.util.js';
import { frontendUrl } from '../../shared/utils/frontend-url.util.js';
import { normalizePhoneToE164, resolvePhoneCountry } from '../guest/guest-validation.util.js';
import { createShortCache } from '../../shared/utils/short-cache.util.js';
import { publicEventCacheMs } from '../ticket-sales/ticket-public-view.js';
import { resolveEffectiveStatus } from '../event/event-status.util.js';
import { lastDayEndsAt } from '../ticket/ticket-validation.util.js';
import { assertStock, cappedDaysOf, looksInStock } from '../ticket/ticket-day-capacity.util.js';
import { paymentAccountRepository } from '../payment-account/payment-account.repository.js';
import { paymentLedgerService } from '../payment-ledger/payment-ledger.service.js';
import { coversFees, priceTicketOrder } from '../ticket-sales/ticket-fee-calculator.js';
import { getTicketFeeConfig } from '../../shared/payments/payments.config.js';
import { resolveEventPlan } from '../subscription-tier-config/effective-plan.util.js';
import { TERMS_VERSION } from '../terms/terms.service.js';
import { buildOrderToken, verifyOrderToken } from '../check-in-pass/check-in-pass-token.util.js';
import { PAYMENT_TRANSACTION_OPTIONS, withPaymentContext } from '../payment-webhook/payment-context.util.js';
import { ticketOrderRepository, type OrderRow } from './ticket-order.repository.js';
import { ticketStockRepository, type StockLine } from './ticket-stock.repository.js';
import { firstPaymentCheckAt } from './ticket-payment-sweep.service.js';
import { ticketsPdfFor } from './ticket-order-emails.js';
import { ticketsPdfStateOf, toOrderView, publicShareTokenOf, type EventForView } from './ticket-order-view.js';
import { ticketOrderConfirmService } from './ticket-order-confirm.service.js';
import { ticketingControlsFor } from '../ticketing-control/ticketing-control.service.js';
import { FEES_REFUNDABLE, checkoutNotice } from '../ticketing-terms/ticketing-terms.config.js';
import { allInPriceOf } from './ticket-order-view.js';
import { paystackChargeOf } from './ticket-order-money.util.js';
import { newPolicyRef, normalisePolicyRef } from './policy-ref.util.js';
import {
  type QuoteInput,
  type QuoteView,
  MAX_TICKETS_PER_ORDER,
  ORDER_HOLD_MINUTES,
  TICKET_ORDER_CODES as CODES,
  type CheckoutInput,
  type CheckoutResult,
  type OrderView,
} from './ticket-order.types.js';

// ─────────────────────────────────────────
//  CHECKOUT (ticket sales Round B; STEERING "Ticket sales")
//
//  Public, no sign-in: a guest buys tickets for a paid public event from
//  its share link. In order:
//   1. The request is checked, then the event and each ticket type, with
//      every refusal in the buyer's words and its own code. Sales windows
//      and the event's end are South African time (Round A); the end is
//      re-checked here, even if the event's days moved after a type was
//      saved. The plan is never re-checked: a paid event keeps selling
//      after a downgrade.
//   2. Under an advisory lock per event and buyer: the same idempotency key,
//      or the same buyer, event and items while still pending and held,
//      gets the same order back, never a second one: its checkout if that
//      stands, else another attempt on it (payAgain). So a browser may send
//      a checkout again whenever it doesn't know what became of it.
//   3. The stock is read, to refuse in words the buyer can use, without
//      locking anything (assertStock; skipped when a look just before found
//      room, since 4 decides): each type's own quantity, then each
//      day the order's tickets admit, if it has a capacity (sold + held +
//      attending guests + this order; 409 TICKET_ORDER_DAY_FULL).
//   4. The order is written PENDING with everything snapshotted: items and
//      unit prices, the commission rate of the event's plan now (Round A2:
//      resolveEventPlan; stored as commissionBps and never re-read, so a
//      later rate change never touches this order, its retries or a late
//      confirmation), the fee calculator's breakdown for the whole order, the
//      live payout subaccount, the Terms version. Then, last thing before
//      the commit, its stock is held for 30 minutes by one conditional
//      UPDATE per type and per day (ticket-stock.repository.ts): of two
//      buyers racing for the last ticket, one gets it, and the other's
//      transaction is rolled back and starts again at 2, to be refused by 3.
//      So checkouts for one event run side by side (EG-80).
//   5. Paystack is initialised: our reference, metadata { orderId, kind },
//      split at source (subaccount, transaction_charge = e-velope's charge;
//      bearer account, or subaccount when the organiser pays the fees:
//      EG-63, snapshotted on the order like the rate), channels that can't cost more than a local card.
//  Nothing is ever "paid" here: only the webhook or a verify confirms.
//
//  Ticket 9, Round B: a super admin's pause on the organisation refuses
//  checkout and retry (409 TICKET_ORDER_SALES_SUSPENDED, the buyer's words
//  the same as a pause's). The order keeps the seller of record (the
//  organisation's name) and the event's refund policy as they stood
//  (TicketOrder.sellerName, .refundPolicyText); the order view returns them
//  with feesRefundable false. POST /quote prices a cart exactly as
//  checkout will, without holding anything.
// ─────────────────────────────────────────

const HOLD_MS = ORDER_HOLD_MINUTES * 60_000;

// The stock went to someone else between the look and the UPDATE.
class StockTakenError extends Error {}
const STOCK_ATTEMPTS = 5;

// Runs a transaction that ends by holding stock, again if it was beaten to it.
const holdingStock = async <T>(work: (tx: Prisma.TransactionClient, attempt: number) => Promise<T>): Promise<T> => {
  for (let attempt = 1; ; attempt++) {
    try {
      return await prisma.$transaction((tx) => work(tx, attempt), PAYMENT_TRANSACTION_OPTIONS);
    } catch (err) {
      if (!(err instanceof StockTakenError)) throw err;
      if (attempt === STOCK_ATTEMPTS) throw new HttpError(409, "There aren't enough tickets left for this order.", CODES.NOT_ENOUGH_LEFT, { remaining: 0 });
    }
  }
};

const holdStock = async (tx: Prisma.TransactionClient, eventId: string, lines: StockLine[]): Promise<void> => {
  if ((await ticketStockRepository.hold(tx, eventId, lines)) !== null) throw new StockTakenError();
};
const MAX_NAME_LENGTH = 100;

// Channels whose Paystack fee is never above the local card fee the price
// is grossed up for: cards (local 2.9% + R1; international cards travel on
// the same channel at 3.1% + R1, which can't be excluded per payment: see
// the negative-net alert), EFT and Capitec Pay (2%, no flat fee). Paystack
// Scan to Pay and Apple Pay are left out: their fee isn't confirmed to be
// at or below a local card's. PAYSTACK_TICKET_CHANNELS overrides it.
export const DEFAULT_TICKET_CHANNELS = ['card', 'eft', 'capitec_pay'];
export const ticketChannels = (): string[] => {
  const configured = process.env['PAYSTACK_TICKET_CHANNELS']?.split(',').map((c) => c.trim()).filter(Boolean);
  return configured?.length ? configured : DEFAULT_TICKET_CHANNELS;
};

export const TICKET_ORDER_REFERENCE_PREFIX = 'tko_';
const newReference = (): string => `${TICKET_ORDER_REFERENCE_PREFIX}${crypto.randomBytes(16).toString('hex')}`;

const invalid = (message = 'Something went wrong with your order. Please refresh the page and try again.') =>
  new HttpError(400, message, CODES.REQUEST_INVALID);

const formatRand = (cents: number): string => `R${(cents / 100).toFixed(2)}`;

interface ParsedCheckout {
  shareToken: string;
  items: { ticketTypeId: string; quantity: number }[];
  buyer: { name: string; email: string; phone: string | null };
  idempotencyKey: string;
}

const parseCheckout = (input: CheckoutInput): ParsedCheckout => {
  if (!input || typeof input !== 'object') throw invalid();
  if (typeof input.shareToken !== 'string' || !input.shareToken.trim()) throw invalid();
  if (typeof input.idempotencyKey !== 'string' || !/^[A-Za-z0-9_-]{16,100}$/.test(input.idempotencyKey)) throw invalid();
  const items = parseItems(input.items);

  const buyer = (input.buyer ?? {}) as { name?: unknown; email?: unknown; phone?: unknown; phoneCountry?: unknown };
  if (typeof buyer !== 'object') throw invalid();
  const name = typeof buyer.name === 'string' ? buyer.name.trim().replace(/\s+/g, ' ') : '';
  if (!name) throw new HttpError(422, 'Enter your name.', CODES.BUYER_NAME_REQUIRED);
  if (name.length > MAX_NAME_LENGTH) throw new HttpError(422, `Your name can be at most ${MAX_NAME_LENGTH} characters.`, CODES.BUYER_NAME_REQUIRED);
  const email = typeof buyer.email === 'string' ? normalizeEmail(buyer.email) : '';
  if (!email || !isValidEmail(email)) {
    throw new HttpError(422, 'Enter a valid email address: your tickets are sent there.', CODES.BUYER_EMAIL_INVALID);
  }
  let phone: string | null = null;
  if (typeof buyer.phone === 'string' && buyer.phone.trim()) {
    try {
      phone = normalizePhoneToE164(buyer.phone.trim(), resolvePhoneCountry(buyer.phoneCountry));
    } catch (err) {
      // The contact codes, as at registration: a wrong number is a value to fix.
      if (err instanceof HttpError && err.statusCode === 400) throw new HttpError(422, err.message, err.code);
      throw err;
    }
  } else if (buyer.phone !== undefined && buyer.phone !== null && buyer.phone !== '') {
    throw invalid();
  }

  if (input.termsAccepted !== true) {
    throw new HttpError(422, 'Accept the Terms of Service to buy tickets.', CODES.TERMS_REQUIRED);
  }

  return {
    shareToken: input.shareToken.trim(),
    items,
    buyer: { name, email, phone },
    idempotencyKey: input.idempotencyKey,
  };
};

// The cart: each type once, whole quantities, at most MAX_TICKETS_PER_ORDER.
const parseItems = (raw: unknown): { ticketTypeId: string; quantity: number }[] => {
  if (!Array.isArray(raw) || raw.length === 0) throw invalid('Choose at least one ticket.');
  const merged = new Map<string, number>();
  for (const entry of raw as unknown[]) {
    const item = entry as { ticketTypeId?: unknown; quantity?: unknown };
    if (typeof item?.ticketTypeId !== 'string' || !item.ticketTypeId) throw invalid();
    if (typeof item.quantity !== 'number' || !Number.isInteger(item.quantity) || item.quantity < 1) {
      throw new HttpError(422, 'Choose how many tickets you want: a whole number of 1 or more.', CODES.REQUEST_INVALID);
    }
    if (merged.has(item.ticketTypeId)) throw invalid();
    merged.set(item.ticketTypeId, item.quantity);
  }
  const total = [...merged.values()].reduce((a, b) => a + b, 0);
  if (total > MAX_TICKETS_PER_ORDER) {
    throw new HttpError(422, `One order can have at most ${MAX_TICKETS_PER_ORDER} tickets.`, CODES.TOO_MANY_TICKETS);
  }
  return [...merged.entries()].map(([ticketTypeId, quantity]) => ({ ticketTypeId, quantity }));
};

const fingerprintOf = (eventId: string, email: string, items: { ticketTypeId: string; quantity: number }[]): string =>
  crypto
    .createHash('sha256')
    .update(JSON.stringify([eventId, email, [...items].sort((a, b) => a.ticketTypeId.localeCompare(b.ticketTypeId)).map((i) => [i.ticketTypeId, i.quantity])]))
    .digest('hex');

// The event a share link names, and whether its organisation may sell.
const loadSelling = async (shareToken: string) => {
  const event = await prisma.event.findFirst({
    where: { shareToken, isArchived: false },
    include: { eventDays: { where: { isArchived: false }, orderBy: { date: 'asc' } }, eventPass: true },
  });
  return { event, suspended: !!event && (await ticketingControlsFor(event.tenantId)).effective.salesPaused };
};

// Refused unless paid, public, published, live and not paused.
const sellingEventOf = ({ event, suspended }: Awaited<ReturnType<typeof loadSelling>>, now: Date) => {
  if (!event || event.visibility !== 'PUBLIC') {
    throw new HttpError(404, "This event link isn't valid. Check the link, or ask the organiser for a new one.", CODES.EVENT_NOT_FOUND);
  }
  const status = resolveEffectiveStatus(event);
  if (status === 'CANCELLED') throw new HttpError(410, 'This event has been cancelled.', CODES.EVENT_CANCELLED);
  if (!isFeatureEnabled('ticketing') || event.ticketing !== 'PAID' || status === 'DRAFT') {
    throw new HttpError(409, "Tickets for this event aren't on sale.", CODES.NOT_ON_SALE);
  }
  const ends = lastDayEndsAt(event.eventDays);
  if (status === 'COMPLETED' || (ends && ends <= now)) {
    throw new HttpError(410, 'This event has already taken place, so tickets are no longer on sale.', CODES.EVENT_ENDED);
  }
  if (event.salesPaused) {
    throw new HttpError(409, "Ticket sales for this event are paused. Please try again later.", CODES.SALES_PAUSED);
  }
  // The super admin's pause on the organisation (Ticket 9, Round B): the
  // same words, its own code.
  if (suspended) {
    throw new HttpError(409, "Ticket sales for this event are paused. Please try again later.", CODES.SALES_SUSPENDED);
  }
  return event;
};

const findSellingEvent = async (shareToken: string, now: Date) => sellingEventOf(await loadSelling(shareToken), now);

type SellingEvent = ReturnType<typeof sellingEventOf>;
type TypeRow = Awaited<ReturnType<typeof loadTypes>>[number];

const loadTypes = (eventId: string, ids?: string[]) =>
  prisma.ticket.findMany({
    where: { ...(ids && { id: { in: ids } }), eventId, isArchived: false },
    include: { admittedDays: { select: { eventDayId: true } } },
  });

// Each type: this event's, ACTIVE, with a quantity, within its window (SA
// time), within its maxPerOrder. Every refusal names the type.
const checkTypes = (items: { ticketTypeId: string; quantity: number }[], types: TypeRow[], now: Date): void => {
  for (const item of items) {
    const type = types.find((t) => t.id === item.ticketTypeId);
    // No quantity (a type saved before quantities were required) would sell
    // without limit: not on sale until the organiser gives it one (Ticket 9
    // Round A, D7). The hold refuses it too.
    if (!type || type.status !== 'ACTIVE' || type.totalQuantity === null) {
      throw new HttpError(409, "One of the tickets you chose isn't available any more. Please refresh the page and choose again.", CODES.TYPE_UNAVAILABLE);
    }
    if (type.salesStart && type.salesStart > now) {
      throw new HttpError(409, `'${type.name}' tickets aren't on sale yet.`, CODES.TYPE_NOT_YET_ON_SALE);
    }
    if (type.salesEnd && type.salesEnd <= now) {
      throw new HttpError(409, `Sales of '${type.name}' tickets have ended.`, CODES.TYPE_SALES_ENDED);
    }
    if (item.quantity > type.maxPerOrder) {
      throw new HttpError(422, `You can buy at most ${type.maxPerOrder} '${type.name}' tickets in one order.`, CODES.TOO_MANY_OF_TYPE);
    }
  }
};

const paymentsUnavailable = (): HttpError =>
  new HttpError(409, "This event can't take payments right now. Please try again later.", CODES.PAYMENTS_UNAVAILABLE);

// The whole cart through the one calculator, at the event's rate and with
// the event's choice of who pays the fees now: what checkout will charge
// (and what /quote shows).
const priceCart = (event: SellingEvent, commissionBps: number, subtotal: number) => {
  const fees = priceTicketOrder({ unitPriceCents: subtotal, quantity: 1, feePayer: event.ticketFeePayer }, getTicketFeeConfig(commissionBps));
  // The organiser pays the fees and they would use up the price (a rate or
  // fee raised since the type was put on sale): Paystack would refuse it.
  if (!coversFees(fees)) throw paymentsUnavailable();
  return fees;
};


// Everything a quote needs, kept as long as the event page it is asked from
// (PUBLIC_EVENT_CACHE_MS, 5 seconds; EG-80, Round 3): the page's own prices
// are as old. Checkout reads it all afresh.
const loadQuoteData = async (shareToken: string) => {
  const selling = await loadSelling(shareToken);
  const [types, tenant] = selling.event
    ? await Promise.all([loadTypes(selling.event.id), paymentAccountRepository.findStatusByTenantId(selling.event.tenantId)])
    : [[], null];
  return { selling, types, tenant, commissionBps: selling.event && tenant ? (await resolveEventPlan(tenant, selling.event)).ticketCommissionBps : 0 };
};
const quoteData = createShortCache<Awaited<ReturnType<typeof loadQuoteData>>>(publicEventCacheMs);

// How many of each type are left, one read a second for everyone checking
// out: what a sell-out's losing checkouts are answered from. Only ever to
// say no, so at worst a ticket given back is missed for that second.
const LEFT_KEPT_MS = 1000;
const leftNow = createShortCache<Map<string, number>>(() => Math.min(publicEventCacheMs(), LEFT_KEPT_MS));
const loadLeft = async (shareToken: string): Promise<Map<string, number>> => {
  const rows = await prisma.ticket.findMany({
    where: { event: { shareToken }, isArchived: false, totalQuantity: { not: null } },
    select: { id: true, totalQuantity: true, soldCount: true, heldCount: true },
  });
  return new Map(rows.map((t) => [t.id, Math.max(0, t.totalQuantity! - t.soldCount - t.heldCount)]));
};

const notEnoughLeft = (type: { id: string; name: string }, remaining: number): HttpError =>
  new HttpError(
    409,
    remaining === 0 ? `'${type.name}' tickets are sold out.` : `Only ${remaining} '${type.name}' ${remaining === 1 ? 'ticket is' : 'tickets are'} left.`,
    CODES.NOT_ENOUGH_LEFT,
    { ticketTypeId: type.id, remaining }
  );

// The refusal most of a sell-out's checkouts end in, for one statement
// instead of reading everything afresh (EG-80, Round 3). Anything else that
// is wrong with the event or the types is left to checkout's own fresh look,
// and so is a buyer who already has the order they ask for: it was committed
// with the stock it holds, so it is found here if that stock is gone.
const refuseIfSoldOut = async (req: ReturnType<typeof parseCheckout>, now: Date): Promise<void> => {
  const left = await leftNow.get(req.shareToken, () => loadLeft(req.shareToken));
  const short = req.items.find((i) => (left.get(i.ticketTypeId) ?? Infinity) < i.quantity);
  if (!short) return;
  const { selling, types } = await quoteData.get(req.shareToken, () => loadQuoteData(req.shareToken));
  let eventId: string;
  try {
    eventId = sellingEventOf(selling, now).id;
    checkTypes(req.items, types, now);
  } catch {
    return;
  }
  const fingerprint = fingerprintOf(eventId, req.buyer.email, req.items);
  if (await ticketOrderRepository.findSameCheckout({ eventId, idempotencyKey: req.idempotencyKey, fingerprint }, now)) return;
  throw notEnoughLeft(types.find((t) => t.id === short.ticketTypeId)!, left.get(short.ticketTypeId)!);
};

const viewOf = (
  order: OrderRow,
  event: Omit<EventForView, 'shareToken'> & { shareToken: string | null; visibility: string; isArchived: boolean }
): OrderView =>
  toOrderView(order, { name: event.name, hostName: event.hostName, shareToken: publicShareTokenOf(event), eventDays: event.eventDays });

// Paystack for one attempt: the split, our reference, the channels. Never
// throws: a failure is the caller's to record.
const initialise = async (order: OrderRow, reference: string): Promise<{ ok: true; url: string } | { ok: false; error: unknown }> => {
  const callbackUrl = frontendUrl('/tickets/checkout/callback');
  try {
    const result = await paystackClient.initializeTransaction({
      email: order.buyerEmail,
      amountCents: order.totalCents,
      currency: order.currency,
      reference,
      callbackUrl,
      channels: ticketChannels(),
      subaccount: order.subaccountCode,
      transactionChargeCents: paystackChargeOf(order),
      // Who pays Paystack's own fee: e-velope out of its charge, or the
      // organiser's subaccount (EG-63). The order's choice, so a retry
      // after the event's setting changed keeps it.
      bearer: order.feePayer === 'ORGANISER' ? 'subaccount' : 'account',
      metadata: { orderId: order.id, kind: 'TICKET_ORDER', cancel_action: checkoutCancelUrl(callbackUrl, reference) },
    });
    return { ok: true, url: result.authorizationUrl };
  } catch (error) {
    return { ok: false, error };
  }
};

// An attempt that couldn't start: nobody can pay that reference without its
// link, so the order is FAILED and its hold given back (a late success on it
// is still honoured, confirm service). The buyer sees the neutral words.
const startFailed = async (order: OrderRow, reference: string, error: unknown): Promise<never> => {
  const failure = describePaystackFailure(error);
  console.error(`[ticket-order] checkout start failed for order ${order.id}: ${failure.kind}`);
  await prisma.$transaction(async (tx) => {
    await ticketOrderRepository.lock(tx, order.id);
    await tx.ticketOrderPayment.updateMany({ where: { reference, status: 'INITIATED' }, data: { status: 'FAILED' } });
    const fresh = (await ticketOrderRepository.findById(order.id, tx))!;
    // Not if a repeat has started another attempt since.
    if (fresh.status === 'PENDING' && fresh.payments.at(-1)!.reference === reference) {
      await tx.ticketOrder.update({ where: { id: order.id }, data: { status: 'FAILED' } });
      await ticketOrderConfirmService.releaseHoldWithinTransaction(tx, order.id);
    }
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
        payload: { stage: 'initialize', kind: failure.kind, summary: failure.summary, raw: failure.raw } as unknown as Prisma.InputJsonValue,
      },
      tx
    );
  }, PAYMENT_TRANSACTION_OPTIONS);
  throw failure.kind === 'rejected'
    ? new HttpError(422, "We couldn't start this payment. Nothing was charged. Please try again.", 'PAYMENT_REJECTED')
    : new HttpError(503, PAYMENT_PROVIDER_UNAVAILABLE_MESSAGE, PAYMENT_PROVIDER_UNAVAILABLE);
};

// Paystack for the attempt just written, and the checkout the buyer gets.
// The link is kept for whoever asks again; the buyer has it in this answer,
// so a database too busy to keep it doesn't cost them their order.
const startAttempt = async (order: OrderRow, event: SellingEvent): Promise<CheckoutResult> => {
  const attempt = order.payments.at(-1)!;
  const { reference } = attempt;
  const started = await initialise(order, reference);
  if (!started.ok) return startFailed(order, reference, started.error);
  await prisma.ticketOrderPayment.update({ where: { reference }, data: { authorizationUrl: started.url } }).catch((err: unknown) => {
    console.error(`[ticket-order] the payment link of ${reference} was not kept:`, err instanceof Error ? err.message : err);
  });
  const payments = [...order.payments.slice(0, -1), { ...attempt, authorizationUrl: started.url }];
  return { ...viewOf({ ...order, payments }, event), orderToken: buildOrderToken(order.id), reused: false };
};

// What an order needs to be paid: 'pay', its checkout stands; 'wait', one is
// being started, or the last is being settled with Paystack; 'start', another
// attempt (it failed or expired, or its start died before the link was kept:
// nobody can pay that one). null: it is paid, or over.
const nextStepOf = (order: OrderRow, now: Date): 'pay' | 'wait' | 'start' | null => {
  if (order.status === 'FAILED' || order.status === 'EXPIRED') return 'start';
  if (order.status !== 'PENDING') return null;
  const latest = order.payments.at(-1);
  if (latest?.authorizationUrl) return order.holdReleasedAt === null && order.holdExpiresAt > now ? 'pay' : 'wait';
  return latest && now.getTime() - latest.createdAt.getTime() < START_TAKES_AT_MOST_MS ? 'wait' : 'start';
};

// An order's checkout again, or a new attempt at it. For a new attempt its
// stock is held again if that was given back (refused if it's gone), a new
// reference is added and every earlier one is kept, so a late success on any
// of them is still honoured.
const payAgain = async (order: OrderRow, event: SellingEvent, now: Date): Promise<CheckoutResult> => {
  const reference = newReference();
  const liveDayIds = event.eventDays.map((d) => d.id);
  const cappedDays = cappedDaysOf(order.items, event.eventDays);
  await ticketStockRepository.ensureDayCounts(cappedDays.map((d) => d.id));
  const ready = await holdingStock(async (tx) => {
    await ticketOrderRepository.lock(tx, order.id);
    const fresh = (await ticketOrderRepository.findById(order.id, tx))!;
    const step = nextStepOf(fresh, now);
    if (step === null) throw new HttpError(409, "This order can't be paid again.", CODES.RETRY_NOT_ALLOWED);
    if (step === 'wait') throw new HttpError(409, 'This order is still being set up. Please wait a moment and try again.', CODES.IN_PROGRESS);
    if (step === 'pay') return { kind: 'pending' as const, order: fresh };
    // As at checkout, by the order's own snapshot of its items; nothing if
    // its hold still stands.
    const holdAgain = fresh.holdReleasedAt !== null;
    if (holdAgain) {
      await assertStock(tx, fresh.items, cappedDays, liveDayIds, (ticketTypeId, remaining) => {
        const { typeName } = fresh.items.find((i) => i.ticketTypeId === ticketTypeId)!;
        return new HttpError(409, `There aren't enough '${typeName}' tickets left for this order any more.`, CODES.NOT_ENOUGH_LEFT, { ticketTypeId, remaining });
      });
    }
    await tx.ticketOrder.update({
      where: { id: fresh.id },
      data: { status: 'PENDING', holdExpiresAt: new Date(now.getTime() + HOLD_MS), holdReleasedAt: null, paymentCheckDueAt: firstPaymentCheckAt(now), paymentCheckCount: 0 },
    });
    await tx.ticketOrderPayment.create({ data: { orderId: fresh.id, reference } });
    await paymentLedgerService.record(
      {
        type: 'TICKET_PAYMENT_INITIATED',
        amountCents: fresh.totalCents,
        currency: fresh.currency,
        tenantId: fresh.tenantId,
        eventId: fresh.eventId,
        paystackReference: reference,
        relatedType: 'TicketOrder',
        relatedId: fresh.id,
        payload: { retry: true, earlierReferences: fresh.payments.map((p) => p.reference) } as unknown as Prisma.InputJsonValue,
      },
      tx
    );
    const updated = (await ticketOrderRepository.findById(fresh.id, tx))!;
    if (holdAgain) await holdStock(tx, fresh.eventId, fresh.items);
    return { kind: 'new' as const, order: updated };
  });

  if (ready.kind === 'pending') return { ...viewOf(ready.order, event), orderToken: buildOrderToken(order.id), reused: true };
  return startAttempt(ready.order, event);
};

export const ticketOrderService = {
  checkout: async (input: CheckoutInput, now: Date = new Date()): Promise<CheckoutResult> => {
    const req = parseCheckout(input);
    await refuseIfSoldOut(req, now);
    const event = await findSellingEvent(req.shareToken, now);

    const types = await loadTypes(event.id, req.items.map((i) => i.ticketTypeId));
    checkTypes(req.items, types, now);
    const lines = req.items.map((item) => {
      const type = types.find((t) => t.id === item.ticketTypeId)!;
      return { item, type };
    });
    const fingerprint = fingerprintOf(event.id, req.buyer.email, req.items);
    const liveDayIds = event.eventDays.map((d) => d.id);
    const stock: StockLine[] = lines.map(({ item, type }) => ({
      ticketTypeId: type.id,
      admitsAllDays: type.admitsAllDays,
      admittedDayIds: type.admittedDays.map((d) => d.eventDayId),
      quantity: item.quantity,
    }));

    const cappedDays = cappedDaysOf(stock, event.eventDays);
    const inStock = looksInStock(stock, types, cappedDays, await ticketStockRepository.countsOf(cappedDays.map((d) => d.id)), liveDayIds);

    const refuseType = (ticketTypeId: string, remaining: number): HttpError => notEnoughLeft(types.find((t) => t.id === ticketTypeId)!, remaining);
    // Said now, before anything is locked, unless this buyer already has the
    // order they ask for (as above; this look is fresh and knows the days).
    if (!inStock && !(await ticketOrderRepository.findSameCheckout({ eventId: event.id, idempotencyKey: req.idempotencyKey, fingerprint }, now))) {
      await assertStock(prisma, stock, cappedDays, liveDayIds, refuseType);
    }

    // Somewhere for the money to land: the live payout account, never the
    // plan (a paid event keeps selling after a downgrade).
    const tenant = await paymentAccountRepository.findStatusByTenantId(event.tenantId);
    if (!tenant?.paystackSubaccountCode || tenant.paystackSubaccountStatus !== 'ACTIVE') {
      throw paymentsUnavailable();
    }
    const subaccountCode = tenant.paystackSubaccountCode;

    // The whole order through the one calculator: a weighted unit price
    // isn't needed, the subtotal is what the order costs.
    const subtotal = lines.reduce((sum, l) => sum + l.type.priceCents * l.item.quantity, 0);
    // The commission: the event's plan's rate as checkout starts (only the
    // rate: the plan's switches are never re-checked here, see above).
    const fees = priceCart(event, (await resolveEventPlan(tenant, event, now)).ticketCommissionBps, subtotal);
    const reference = newReference();
    const claim = await holdingStock(async (tx, attempt) => {
      await lockPaymentScope(tx, `ticket-checkout:${event.id}:${crypto.createHash('sha256').update(req.buyer.email).digest('hex')}`);
      const same = await ticketOrderRepository.findSameCheckout({ eventId: event.id, idempotencyKey: req.idempotencyKey, fingerprint }, now, tx);
      if (same) return { kind: 'existing' as const, ...same };

      if (!inStock || attempt > 1) await assertStock(tx, stock, cappedDays, liveDayIds, refuseType);

      const row = await tx.ticketOrder.create({
        data: {
          eventId: event.id,
          tenantId: event.tenantId,
          buyerName: req.buyer.name,
          buyerEmail: req.buyer.email,
          buyerPhone: req.buyer.phone,
          idempotencyKey: req.idempotencyKey,
          requestFingerprint: fingerprint,
          subtotalCents: fees.subtotalCents,
          commissionBps: fees.commissionBps,
          commissionCents: fees.commissionCents,
          platformFixedFeeCents: fees.platformFixedFeeCents,
          processingFeeCents: fees.processingFeeCents,
          totalCents: fees.totalCents,
          transactionChargeCents: fees.transactionChargeCents,
          feePayer: fees.feePayer,
          bookingFeeCents: fees.bookingFeeCents,
          organiserNetCents: fees.organiserNetCents,
          subaccountCode,
          termsVersion: TERMS_VERSION,
          // What the buyer was shown (Ticket 9, Round B), kept as it stood.
          sellerName: tenant.name,
          refundPolicyText: event.ticketRefundPolicy,
          policyRef: newPolicyRef(),
          holdExpiresAt: new Date(now.getTime() + HOLD_MS),
          paymentCheckDueAt: firstPaymentCheckAt(now),
        },
      });
      // Written one by one, each returned as written: a nested create reads
      // the whole order back, twice the statements.
      const items = await tx.ticketOrderItem.createManyAndReturn({
        data: lines.map(({ item, type }) => ({
          orderId: row.id,
          ticketTypeId: type.id,
          typeName: type.name,
          quantity: item.quantity,
          unitPriceCents: type.priceCents,
          admitsAllDays: type.admitsAllDays,
          admittedDayIds: type.admittedDays.map((d) => d.eventDayId),
        })),
      });
      const payment = await tx.ticketOrderPayment.create({ data: { orderId: row.id, reference } });
      const order: OrderRow = { ...row, items, payments: [payment], tickets: [] };
      await paymentLedgerService.record(
        {
          type: 'TICKET_PAYMENT_INITIATED',
          amountCents: fees.totalCents,
          currency: 'ZAR',
          tenantId: event.tenantId,
          eventId: event.id,
          paystackReference: reference,
          relatedType: 'TicketOrder',
          relatedId: order.id,
          payload: { items: req.items, ...fees, subaccountCode, termsVersion: TERMS_VERSION } as unknown as Prisma.InputJsonValue,
        },
        tx
      );
      await holdStock(tx, event.id, stock);
      return { kind: 'new' as const, order };
    });

    if (claim.kind === 'existing') {
      const { order, viaKey } = claim;
      const step = nextStepOf(order, now);
      const result = step === 'wait' || step === 'start' ? await payAgain(order, event, now) : { ...viewOf(order, event), reused: true };
      // The client's own key: its token too. The same buyer and items by
      // another request: the checkout, but not the token (the tickets are
      // emailed to the buyer either way).
      return { ...result, orderToken: viaKey ? buildOrderToken(order.id) : null };
    }
    return startAttempt(claim.order, event);
  },

  // POST /api/ticket-orders/quote { shareToken, items }: the exact all-in
  // total of a cart, priced as checkout will price it (Ticket 9, Round B).
  // Nothing is held or written; the same refusals as checkout.
  quote: async (input: QuoteInput, now: Date = new Date()): Promise<QuoteView> => {
    if (!input || typeof input !== 'object' || typeof input.shareToken !== 'string' || !input.shareToken.trim()) throw invalid();
    const items = parseItems(input.items);
    const shareToken = input.shareToken.trim();
    const { selling, types, tenant, commissionBps } = await quoteData.get(shareToken, () => loadQuoteData(shareToken));
    const event = sellingEventOf(selling, now);
    checkTypes(items, types, now);
    if (!tenant?.paystackSubaccountCode || tenant.paystackSubaccountStatus !== 'ACTIVE') {
      throw paymentsUnavailable();
    }
    const lines = items.map((item) => ({ item, type: types.find((t) => t.id === item.ticketTypeId)! }));
    const fees = priceCart(event, commissionBps, lines.reduce((sum, l) => sum + l.type.priceCents * l.item.quantity, 0));
    return {
      items: lines.map(({ item, type }) => ({
        ticketTypeId: type.id,
        typeName: type.name,
        quantity: item.quantity,
        unitPriceCents: type.priceCents,
        allInUnitPriceCents: allInPriceOf(type.priceCents, fees.commissionBps, fees.feePayer),
      })),
      amounts: { subtotalCents: fees.subtotalCents, commissionBps: fees.feePayer === 'GUESTS' ? fees.commissionBps : 0, feesCents: fees.bookingFeeCents, totalCents: fees.totalCents, currency: 'ZAR' },
      seller: { name: tenant.name },
      refundPolicy: event.ticketRefundPolicy,
      feesRefundable: FEES_REFUNDABLE,
      checkoutNotice: checkoutNotice(tenant.name, fees.feePayer, fees.bookingFeeCents),
    };
  },

  // GET /api/ticket-orders/refund-policy?ref=RP-…: the policy an order was
  // sold under, by the order's policy reference (printed on each ticket and
  // linked from the confirmation email; policy-ref.util.ts). Never by a
  // ticket number or anything else that can admit someone. Only what the
  // buyer was shown: the event's name, the seller, the policy,
  // feesRefundable.
  refundPolicy: async (rawRef: unknown) => {
    const policyRef = normalisePolicyRef(rawRef);
    const order = policyRef
      ? await prisma.ticketOrder.findUnique({
          where: { policyRef },
          select: { sellerName: true, refundPolicyText: true, tenantId: true, event: { select: { name: true } } },
        })
      : null;
    if (!order) throw new HttpError(404, "We couldn't find that policy. Check the link on your ticket.", CODES.POLICY_NOT_FOUND);
    const tenant = order.sellerName ? null : await prisma.tenant.findUnique({ where: { id: order.tenantId }, select: { name: true } });
    return {
      eventName: order.event.name,
      seller: { name: order.sellerName ?? tenant?.name ?? null },
      refundPolicy: order.refundPolicyText,
      feesRefundable: FEES_REFUNDABLE,
    };
  },

  // POST /api/ticket-orders/status { token, refresh? }. With refresh (the
  // callback page, once the payer is back), a PENDING or FAILED order is
  // verified with Paystack: success confirms it (the same path as the
  // webhook), failed or abandoned records the failure. Never "paid" otherwise.
  // No answer from Paystack changes nothing (until EG-80, a 503 saying nothing
  // was charged).
  status: async (token: unknown, refresh: unknown): Promise<OrderView> => {
    const order = await findByToken(token);
    let asked = false;
    if (refresh === true && (order.status === 'PENDING' || order.status === 'FAILED' || order.status === 'EXPIRED')) {
      for (const payment of [...order.payments].reverse()) {
        if (payment.status !== 'INITIATED' && payment.status !== 'FAILED') continue;
        asked = true;
        let verified: Awaited<ReturnType<typeof paystackClient.verifyTransaction>>;
        try {
          verified = await paystackClient.verifyTransaction(payment.reference);
        } catch (err) {
          if (err instanceof PaystackApiError && err.kind === 'rejected') continue; // never reached Paystack's books
          // No answer. The order as it stands (the page looks again), never
          // "nothing was charged": this buyer may well have paid. The sweep
          // asks again within a minute.
          console.warn(`[ticket-order] order ${order.id} could not be verified: ${describePaystackFailure(err).kind}`);
          await ticketOrderRepository.checkPaymentSoon(order.id, new Date());
          break;
        }
        if (verified.status === 'success') {
          await withPaymentContext('verify', verified.raw as unknown as Record<string, unknown>, (ctx) =>
            ticketOrderConfirmService.confirmWithinTransaction(ctx, payment.reference)
          );
          break;
        }
        if (verified.status === 'failed' || verified.status === 'abandoned') {
          await withPaymentContext('verify', verified.raw as unknown as Record<string, unknown>, (ctx) =>
            ticketOrderConfirmService.failWithinTransaction(ctx, payment.reference)
          );
        }
      }
    }
    return viewForOrder(asked ? (await ticketOrderRepository.findById(order.id))! : order);
  },

  // POST /api/ticket-orders/tickets-pdf { token }: the order's valid tickets
  // as a PDF, once the queue has built it (OrderView.ticketsPdf READY).
  ticketsPdf: async (token: unknown): Promise<Buffer> => pdfOf(await findByToken(token)),

  // POST /api/rsvp/tickets-pdf { token, orderId }: the same, from the guest's
  // page: the invite's token, and one of that guest's own orders.
  ticketsPdfForInvite: async (token: unknown, orderId: unknown): Promise<Buffer> => {
    const notFound = new HttpError(404, "We couldn't find those tickets. Check the link in your email.", CODES.ORDER_NOT_FOUND);
    if (typeof token !== 'string' || !token || typeof orderId !== 'string' || !orderId) throw notFound;
    const invite = await prisma.invite.findUnique({ where: { token }, select: { guestId: true, isArchived: true, guest: { select: { isArchived: true } } } });
    if (!invite || invite.isArchived || invite.guest.isArchived) throw notFound;
    const order = await ticketOrderRepository.findById(orderId);
    if (!order || order.guestId !== invite.guestId) throw notFound;
    return pdfOf(order);
  },

  // POST /api/ticket-orders/retry { token }: an order that failed or expired
  // unpaid, to be paid after all (payAgain). Sent twice, it is one attempt.
  retry: async (token: unknown, now: Date = new Date()): Promise<CheckoutResult> => {
    const order = await findByToken(token);
    const event = await findSellingEvent((await eventShareToken(order.eventId)) ?? '', now);
    return payAgain(order, event, now);
  },
};

const pdfOf = async (order: OrderRow): Promise<Buffer> => {
  const state = ticketsPdfStateOf(order);
  if (state === null) throw new HttpError(409, 'This order has no valid tickets to download.', CODES.NO_VALID_TICKETS);
  if (state === 'PREPARING') throw new HttpError(409, 'Preparing your tickets… Please try again in a few seconds.', CODES.PDF_PREPARING);
  return ticketsPdfFor(order);
};

const ORDER_NOT_FOUND_MESSAGE = "We couldn't find that order. Check the link in your email.";

const findByToken = async (token: unknown): Promise<OrderRow> => {
  const orderId = verifyOrderToken(token);
  const order = orderId ? await ticketOrderRepository.findById(orderId) : null;
  if (!order) throw new HttpError(404, ORDER_NOT_FOUND_MESSAGE, CODES.ORDER_NOT_FOUND);
  return order;
};

const eventShareToken = async (eventId: string): Promise<string | null> =>
  (await prisma.event.findUnique({ where: { id: eventId }, select: { shareToken: true } }))?.shareToken ?? null;

const loadEventForView = (eventId: string) =>
  prisma.event.findUniqueOrThrow({
    where: { id: eventId },
    select: {
      tenant: { select: { name: true } },
      name: true,
      hostName: true,
      shareToken: true,
      visibility: true,
      isArchived: true,
      eventDays: { where: { isArchived: false }, orderBy: { date: 'asc' } },
    },
  });
// Every buyer waiting for their tickets asks every few seconds, about the
// same event: kept as long as the event page (EG-80, Round 3).
const eventsForView = createShortCache<Awaited<ReturnType<typeof loadEventForView>>>(publicEventCacheMs);

// A buyer's view of their order, whatever the event's state now.
export const viewForOrder = async (order: OrderRow): Promise<OrderView> => {
  const event = await eventsForView.get(order.eventId, () => loadEventForView(order.eventId));
  return toOrderView(order, {
    name: event.name,
    hostName: event.hostName,
    sellerName: event.tenant.name,
    shareToken: publicShareTokenOf(event),
    eventDays: event.eventDays,
  });
};

export { formatRand };
