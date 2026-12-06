import { type Prisma } from '@prisma/client';
import prisma from '../../shared/prisma/prisma.client.js';
import { HttpError } from '../../shared/errors/http-error.js';
import { guestRepository } from './guest.repository.js';

// ─────────────────────────────────────────
//  GUEST CEILING — a hard safety limit in code, whatever the plan says
//
//  No event ever has more than MAX_GUESTS_PER_EVENT live guests, plus-ones
//  included. It is checked AFTER the plan's own limit (assertGuestsCreatable),
//  so an organiser on a limited plan still hears about their plan first, and
//  a plan left "unlimited" (maxGuestsPerEvent null) can never take an event
//  past it. Unlike the plan's limit, it counts plus-ones: it bounds the rows
//  an event holds (sends, exports, check-in lists), not what was sold.
//
//  Every path that makes a live guest goes through it: organiser add,
//  import, restoring an archived guest, public self-registration (as FULL /
//  PARTY_TOO_LARGE, registration-rules.util.ts) and plus-ones named at RSVP
//  (rsvp.service.ts). Organiser paths answer 422 EVENT_GUEST_CEILING; guest
//  paths answer with their own "event is full" wording and code, never this
//  number (STEERING "Guest-facing responses").
//
//  TICKETS (Ticket 9, Round A, decision D1): a paid order can't be refused,
//  so a guest a ticket purchase creates (Guest.source TICKET_PURCHASE) is
//  never refused or counted here. The cap holds at setup instead: an event's
//  guests plus the total quantity of its ticket types can't exceed it.
//   - a ticket type write that raises the total (assertTicketQuantityWithinCeiling:
//     the type endpoints, the full update, the wizard) and switching sales
//     on (ticket-sales.service.ts) are refused past it;
//   - while an event sells tickets (PAID), every guest path above counts the
//     ticket quantities too (countTowardsCeiling).
//  Each of these runs under the event's row lock (the full update's in its
//  write: assertTicketChangesWithinCeiling, D8), so two saves can't both fit.
//  A legacy type with no quantity counts 0: it isn't sold (checkout refuses
//  it, and sales can't be switched on or resumed with one on sale, D7).
// ─────────────────────────────────────────

export const MAX_GUESTS_PER_EVENT = 5000;
export const EVENT_GUEST_CEILING = 'EVENT_GUEST_CEILING';
export const TICKET_QUANTITY_OVER_CEILING = 'TICKET_QUANTITY_OVER_CEILING';

type Db = Prisma.TransactionClient | typeof prisma;

const n = (value: number): string => value.toLocaleString('en-US');

// True when `additional` more guests would take the event past the ceiling.
export const exceedsGuestCeiling = (currentTotal: number, additional: number): boolean =>
  currentTotal + additional > MAX_GUESTS_PER_EVENT;

// The total quantity of the event's ticket types still on it (ACTIVE or
// HIDDEN; a deleted one is archived). A legacy type with no quantity adds 0.
export const ticketQuantityTotal = async (eventId: string, db: Db = prisma): Promise<number> =>
  (await db.ticket.aggregate({ where: { eventId, isArchived: false }, _sum: { totalQuantity: true } }))._sum.totalQuantity ?? 0;

// What the ceiling counts now: live guests not created by a purchase,
// plus-ones included, and, while the event sells tickets, its ticket types'
// total quantity.
export const countTowardsCeiling = async (
  eventId: string,
  tx?: Prisma.TransactionClient
): Promise<{ guests: number; tickets: number; total: number }> => {
  const db = tx ?? prisma;
  const guests = await guestRepository.countAllForEvent(eventId, tx);
  const event = await db.event.findUnique({ where: { id: eventId }, select: { ticketing: true } });
  const tickets = event?.ticketing === 'PAID' ? await ticketQuantityTotal(eventId, db) : 0;
  return { guests, tickets, total: guests + tickets };
};

// Organiser-facing: add, import and restore.
export const assertWithinGuestCeiling = async (
  eventId: string,
  additional: number,
  tx?: Prisma.TransactionClient
): Promise<void> => {
  const { guests, tickets, total } = await countTowardsCeiling(eventId, tx);
  if (!exceedsGuestCeiling(total, additional)) return;
  const room = Math.max(0, MAX_GUESTS_PER_EVENT - total);
  const has = tickets > 0
    ? `This event has ${n(guests)} and sells up to ${n(tickets)} tickets`
    : `This event has ${n(guests)}`;
  throw new HttpError(
    422,
    `An event can have at most ${n(MAX_GUESTS_PER_EVENT)} guests, plus-ones${tickets > 0 ? ' and tickets' : ''} included. ` +
      `${has}, and this would add ${n(additional)}` +
      (room > 0 ? ` (there is room for ${n(room)} more).` : '.'),
    EVENT_GUEST_CEILING
  );
};

const ticketCeilingError = (guests: number, total: number): HttpError => {
  const room = Math.max(0, MAX_GUESTS_PER_EVENT - guests);
  return new HttpError(
    422,
    `An event can have at most ${n(MAX_GUESTS_PER_EVENT)} guests and tickets together. ` +
      `This event has ${n(guests)} ${guests === 1 ? 'guest' : 'guests'}, so its ticket types can add up to at most ${n(room)} ` +
      `${room === 1 ? 'ticket' : 'tickets'}; these would add up to ${n(total)}.`,
    TICKET_QUANTITY_OVER_CEILING
  );
};

// A ticket type write: the event's total ticket quantity `before` and
// `after` it. Only a write that raises the total is refused, so a type
// saved before this rule keeps saving unchanged.
export const assertTicketQuantityWithinCeiling = (guests: number, before: number, after: number): void => {
  if (after <= before || guests + after <= MAX_GUESTS_PER_EVENT) return;
  throw ticketCeilingError(guests, after);
};

// The full update's ticket changes (PUT /api/events/:eventId/full), judged
// inside its write, under the event's row lock (D8): the same lock the type
// endpoints take (guestRepository.withEventGuestLock), so a type saved
// meanwhile, or a guest added, is counted. The saved quantities are read
// again here, not taken from the plan made before the lock.
export const assertTicketChangesWithinCeiling = async (
  tx: Prisma.TransactionClient,
  eventId: string,
  change: { archives: string[]; updates: { id: string; totalQuantity: number | null }[]; creates: { totalQuantity: number | null }[] }
): Promise<void> => {
  const saved = await tx.ticket.findMany({ where: { eventId, isArchived: false }, select: { id: true, totalQuantity: true } });
  const before = saved.reduce((sum, t) => sum + (t.totalQuantity ?? 0), 0);
  const after =
    saved
      .filter((t) => !change.archives.includes(t.id))
      .reduce((sum, t) => {
        const update = change.updates.find((u) => u.id === t.id);
        return sum + ((update ? update.totalQuantity : t.totalQuantity) ?? 0);
      }, 0) + change.creates.reduce((sum, t) => sum + (t.totalQuantity ?? 0), 0);
  if (after <= before) return;
  assertTicketQuantityWithinCeiling(await guestRepository.countAllForEvent(eventId, tx), before, after);
};

// Switching ticket sales on: the guests and every ticket type's quantity
// must fit, whatever was saved before.
export const ticketSalesCeilingRefusal = async (eventId: string, db?: Prisma.TransactionClient): Promise<HttpError | null> => {
  const guests = await guestRepository.countAllForEvent(eventId, db);
  const total = await ticketQuantityTotal(eventId, db ?? prisma);
  return guests + total > MAX_GUESTS_PER_EVENT ? ticketCeilingError(guests, total) : null;
};
