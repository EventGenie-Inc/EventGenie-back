import { Prisma } from '@prisma/client';
import { inBoth, without } from '../../shared/prisma/set-join.util.js';

// ─────────────────────────────────────────
//  AN EVENT'S PEOPLE, FOR COUNTING IN SQL (EG-80, Round 3d)
//
//  buyer-guest-where.util.ts's rules as sets for set-join.util.ts. `events`
//  is a text[]: `idsOf(ids)`, or an ARRAY(SELECT ...).
// ─────────────────────────────────────────

export const idsOf = (ids: string[]): Prisma.Sql => Prisma.sql`${ids}::text[]`;

// CONFIRMED_ORDER, by order.
export const confirmedOrders = (events: Prisma.Sql): Prisma.Sql => Prisma.sql`
  SELECT o."id" AS "k", o."guestId" FROM "TicketOrder" o
  WHERE o."eventId" = ANY(${events}) AND (o."status" = 'PAID' OR (o."status" = 'UNDER_REVIEW' AND o."reviewReason" = 'DISPUTE'))`;

const validTickets = (events: Prisma.Sql): Prisma.Sql => Prisma.sql`
  SELECT t."orderId" AS "k", t."id", t."eventId", t."orderItemId", t."ticketTypeId" FROM "IssuedTicket" t WHERE t."eventId" = ANY(${events}) AND t."status" = 'VALID'`;

// The tickets that admit someone, one row each.
export const admittingTickets = (events: Prisma.Sql): Prisma.Sql =>
  inBoth(
    validTickets(events),
    confirmedOrders(events),
    Prisma.sql`l."eventId", l."orderItemId", l."ticketTypeId"`
  );

// What each order bought, by item: which days it admits, and its price.
export const orderItems = (events: Prisma.Sql): Prisma.Sql => Prisma.sql`
  SELECT i."id" AS "k", i."orderId", i."typeName", i."quantity", i."unitPriceCents", i."admitsAllDays", i."admittedDayIds" FROM "TicketOrderItem" i
  WHERE i."ticketTypeId" = ANY(ARRAY(SELECT y."id" FROM "Ticket" y WHERE y."eventId" = ANY(${events})))`;

// PLACES_FROM_RSVP, by guest. `where`: more about the guest, "g". The guests
// first, being the few beside a big sale's buyers.
export const guestsFromRsvp = (events: Prisma.Sql, where: Prisma.Sql): Prisma.Sql => {
  const guests = Prisma.sql`SELECT g.*, g."id" AS "k" FROM "Guest" g WHERE g."eventId" = ANY(${events}) AND g."source" IS NULL AND ${where}`;
  const theirOrders = inBoth(
    Prisma.sql`SELECT o."guestId" AS "k", o."k" AS "orderId" FROM (${confirmedOrders(events)}) o WHERE o."guestId" IS NOT NULL`,
    guests,
    Prisma.sql`l."orderId" AS "k", l."k" AS "guestId"`
  );
  return without(
    guests,
    inBoth(theirOrders, validTickets(events), Prisma.sql`l."guestId" AS "k"`),
    Prisma.sql`l."k", l."eventId", l."hostGuestId", l."selfRegisteredAt", l."firstName", l."surname", l."email", l."phoneNumber"`
  );
};
