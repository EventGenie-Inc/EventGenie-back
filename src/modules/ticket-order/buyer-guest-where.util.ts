import { type Prisma } from '@prisma/client';

// ─────────────────────────────────────────
//  WHOSE PLACES COME FROM TICKETS (Ticket 9, Round A; decision D2 in
//  docs/changelog/2026-12-06-1100-ticket-9-round-a.md)
//
//  Plain Prisma `where` fragments, no imports beyond types, so any
//  repository can use them without a module cycle. The rule itself is
//  explained in buyer-guest.service.ts.
// ─────────────────────────────────────────

// An order whose tickets admit someone: PAID, or a chargeback still open
// (check-in's ticketOrderConfirmed, day-capacity's sold count).
export const CONFIRMED_ORDER = {
  OR: [{ status: 'PAID' }, { status: 'UNDER_REVIEW', reviewReason: 'DISPUTE' }],
} as const satisfies Prisma.TicketOrderWhereInput;

// A guest holding at least one valid ticket of a confirmed order now.
export const HOLDS_VALID_TICKET = {
  ticketOrders: { some: { AND: [CONFIRMED_ORDER, { tickets: { some: { status: 'VALID' } } }] } },
} as const satisfies Prisma.GuestWhereInput;

// A guest whose places come from their RSVP: not created by a purchase, and
// holding no valid ticket. Spread into a Guest `where` (its keys: source,
// NOT); every guest count uses it, so a buyer's place is counted once, as
// their tickets.
export const PLACES_FROM_RSVP = {
  source: null,
  NOT: HOLDS_VALID_TICKET,
} as const satisfies Prisma.GuestWhereInput;

// Not created by a purchase: what the plan's guest limit and the 5,000
// guest ceiling count (decision D1). Spread into a Guest `where`.
export const NOT_PURCHASE_CREATED = { source: null } as const satisfies Prisma.GuestWhereInput;
