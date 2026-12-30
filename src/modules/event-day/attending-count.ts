import { type Prisma } from '@prisma/client';
import { PLACES_FROM_RSVP } from '../ticket-order/buyer-guest-where.util.js';
import { ticketStockRepository, type AttendingDelta } from '../ticket-order/ticket-stock.repository.js';

// ─────────────────────────────────────────
//  THE GUESTS ATTENDING EACH DAY, KEPT AS A NUMBER (EG-80, Round 3)
//
//  EventDayTicketCount.attendingCount is countAttendingByDay's answer
//  (event-day.repository.ts), kept up to date instead of counted on every
//  view and checkout. Whatever can change that answer (a reply, a
//  registration, an approval, an attendance or an invite edited, a guest
//  removed or restored, tickets bought or voided) runs between:
//
//    const attending = await attendingCount.begin(tx, eventId, guestIds);
//    ...the change...
//    await attending.finish();
//
//  begin locks those guests and their plus-ones and reads the days they
//  count on; finish reads them again and adds the difference to the day
//  rows. finish comes last: a busy day's row is then held only until the
//  commit. Two changes of the same party wait for each other at begin, so no
//  difference is added twice.
//
//  The lock order is ticket-stock.repository.ts's: the event first if the
//  change needs it, the guest, their plus-ones, the event's days (shared),
//  and the day rows last. An event with no day rows (nothing with a capacity
//  on sale) costs three short queries and changes nothing.
// ─────────────────────────────────────────

type Tx = Prisma.TransactionClient;

const partyOf = (ids: string[]): Prisma.GuestWhereInput => ({ OR: [{ id: { in: ids } }, { hostGuestId: { in: ids } }] });

// The days these guests and their plus-ones count on now, among `dayIds`.
const countOf = async (tx: Tx, guestIds: string[], dayIds: string[]): Promise<Map<string, number>> => {
  if (guestIds.length === 0) return new Map();
  const rows = await tx.attendance.groupBy({
    by: ['eventDayId'],
    where: {
      eventDayId: { in: dayIds },
      invite: { isArchived: false, status: 'ACCEPTED', guest: { AND: [partyOf(guestIds), { pendingApproval: false, ...PLACES_FROM_RSVP }] } },
    },
    _count: { _all: true },
  });
  return new Map(rows.map((r) => [r.eventDayId, r._count._all]));
};

export interface AttendingChange {
  // What changed so far, for a caller that writes the day rows itself
  // (ticket-stock.repository.ts's sellHeld and unsell).
  delta: () => Promise<AttendingDelta>;
  finish: () => Promise<void>;
}

const NOTHING: AttendingDelta = new Map();
const UNCHANGED: AttendingChange = { delta: async () => NOTHING, finish: async () => {} };

export const attendingCount = {
  // `guestIds`: those already there. `created`: ids of guests the change is
  // about to make, who count on nothing yet.
  begin: async (tx: Tx, eventId: string, guestIds: string[], created: string[] = []): Promise<AttendingChange> => {
    const ids = [...new Set(guestIds)].sort();
    if (ids.length > 0) {
      await tx.$queryRaw`SELECT "id" FROM "Guest" WHERE "id" = ANY(${ids}) ORDER BY "id" FOR NO KEY UPDATE`;
      await tx.$queryRaw`SELECT "id" FROM "Guest" WHERE "hostGuestId" = ANY(${ids}) ORDER BY "id" FOR NO KEY UPDATE`;
    }
    // Shared, against a day row being made from a count that misses this.
    await tx.$queryRaw`SELECT "id" FROM "EventDay" WHERE "eventId" = ${eventId} ORDER BY "id" FOR KEY SHARE`;
    const days = (await tx.eventDayTicketCount.findMany({ where: { eventDay: { eventId } }, select: { eventDayId: true } })).map((d) => d.eventDayId);
    if (days.length === 0) return UNCHANGED;

    const before = await countOf(tx, ids, days);
    const delta = async (): Promise<AttendingDelta> => {
      const after = await countOf(tx, [...ids, ...created], days);
      return new Map(days.map((id): [string, number] => [id, (after.get(id) ?? 0) - (before.get(id) ?? 0)]).filter(([, n]) => n !== 0));
    };
    return {
      delta,
      finish: async () => {
        const changed = await delta();
        if (changed.size > 0) await ticketStockRepository.moveAttending(tx, eventId, changed);
      },
    };
  },
};
