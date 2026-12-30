import crypto from 'crypto';
import { restBetweenBatches } from '../../shared/utils/send-as-written.util.js';
import prisma from '../../shared/prisma/prisma.client.js';
import { type UpdateGuestDto } from './guest.types.js';
import { GUEST_TICKET_ORDERS_INCLUDE } from './guest-export.util.js';
import { type DeliveryMethod, type Prisma } from '@prisma/client';
import { NOT_PURCHASE_CREATED } from '../ticket-order/buyer-guest-where.util.js';

// Guest has no tenantId column of its own — ownership is transitive
// through its direct eventId -> Event -> tenantId. Repository methods
// stay unscoped (or take an optional tenantId that filters through that
// one-hop relation); tenant ownership is enforced by the service layer,
// exactly like event-day.repository.ts / event.repository.ts.
//
// eventIds is the assignment lock (event-assignment-lock.util.ts), from
// eventService's resolveEventScope: a locked EVENT_ADMIN reaches only the
// guests of their assigned events.
const tenantOwnedGuestFilter = (tenantId?: string, eventIds?: string[]) =>
  tenantId || eventIds
    ? {
        event: {
          isArchived: false,
          ...(tenantId ? { tenantId } : {}),
          ...(eventIds ? { id: { in: eventIds } } : {}),
        },
      }
    : {};

export interface CreateGuestWithInviteInput {
  firstName: string | null;
  surname: string | null;
  email: string | null;
  phoneNumber: string | null;
  eventDayIds: string[];
  plusOnesAllowed: number;
}

// Runs `fn` in the caller's transaction when given one, else in its own.
const inTransaction = <T>(
  tx: Prisma.TransactionClient | undefined,
  fn: (tx: Prisma.TransactionClient) => Promise<T>,
  options?: { maxWait: number; timeout: number }
): Promise<T> => (tx ? fn(tx) : prisma.$transaction(fn, options));

const EXPORT_BATCH = 100;
const LIST_BATCH = 250;
const exportGuests = (where: Prisma.GuestWhereInput, take?: number) =>
  prisma.guest.findMany({
    where,
    include: {
      hostGuest: { select: { firstName: true, surname: true } },
      invites: {
        where: { isArchived: false },
        orderBy: { createdAt: 'desc' },
        include: {
          inviteEventDay: { include: { eventDay: true } },
          attendances: true,
          rsvpResponses: true,
        },
      },
      // A buyer-guest's tickets, for their labels (Ticket 9, Round B, D12).
      ticketOrders: GUEST_TICKET_ORDERS_INCLUDE,
    },
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    ...(take !== undefined && { take }),
  });

export const guestRepository = {
  findById: (id: string, includeArchived = false, tenantId?: string, eventIds?: string[]) =>
    prisma.guest.findFirst({
      where: {
        id,
        ...(includeArchived ? {} : { isArchived: false }),
        ...tenantOwnedGuestFilter(tenantId, eventIds),
      },
    }),

  findAll: (tenantId?: string, includeArchived = false, eventIds?: string[]) =>
    prisma.guest.findMany({
      where: {
        ...(includeArchived ? {} : { isArchived: false }),
        ...tenantOwnedGuestFilter(tenantId, eventIds),
      },
      orderBy: { createdAt: 'desc' },
    }),

  // Newest first, LIST_BATCH at a time (EG-80, Round 3).
  findAllForEvent: async function* (eventId: string, includeArchived = false) {
    const batch = (after: { createdAt: Date; id: string } | null) =>
      prisma.guest.findMany({
        where: {
          eventId,
          ...(includeArchived ? {} : { isArchived: false }),
          ...(after && { OR: [{ createdAt: { lt: after.createdAt } }, { createdAt: after.createdAt, id: { lt: after.id } }] }),
        },
        // A buyer-guest's tickets, for their labels (Ticket 9, Round C; the
        // admin console and the export have had them since Round B, D12).
        include: { ticketOrders: GUEST_TICKET_ORDERS_INCLUDE },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        take: LIST_BATCH,
      });
    let last: { createdAt: Date; id: string } | null = null;
    for (;;) {
      const rows: Awaited<ReturnType<typeof batch>> = await batch(last);
      if (rows.length > 0) yield rows;
      if (rows.length < LIST_BATCH) return;
      last = rows[rows.length - 1]!;
      await restBetweenBatches();
    }
  },

  // Feeds both the dedup check (Task 4) and the tier-limit count — one
  // query, non-archived guests currently on this event, contacts only.
  // Is this email held by any OTHER live guest on the event (an email
  // change at RSVP submit, or by the organiser in guestService.update).
  // Compared in normal form on both sides, so a row the lowercase_emails
  // migration skipped still matches its other casing. `email` must already
  // be normalised.
  isEmailUsedByOtherGuest: async (eventId: string, email: string, guestId: string, tx?: Prisma.TransactionClient) => {
    const rows = await (tx ?? prisma).$queryRaw<{ id: string }[]>`
      SELECT "id" FROM "Guest"
      WHERE "eventId" = ${eventId} AND "isArchived" = false AND "id" <> ${guestId}
        AND lower(regexp_replace("email", '^\\s+|\\s+$', '', 'g')) = ${email}
      LIMIT 1`;
    return rows.length > 0;
  },

  findContactsForEvent: (eventId: string) =>
    prisma.guest.findMany({
      where: { eventId, isArchived: false },
      select: { id: true, email: true, phoneNumber: true },
    }),

  // Feeds ONLY the maxGuestsPerEvent tier gate (assertGuestsCreatable) —
  // deliberately excludes plus-ones. That limit is a billing constraint
  // the organiser opted into; a guest declaring a plus-one at RSVP time is
  // not a choice the organiser made, and shouldn't be able to push them
  // over a limit they'd then have to upgrade or prune guests to fix.
  // Nor does a guest a ticket purchase created (decision D1, Ticket 9
  // Round A): tickets never count toward the plan's guest limit.
  countForEvent: (eventId: string, tx?: Prisma.TransactionClient) =>
    (tx ?? prisma).guest.count({ where: { eventId, isArchived: false, hostGuestId: null, ...NOT_PURCHASE_CREATED } }),

  // Serialises everything an organiser does that adds live guests to one
  // event (add, import, restore): the plan's limit and the ceiling are only
  // true while no other addition can commit in between. The same row lock
  // public registration takes (event-public.repository.ts), so these and
  // registrations queue behind each other too. An import holds it longer:
  // its write carries up to 2,000 rows (see bulkCreateWithInvites).
  withEventGuestLock: <T>(eventId: string, fn: (tx: Prisma.TransactionClient) => Promise<T>, timeout = 15_000): Promise<T> =>
    prisma.$transaction(
      async (tx) => {
        await tx.$queryRaw`SELECT "id" FROM "Event" WHERE "id" = ${eventId} FOR UPDATE`;
        return fn(tx);
      },
      { maxWait: 10_000, timeout }
    ),

  // The plus-ones archived by the decline of their host's registration
  // (stamped with the host's registrationDeclinedAt), for restoring them
  // together (guest.service.ts's reactivate).
  findPlusOnesArchivedWith: (hostGuestId: string, declinedAt: Date) =>
    prisma.guest.findMany({
      where: { hostGuestId, isArchived: true, registrationDeclinedAt: declinedAt },
      select: { id: true },
    }),

  // Every live guest, plus-ones included: what the hard guest ceiling
  // (guest-ceiling.util.ts) counts, unlike countForEvent above. Except a
  // guest a ticket purchase created: the ceiling counts the ticket types'
  // quantities instead (guest-ceiling.util.ts's countTowardsCeiling).
  countAllForEvent: (eventId: string, tx?: Prisma.TransactionClient) =>
    (tx ?? prisma).guest.count({ where: { eventId, isArchived: false, ...NOT_PURCHASE_CREATED } }),

  // Feeds guest-export.util.ts — every non-archived guest (primary AND
  // plus-one, both live in this same table) with everything a row needs:
  // hostGuest (for the "Plus-One Of" column, blank on primaries), and
  // each non-archived invite's day/attendance/response data. A guest
  // could in principle carry more than one non-archived invite (nothing
  // stops an organiser creating an extra one); most recent first so the
  // export util's "take the first" is the most-recently-created invite.
  //
  // In batches (EG-80, Round 3): EXPORT_BATCH primaries, oldest first, each
  // batch with their plus-ones.
  findForExport: async function* (eventId: string) {
    let after: { createdAt: Date; id: string } | null = null;
    for (;;) {
      const primaries: Awaited<ReturnType<typeof exportGuests>> = await exportGuests({
        eventId,
        isArchived: false,
        hostGuestId: null,
        ...(after && { OR: [{ createdAt: { gt: after.createdAt } }, { createdAt: after.createdAt, id: { gt: after.id } }] }),
      }, EXPORT_BATCH);
      const last = primaries[primaries.length - 1];
      if (!last) return;
      const plusOnes = await exportGuests({ eventId, isArchived: false, hostGuestId: { in: primaries.map((g) => g.id) } });
      yield [...primaries, ...plusOnes];
      if (primaries.length < EXPORT_BATCH) return;
      after = last;
      await restBetweenBatches();
    }
  },

  hasTicketBuyers: async (eventId: string): Promise<boolean> =>
    (await prisma.ticketOrder.findFirst({ where: { eventId, guest: { isArchived: false }, tickets: { some: {} } }, select: { id: true } })) !== null,
  // Manual single-guest create: Guest + Invite + InviteEventDay together,
  // in one transaction. Invite.deliveredAt stays null — nothing is sent
  // here, that's Part 2. deliveryMethod is inferred from which contact
  // field is present (product rule: exactly one is ever set at this
  // point). Invite creation stays paired with Guest creation even though
  // Guest now has its own eventId — InviteEventDay (the only place day
  // selections are recorded) requires a non-null inviteId, so day
  // selection still needs an Invite to attach to.
  //
  // Returns BOTH rows, not just the guest — event-public.service.ts's
  // self-registration path (G2) needs the invite's token to hand back to
  // the registrant, and this is the one already-batched Guest+Invite
  // transaction in the codebase (reused rather than writing a second
  // one). guest.service.ts's create() is the pre-existing caller; it
  // unwraps `.guest` to keep its own response shape unchanged for the
  // organiser-facing route.
  //
  // `tx`: run inside a transaction the caller holds (guest.service.ts's
  // create, under withEventGuestLock); otherwise it opens its own.
  createWithInvite: (eventId: string, userId: string, data: CreateGuestWithInviteInput, tx?: Prisma.TransactionClient) =>
    inTransaction(tx, async (tx) => {
      const guest = await tx.guest.create({
        data: {
          eventId,
          firstName: data.firstName,
          surname: data.surname,
          email: data.email,
          phoneNumber: data.phoneNumber,
          plusOnesAllowed: data.plusOnesAllowed,
          isArchived: false,
        },
      });

      const invite = await tx.invite.create({
        data: {
          eventId,
          guestId: guest.id,
          token: crypto.randomBytes(32).toString('hex'),
          status: 'PENDING',
          used: false,
          deliveryMethod: (data.email ? 'EMAIL' : 'SMS') as DeliveryMethod,
          expiresAt: null,
          isArchived: false,
          createdBy: userId,
          updatedBy: userId,
        },
      });

      await tx.inviteEventDay.createMany({
        data: data.eventDayIds.map((eventDayId) => ({ inviteId: invite.id, eventDayId })),
      });

      return { guest, invite };
    }),

  // Bulk import create — see guest-import.engine.ts for row validation.
  //
  // IDs are pre-generated client-side so Guest, Invite, and InviteEventDay
  // can each be written with one createMany call (4 queries total,
  // independent of row count) instead of 3 sequential round-trips per row.
  // An earlier per-row-loop version of this method was tested against the
  // real dev DB and blew Prisma's interactive-transaction timeout at just
  // 50 rows (150 sequential round-trips over the network to Neon); this
  // batched form is the actual fix, not just a bigger timeout number.
  bulkCreateWithInvites: (
    eventId: string,
    userId: string,
    rows: { firstName: string | null; surname: string | null; email: string | null; phoneNumber: string | null; eventDayIds: string[]; plusOnesAllowed: number }[],
    tx?: Prisma.TransactionClient
  ) =>
    inTransaction(tx, async (tx) => {
      const guestIds = rows.map(() => crypto.randomUUID());
      const inviteIds = rows.map(() => crypto.randomUUID());

      await tx.guest.createMany({
        data: rows.map((row, i) => ({
          id: guestIds[i]!,
          eventId,
          firstName: row.firstName,
          surname: row.surname,
          email: row.email,
          phoneNumber: row.phoneNumber,
          plusOnesAllowed: row.plusOnesAllowed,
          isArchived: false,
        })),
      });

      await tx.invite.createMany({
        data: rows.map((row, i) => ({
          id: inviteIds[i]!,
          eventId,
          guestId: guestIds[i]!,
          token: crypto.randomBytes(32).toString('hex'),
          status: 'PENDING',
          used: false,
          deliveryMethod: (row.email ? 'EMAIL' : 'SMS') as DeliveryMethod,
          expiresAt: null,
          isArchived: false,
          createdBy: userId,
          updatedBy: userId,
        })),
      });

      await tx.inviteEventDay.createMany({
        data: rows.flatMap((row, i) => row.eventDayIds.map((eventDayId) => ({ inviteId: inviteIds[i]!, eventDayId }))),
      });

      return tx.guest.findMany({ where: { id: { in: guestIds } } });
    // Still four statements, but each carries every row: a full 2,000-row
    // file (MAX_IMPORT_ROWS) took about 11 seconds against the remote test
    // database, past Prisma's 5-second default, and came back as a 500.
    }, { maxWait: 10_000, timeout: 30_000 }),

  update: (id: string, data: UpdateGuestDto) =>
    prisma.guest.update({
      where: { id },
      data: {
        ...(data.firstName !== undefined && { firstName: data.firstName }),
        ...(data.surname !== undefined && { surname: data.surname }),
        ...(data.email !== undefined && { email: data.email }),
        ...(data.phoneNumber !== undefined && { phoneNumber: data.phoneNumber }),
        ...(data.plusOnesAllowed !== undefined && { plusOnesAllowed: data.plusOnesAllowed }),
      },
    }),

  // archive/reactivate are NOT here — archiving/reactivating a guest must
  // cascade to its Invite(s) in one transaction (Part 1.5 Task 2), so that
  // logic lives inline in guest.service.ts, mirroring tenant.service.ts's
  // suspend/reactivate cascade rather than a single-row repository method.
};
