import crypto from 'crypto';
import { type GuestSource, type Prisma, type TicketOrderStatus } from '@prisma/client';
import prisma from '../../shared/prisma/prisma.client.js';
import { HttpError } from '../../shared/errors/http-error.js';
import { normalizeEmail } from '../../shared/utils/email.util.js';
import { lockPaymentScope } from '../../shared/payments/pending-checkout.util.js';
import { eventPublicRepository } from '../event-public/event-public.repository.js';
import { CONFIRMED_ORDER, HOLDS_VALID_TICKET } from './buyer-guest-where.util.js';
import { orderInclude } from './ticket-order.repository.js';
import { orderHasTickets, ticketsPdfStateOf, toTicketViews, type EventForView } from './ticket-order-view.js';
import { type OrderTicketView, type TicketsPdfState } from './ticket-order.types.js';

// ─────────────────────────────────────────
//  THE TICKET BUYER AS A GUEST (Ticket 9, Round A;
//  docs/changelog/2026-12-06-1100-ticket-9-round-a.md)
//
//  A paid event differs from a free one only by the payment: the buyer of a
//  confirmed order becomes a guest of the event, with the same portal (their
//  invite's token) as an invited guest. Only ever from the confirmation
//  (ticket-order-confirm.service.ts, inside its transaction): never at
//  checkout, never for a pending, failed or mismatched payment.
//
//  WHO: the live guest on the event with the buyer's email, in normal form
//  (an invited guest, a registrant, an earlier buyer: no duplicate). A
//  removed guest isn't reused. Otherwise a new guest, Guest.source
//  TICKET_PURCHASE, with one invite of their own (createdBy
//  TICKET_PURCHASE_ACTOR). A guest awaiting approval is approved: buying is
//  the approval.
//
//  PLACES COME FROM TICKETS (decision D2):
//   - a purchase-created guest's places are their tickets, always: their
//     invite is kept in step with them (syncWithinTransaction): ACCEPTED,
//     attending exactly the live days their valid tickets admit; DECLINED,
//     attending none, once every ticket is voided. Its RSVP is never theirs
//     to change (rsvp.service.ts refuses it, RSVP_TICKET_HOLDER).
//   - an invited guest who buys keeps their own invitation and answer, which
//     is not counted while they hold a valid ticket (their tickets are), and
//     counts again once every ticket is voided: they go back to their answer.
//  PLACES_FROM_RSVP below is that rule for every guest count (day capacity,
//  acceptedGuestCount, the door list); tickets are counted on their own
//  (day-capacity.util.ts), so nobody is counted twice. Plus-ones keep
//  counting: they are separate people their host was invited with.
// ─────────────────────────────────────────

type Tx = Prisma.TransactionClient;
type Db = Tx | typeof prisma;

// Invite.createdBy/updatedBy for what the purchase writes, like
// SELF_REGISTRATION_ACTOR. It also marks the invite this service manages.
export const TICKET_PURCHASE_ACTOR = 'ticket-purchase';

// "Lerato" + "Mokoena" from "Lerato Mokoena": the first word, then the rest.
export const splitBuyerName = (name: string): { firstName: string; surname: string | null } => {
  const [first, ...rest] = name.trim().split(/\s+/);
  return { firstName: first ?? name.trim(), surname: rest.length ? rest.join(' ') : null };
};

// The live days each guest's valid tickets admit (confirmed orders only),
// by guest: a ticket's order item snapshot, every live day or its chosen
// ones still live, as at the door. Guests holding no valid ticket are left
// out of the map. `guestIds` null: every buyer-guest of the event.
export const ticketDaysByGuest = async (eventId: string, guestIds: string[] | null, db: Db = prisma): Promise<Map<string, string[]>> => {
  const result = new Map<string, string[]>();
  if (guestIds !== null && guestIds.length === 0) return result;
  // Named guests: their orders first, then those orders' tickets. In one query
  // Postgres could read every ticket of the event instead, for each payment.
  const theirs = guestIds && (await db.ticketOrder.findMany({ where: { AND: [CONFIRMED_ORDER, { eventId, guestId: { in: guestIds } }] }, select: { id: true } })).map((o) => o.id);
  const tickets = await db.issuedTicket.findMany({
    where: {
      status: 'VALID',
      ...(theirs ? { orderId: { in: theirs } } : { eventId, order: { AND: [CONFIRMED_ORDER, { guestId: { not: null } }] } }),
    },
    select: { orderItemId: true, order: { select: { guestId: true } } },
  });
  if (tickets.length === 0) return result;
  const items = await db.ticketOrderItem.findMany({
    where: { id: { in: [...new Set(tickets.map((t) => t.orderItemId))] } },
    select: { id: true, admitsAllDays: true, admittedDayIds: true },
  });
  const days = await db.eventDay.findMany({ where: { eventId, isArchived: false }, select: { id: true }, orderBy: { date: 'asc' } });
  for (const t of tickets) {
    const guestId = t.order.guestId!;
    const item = items.find((i) => i.id === t.orderItemId)!;
    const admitted = days.filter((d) => item.admitsAllDays || item.admittedDayIds.includes(d.id)).map((d) => d.id);
    const set = new Set([...(result.get(guestId) ?? []), ...admitted]);
    // Keep the event's day order.
    result.set(guestId, days.map((d) => d.id).filter((id) => set.has(id)));
  }
  return result;
};

// Whether this guest holds a valid ticket of a confirmed order now.
export const holdsValidTicket = async (guestId: string, db: Db = prisma): Promise<boolean> =>
  (await db.guest.count({ where: { id: guestId, ...HOLDS_VALID_TICKET } })) > 0;

// A purchase-created guest's invite, in step with their tickets: offered
// every day a ticket of theirs has ever admitted (days are only added, so
// the portal still shows a day whose ticket was voided), attending exactly
// the days their valid tickets admit now, ACCEPTED while they hold one and
// DECLINED once none is left. Invites this service didn't create (an
// invited guest's own) are never touched. Idempotent.
const syncWithinTransaction = async (tx: Tx, guestId: string): Promise<void> => {
  const guest = await tx.guest.findUnique({ where: { id: guestId }, select: { eventId: true } });
  if (!guest) return;
  const invites = await tx.invite.findMany({
    where: { guestId, isArchived: false, createdBy: TICKET_PURCHASE_ACTOR },
    select: { id: true, status: true },
  });
  if (invites.length === 0) return;
  const days = (await ticketDaysByGuest(guest.eventId, [guestId], tx)).get(guestId) ?? [];
  const holds = await holdsValidTicket(guestId, tx);
  for (const invite of invites) {
    if (days.length > 0) {
      await tx.inviteEventDay.createMany({ data: days.map((eventDayId) => ({ inviteId: invite.id, eventDayId })), skipDuplicates: true });
    }
    await tx.attendance.deleteMany({ where: { inviteId: invite.id, eventDayId: { notIn: days } } });
    if (days.length > 0) {
      await tx.attendance.createMany({ data: days.map((eventDayId) => ({ inviteId: invite.id, eventDayId })), skipDuplicates: true });
    }
    const status = holds ? 'ACCEPTED' : 'DECLINED';
    if (invite.status !== status) {
      await tx.invite.update({ where: { id: invite.id }, data: { status, updatedBy: TICKET_PURCHASE_ACTOR } });
    }
  }
};

// A new guest for the buyer, with one invite (the portal's token), as
// self-registration creates one (event-public.repository.ts's
// createRegistrant): accepted, used, by email. Its days and attendance come
// from the sync that follows.
const createBuyerGuest = async (
  tx: Tx,
  order: { eventId: string; buyerName: string; buyerEmail: string; buyerPhone: string | null },
  email: string,
  now: Date
): Promise<string> => {
  const { firstName, surname } = splitBuyerName(order.buyerName);
  const guest = await tx.guest.create({
    data: {
      eventId: order.eventId,
      firstName,
      surname,
      email,
      phoneNumber: order.buyerPhone,
      plusOnesAllowed: 0,
      source: 'TICKET_PURCHASE',
    },
    select: { id: true },
  });
  await tx.invite.create({
    data: {
      eventId: order.eventId,
      guestId: guest.id,
      token: crypto.randomBytes(32).toString('hex'),
      status: 'ACCEPTED',
      used: true,
      usedAt: now,
      deliveryMethod: 'EMAIL',
      createdBy: TICKET_PURCHASE_ACTOR,
      updatedBy: TICKET_PURCHASE_ACTOR,
    },
  });
  return guest.id;
};

// ── The guest's page and their reply (decision D3) ──

export const RSVP_TICKET_HOLDER = 'RSVP_TICKET_HOLDER';

export type ReplyLock = 'HOLDS_TICKETS' | 'TICKETS_CANCELLED';

const REPLY_LOCK_MESSAGES: Record<ReplyLock, string> = {
  HOLDS_TICKETS: 'You have tickets for this event, so there is nothing to reply to: your tickets are your place.',
  TICKETS_CANCELLED:
    'Your tickets for this event were cancelled, so there is nothing to reply to. Contact the organiser if you think this is a mistake.',
};

export const TICKETS_CANCELLED_MESSAGE = 'Your tickets for this event were cancelled, so they no longer admit anyone.';

// Holding a valid ticket locks anyone's reply; a purchase-created guest's is
// locked for good. An invited guest whose tickets are all gone has their
// own invitation back (decision D2).
const replyLockOf = (holds: boolean, source: GuestSource | null): ReplyLock | null =>
  holds ? 'HOLDS_TICKETS' : source === 'TICKET_PURCHASE' ? 'TICKETS_CANCELLED' : null;

// Added to /rsvp/validate's answer.
export interface GuestTicketsPortal {
  // false: the page shows no reply form (RSVP submit refuses it, 409
  // RSVP_TICKET_HOLDER).
  canReply: boolean;
  replyLock: ReplyLock | null;
  // The guest's confirmed orders and their tickets; null while `ticketing`
  // is off, or for a guest who never bought one.
  tickets: {
    // VALID: at least one ticket still admits them. CANCELLED: every one was
    // cancelled, refunded or charged back, and `message` says so.
    status: 'VALID' | 'CANCELLED';
    message: string | null;
    orders: { orderId: string; status: TicketOrderStatus; paidAt: Date | null; ticketsPdf: TicketsPdfState; tickets: OrderTicketView[] }[];
  } | null;
}

// The buyer's guest found by lockBuyer, if they have one already.
export type LockedBuyer = Awaited<ReturnType<typeof eventPublicRepository.findGuestByEmail>>;

// The guest's row for the rest of the transaction, before their invite or
// any stock (the lock order in ticket-stock.repository.ts).
const lockGuest = async (tx: Tx, guestId: string): Promise<void> => {
  await tx.$queryRaw`SELECT "id" FROM "Guest" WHERE "id" = ${guestId} FOR NO KEY UPDATE`;
};

export const buyerGuestService = {
  syncWithinTransaction,
  lockGuest,

  // One confirmation at a time per event and email, so two orders by the
  // same buyer find or create one guest between them; other buyers' go on
  // side by side (EG-80; they used to queue for the event's row, and
  // deadlock over it). The event's row is only shared: that still keeps out
  // an organiser adding guests or a registration, which take it whole.
  lockBuyer: async (tx: Tx, order: { eventId: string; buyerEmail: string; guestId: string | null }): Promise<LockedBuyer> => {
    await tx.$queryRaw`SELECT "id" FROM "Event" WHERE "id" = ${order.eventId} FOR KEY SHARE`;
    const email = normalizeEmail(order.buyerEmail);
    await lockPaymentScope(tx, `ticket-buyer:${order.eventId}:${email}`);
    const existing = await eventPublicRepository.findGuestByEmail(order.eventId, email, tx);
    const guestId = order.guestId ?? existing?.id;
    if (guestId) await lockGuest(tx, guestId);
    return existing;
  },

  // The buyer of an order just confirmed (PAID), as a guest: found by email
  // or created, the order linked to them, and their invite brought in step.
  // `existing`: what lockBuyer found, earlier in the same transaction.
  // Returns the guest's id.
  linkWithinTransaction: async (
    tx: Tx,
    order: { id: string; eventId: string; buyerName: string; buyerEmail: string; buyerPhone: string | null; guestId: string | null },
    existing: LockedBuyer,
    now: Date = new Date()
  ): Promise<string> => {
    if (order.guestId) {
      await syncWithinTransaction(tx, order.guestId);
      return order.guestId;
    }
    let guestId: string;
    if (existing) {
      guestId = existing.id;
      // Buying is the approval (decision D5), for them and their plus-ones,
      // as approving the registration does.
      if (existing.pendingApproval) {
        const decided = { pendingApproval: false, registrationApprovedAt: now, registrationDecidedBy: TICKET_PURCHASE_ACTOR };
        await tx.guest.update({ where: { id: guestId }, data: decided });
        await tx.guest.updateMany({ where: { eventId: order.eventId, hostGuestId: guestId, pendingApproval: true }, data: decided });
      }
      // An invited guest with no live invite has no portal: they get one,
      // kept in step with their tickets like a purchase-created guest's.
      const live = await tx.invite.count({ where: { guestId, isArchived: false } });
      if (live === 0) {
        await tx.invite.create({
          data: {
            eventId: order.eventId,
            guestId,
            token: crypto.randomBytes(32).toString('hex'),
            status: 'ACCEPTED',
            used: true,
            usedAt: now,
            deliveryMethod: 'EMAIL',
            createdBy: TICKET_PURCHASE_ACTOR,
            updatedBy: TICKET_PURCHASE_ACTOR,
          },
        });
      }
    } else {
      guestId = await createBuyerGuest(tx, order, normalizeEmail(order.buyerEmail), now);
    }
    await tx.ticketOrder.update({ where: { id: order.id }, data: { guestId } });
    await syncWithinTransaction(tx, guestId);
    return guestId;
  },

  // Whether this guest may send an RSVP reply (decision D3): not while they
  // hold a valid ticket (their tickets are their place), and never if a
  // purchase created them (with every ticket cancelled, a reply would be a
  // free place at a paid event). null: they may.
  replyRefusal: async (guest: { id: string; source: GuestSource | null }, db: Db = prisma): Promise<HttpError | null> => {
    const lock = replyLockOf(await holdsValidTicket(guest.id, db), guest.source);
    return lock === null ? null : new HttpError(409, REPLY_LOCK_MESSAGES[lock], RSVP_TICKET_HOLDER);
  },

  // What the guest's page (/rsvp/validate) adds for a ticket buyer: whether
  // the reply form is theirs to use, and their tickets, order by order, each
  // named and numbered as on the order page with its QR while valid. The
  // tickets only while `ticketing` is on (a switched-off feature reaches the
  // guest as if the event never had it); the reply lock always.
  portalFor: async (
    guest: { id: string; source: GuestSource | null },
    eventDays: EventForView['eventDays'],
    ticketingOn: boolean
  ): Promise<GuestTicketsPortal> => {
    const holds = await holdsValidTicket(guest.id);
    const replyLock = replyLockOf(holds, guest.source);
    const canReply = replyLock === null;
    if (!ticketingOn) return { canReply, replyLock, tickets: null };
    const orders = (
      await prisma.ticketOrder.findMany({ where: { guestId: guest.id }, include: orderInclude, orderBy: { createdAt: 'asc' } })
    ).filter(orderHasTickets);
    if (orders.length === 0) return { canReply, replyLock, tickets: null };
    return {
      canReply,
      replyLock,
      tickets: {
        status: holds ? 'VALID' : 'CANCELLED',
        message: holds ? null : TICKETS_CANCELLED_MESSAGE,
        orders: orders.map((o) => ({ orderId: o.id, status: o.status, paidAt: o.paidAt, ticketsPdf: ticketsPdfStateOf(o), tickets: toTicketViews(o, { eventDays }) })),
      },
    };
  },

  // The portal token of an order's buyer: their newest live invite.
  portalTokenForOrder: async (orderId: string, db: Db = prisma): Promise<string | null> => {
    const order = await db.ticketOrder.findUnique({ where: { id: orderId }, select: { guestId: true } });
    if (!order?.guestId) return null;
    const invite = await db.invite.findFirst({
      where: { guestId: order.guestId, isArchived: false, guest: { isArchived: false } },
      orderBy: { createdAt: 'desc' },
      select: { token: true },
    });
    return invite?.token ?? null;
  },
};
