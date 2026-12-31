import crypto from 'crypto';
import prisma from '../../shared/prisma/prisma.client.js';
import { inBoth } from '../../shared/prisma/set-join.util.js';
import { type EventStatus, Prisma } from '@prisma/client';
import { type CreateEventDto, type UpdateEventDto } from './event.types.js';
import { withPlainCoordinates } from './event-coordinates.util.js';
import { parseDeadline } from './event-rsvp-deadline.util.js';
import { syncEventActivity } from '../activity/event-activity.sync.js';
import { eventAssignmentRepository } from '../event-assignment/event-assignment.repository.js';
import { MEDIA_PURGES_INCLUDE } from './event-media-retention.util.js';
import { guestsFromRsvp, idsOf } from './event-people.sql.js';
import { eventFinishesAt, type StatusDerivableEvent } from './event-status.util.js';
import { CARD_DESIGN_INCLUDE } from './event-card-image.util.js';

// An event's public share token: 32 random bytes as 64 hex digits, the one
// format (the backfill migration 20261223230000_ticket_18_share_token_backfill
// makes the same).
export const newShareToken = (): string => crypto.randomBytes(32).toString('hex');

// resolveEffectiveStatus's rule (COMPLETED once its finish has passed), at a
// given instant.
const isFinished =(event: StatusDerivableEvent, now: Date): boolean => {
  const finishesAt = eventFinishesAt(event);
  return finishesAt !== null && finishesAt < now;
};

// A blank host name means "no host line" — stored as null, never "", the
// same as the wizard's materialize path (event-draft.service.ts) has always
// done. Trimmed so "  Sarah & Tom " doesn't print with stray spaces.
export const normalizeHostName = (hostName: string | null | undefined): string | null => {
  const trimmed = typeof hostName === 'string' ? hostName.trim() : '';
  return trimmed ? trimmed : null;
};

// The ownership + archive filter for a lookup of ONE event by id. Every
// by-id read below — the full findById AND the lean variants — builds its
// `where` here, so what a lookup REFUSES (another tenant's event, an archived
// one) is decided in exactly one place and cannot drift between them. This is
// the tenant-isolation boundary for nearly every organiser endpoint; do not
// inline a second copy of it.
//
// eventIds is the assignment lock (event-assignment-lock.util.ts): when
// present, the event must ALSO be one of these, so a locked EVENT_ADMIN's
// unassigned event is the same null (404) as another tenant's. Absent means
// no lock. Supplied by eventService's resolveEventScope, never by hand.
const scopedWhere = (id: string, includeArchived: boolean, tenantId?: string, eventIds?: string[]) => ({
  id,
  ...(includeArchived ? {} : { isArchived: false }),
  ...(tenantId ? { tenantId } : {}),
  ...(eventIds ? { AND: [{ id: { in: eventIds } }] } : {}),
});

type Tx = Prisma.TransactionClient;

// THE ACTIVE EVENTS' ids (see countActive below): published, not archived,
// not finished. `where` narrows further (the tenant; for the event limit,
// no pass or grant).
const activeEventIds = async (db: Tx | typeof prisma, where: Prisma.EventWhereInput, now: Date): Promise<string[]> => {
  const published = await db.event.findMany({
    where: { ...where, isArchived: false, status: 'PUBLISHED' },
    select: { id: true, status: true, eventDays: { where: { isArchived: false }, select: { date: true, endTime: true } } },
  });
  return published.filter((event) => !isFinished(event, now)).map((event) => event.id);
};

// Which events a list holds: the live ones (every organiser list), only the
// archived ones (an organiser's read-only Archived list), or both (the
// super admin's view of a tenant).
export type EventArchiveFilter = 'LIVE' | 'ARCHIVED' | 'ALL';

const archiveWhere = (filter: EventArchiveFilter) =>
  filter === 'LIVE' ? { isArchived: false } : filter === 'ARCHIVED' ? { isArchived: true } : {};

// How many of these invitations are for one of these guests.
const countPlaces = async (invites: Prisma.Sql, guests: Prisma.Sql): Promise<number> => {
  const [row] = await prisma.$queryRaw<{ n: number }[]>`SELECT COUNT(*)::int AS "n" FROM (${inBoth(invites, guests, Prisma.sql`l."k"`)}) x`;
  return row!.n;
};

export const eventRepository = {

  // The full event update (event-full-update.service.ts): every part of an
  // edited event written in one transaction, all or nothing, while holding
  // the event's row lock (the same lock registration, feedback and
  // announcements take), so two full saves of one event never interleave.
  // Generous limits: a save is one write per changed row, and every one is
  // a round trip to a remote database.
  withEventWriteLock: <T>(eventId: string, fn: (tx: Tx) => Promise<T>): Promise<T> =>
    prisma.$transaction(
      async (tx) => {
        await tx.$queryRaw`SELECT "id" FROM "Event" WHERE "id" = ${eventId} FOR UPDATE`;
        return fn(tx);
      },
      { maxWait: 10_000, timeout: 30_000 }
    ),

  // Every method below that returns an Event row passes it through
  // withPlainCoordinates (event-coordinates.util.ts — see its header for
  // why): Decimal columns must not reach a caller or a JSON response.

  // eventIds: the assignment lock, as in scopedWhere above.
  // mediaPurges: the archived-media retention fields
  // (event-media-retention.util.ts's withMediaRetention).
  findAll: async (tenantId?: string, archived: EventArchiveFilter = 'LIVE', eventIds?: string[]) =>
    (
      await prisma.event.findMany({
        where: {
          ...archiveWhere(archived),
          ...(tenantId ? { tenantId } : {}),
          ...(eventIds ? { id: { in: eventIds } } : {}),
        },
        // Ordered by date so "the first day" — whose venue an organiser
        // list shows, now that the venue belongs to the day — is stable.
        include: { eventDays: { where: { isArchived: false }, orderBy: { date: 'asc' } }, ...MEDIA_PURGES_INCLUDE },
        orderBy: { createdAt: 'desc' },
      })
    ).map(withPlainCoordinates),

  // The organisation's list (GET /api/events, Ticket 16): findAll's rows,
  // filtered by state (event-list-state.util.ts's where), each with its
  // active design's card fields for the card's picture
  // (event-card-image.util.ts).
  findList: async (tenantId: string | undefined, stateWhere: Prisma.EventWhereInput, eventIds?: string[]) =>
    (
      await prisma.event.findMany({
        where: {
          AND: [stateWhere, ...(tenantId ? [{ tenantId }] : []), ...(eventIds ? [{ id: { in: eventIds } }] : [])],
        },
        include: { eventDays: { where: { isArchived: false }, orderBy: { date: 'asc' } }, ...MEDIA_PURGES_INCLUDE, ...CARD_DESIGN_INCLUDE },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      })
    ).map(withPlainCoordinates),

  findById: async (id: string, includeArchived = false, tenantId?: string, eventIds?: string[]) => {
    const event = await prisma.event.findFirst({
      where: scopedWhere(id, includeArchived, tenantId, eventIds),
      include: {
        eventDays: { where: { isArchived: false }, orderBy: { date: 'asc' } },
        memoryHub: true,
        tickets: { where: { isArchived: false } },
        rsvpFields: { where: { isArchived: false }, orderBy: { order: 'asc' } },
        program: {
          include: {
            programItems: { where: { isArchived: false }, orderBy: { order: 'asc' } },
          },
        },
        // Event Pass batch — included alongside eventDays (already here)
        // so every event-scoped tier check that receives this object can
        // resolve entitlement (event-entitlement.util.ts's
        // EntitlementDerivableEvent) with no extra query.
        eventPass: true,
        ...MEDIA_PURGES_INCLUDE,
      },
    });
    return event ? withPlainCoordinates(event) : null;
  },

  // LEAN ownership lookup — the same row and the same `scopedWhere` as
  // findById, with only the relations the ownership gate itself needs:
  // eventDays, because the effective status (COMPLETED is derived from the
  // last day, see event-status.util.ts) cannot be resolved without them.
  // findById above pulls six more relations (memoryHub, tickets, rsvpFields,
  // program, programItems, eventPass — each its own query) that most callers
  // never read. See eventService.getScoped for which callers may use this.
  //
  // Deliberately `include`, not a column `select`: the event row is ONE query
  // whichever columns it carries, so trimming columns would save bytes, not
  // round trips, and would force every caller that reads a scalar
  // (visibility, name, rsvpDeadline, ...) onto the heavy variant. What the
  // lean variant drops is the RELATIONS — that is where the cost is.
  findScoped: async (id: string, includeArchived = false, tenantId?: string, eventIds?: string[]) => {
    const event = await prisma.event.findFirst({
      where: scopedWhere(id, includeArchived, tenantId, eventIds),
      include: { eventDays: { where: { isArchived: false } } },
    });
    return event ? withPlainCoordinates(event) : null;
  },

  // findScoped plus the Event Pass — what resolveEventEntitlement needs
  // (EntitlementDerivableEvent = tenantId + eventPass + eventDays), so a tier
  // check can run without the other relations.
  findScopedWithPass: async (id: string, includeArchived = false, tenantId?: string, eventIds?: string[]) => {
    const event = await prisma.event.findFirst({
      where: scopedWhere(id, includeArchived, tenantId, eventIds),
      include: { eventDays: { where: { isArchived: false } }, eventPass: true },
    });
    return event ? withPlainCoordinates(event) : null;
  },

  // THE ACTIVE EVENTS the plan's event limit counts (Ticket 14, Round 3,
  // decision 3): published, not archived, and not finished or cancelled.
  // "Finished" is the existing derived status (event-status.util.ts: a
  // published event whose last live day has ended reads COMPLETED; one with
  // no days never finishes), so the published events are read with their
  // live days and filtered here rather than counted in SQL. Drafts never
  // count.
  //
  // Still never counted, as before: an event that has EVER held an Event
  // Pass (`eventPass: null` is permanent, not just while a pass is active:
  // see event-entitlement.util.ts for why expiry grandfathers rather than
  // re-counting), and a granted event (custom tiers, EventGrant).
  countActive: async (tenantId: string, db: Tx | typeof prisma = prisma, now: Date = new Date()): Promise<number> =>
    (await activeEventIds(db, { tenantId, eventPass: null, eventGrantId: null }, now)).length,

  // The organisation's ACTIVE EVENTS by the same rule (published, not
  // archived, not finished or cancelled; drafts never), Event Pass and
  // granted events included: for what isn't the event limit (Round 7c,
  // GET /api/credits' guest counts; credits are always the organisation's,
  // whatever the event's plan).
  findActiveIds: (tenantId: string, now: Date = new Date()): Promise<string[]> =>
    activeEventIds(prisma, { tenantId }, now),

  // THE EVENT-LIMIT LOCK: one per tenant, held until the transaction ends.
  // Every path that makes an event active (publishing, restoring an archived
  // published event) takes it and then counts the plan's active events
  // (assertWithinEventLimit with the tx), so two at once queue and the
  // second counts the first. Creating an event (always a draft) no longer
  // takes it (Ticket 14, Round 3): drafts never count. A transaction-scoped
  // advisory lock, not the Tenant row: nothing that updates the tenant
  // (billing, team changes) waits on it. The key keeps its old name.
  // $executeRaw: pg_advisory_xact_lock returns void, which $queryRaw can't read.
  lockEventCreation: async (tx: Tx, tenantId: string): Promise<void> => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`event-creation:${tenantId}`}, 0))`;
  },

  // Public self-registration entry point (G2) — resolves an event from
  // its unguessable shareToken alone, no tenant/session context
  // involved. eventDays included so resolveEffectiveStatus can be
  // computed before anything goes out to a guest's browser, exactly
  // like memoryHubRepository.findByShareToken's equivalent include.
  findByShareToken: async (shareToken: string) => {
    const event = await prisma.event.findFirst({
      where: { shareToken, isArchived: false },
      // eventPass included alongside eventDays — event-public.service.ts's
      // register() calls assertGuestsCreatable, which is event-scoped
      // (Event Pass batch) and needs both to resolve entitlement.
      // rsvpFields: the registration form asks the event's questions, in
      // the RSVP form's order (invite.repository.ts's findByToken).
      include: {
        eventDays: { where: { isArchived: false }, orderBy: { date: 'asc' } },
        eventPass: true,
        rsvpFields: { where: { isArchived: false }, orderBy: { order: 'asc' } },
      },
    });
    return event ? withPlainCoordinates(event) : null;
  },

  // Generates (or regenerates, overwriting whatever was there) the
  // public share token — 32 random bytes hex, matching invite/Memory
  // Hub token generation exactly. Regenerating invalidates the old link
  // by construction: the column is overwritten, so the previous value
  // simply stops matching anything.
  generateShareToken: (id: string, userId: string) =>
    prisma.event
      .update({
        where: { id },
        data: { shareToken: newShareToken(), updatedBy: userId },
      })
      .then(withPlainCoordinates),

  // Ticket 18, Round 2 (Levy, 23 Dec): a share token only if the event has
  // none, so the website can link to its public page. Never changes one an
  // organiser may already have shared. Returns how many rows changed.
  ensureShareToken: async (id: string, db: Tx | typeof prisma = prisma): Promise<number> =>
    (await db.event.updateMany({ where: { id, shareToken: null }, data: { shareToken: newShareToken() } })).count,

  // Accepted invites ≈ accepted guests: createWithInvite/bulkCreateWithInvites
  // (guest.repository.ts) create exactly one Invite per Guest, and
  // rsvp.service.ts's submit() flips that SAME invite's status rather than
  // creating a new one — so this never double-counts a guest who RSVP'd.
  // Plus-ones (rsvp.service.ts) keep the same 1:1 invariant — each gets
  // its own Guest+Invite pair, created already ACCEPTED — so they're
  // included here deliberately: they occupy a seat (acceptedGuestCount).
  // Venue capacity is per day now: the same rule, per day, is
  // eventDayRepository.countAttendingByDay (day-capacity.util.ts).
  // A registration awaiting approval isn't accepted by the organiser yet,
  // so it is counted apart (countPendingApprovalForEvent), never here.
  // A guest whose places come from tickets (buyer-guest-where.util.ts's
  // PLACES_FROM_RSVP) isn't counted: tickets never are, here or toward the
  // plan, so a buyer's place is counted once, in the day counts' sold
  // tickets.
  countAcceptedInvitesForEvent: (eventId: string) =>
    countPlaces(
      Prisma.sql`SELECT i."guestId" AS "k" FROM "Invite" i WHERE i."eventId" = ${eventId} AND i."isArchived" = false AND i."status" = 'ACCEPTED'`,
      guestsFromRsvp(idsOf([eventId]), Prisma.sql`g."pendingApproval" = false`)
    ),

  // Registrations awaiting the organiser's approval: `registrations` the
  // registrants, `guests` their seats (registrants and plus-ones, live
  // invites), the same unit as acceptedGuestCount.
  countPendingApprovalForEvent: async (eventId: string) => {
    const [registrations, guests] = await Promise.all([
      prisma.guest.count({ where: { eventId, isArchived: false, hostGuestId: null, pendingApproval: true } }),
      countPlaces(
        Prisma.sql`SELECT i."guestId" AS "k" FROM "Invite" i WHERE i."eventId" = ${eventId} AND i."isArchived" = false`,
        Prisma.sql`SELECT g."id" AS "k" FROM "Guest" g WHERE g."eventId" = ${eventId} AND g."isArchived" = false AND g."pendingApproval" = true`
      ),
    ]);
    return { registrations, guests };
  },

  // Wrapped in a transaction so the event never exists without a
  // MemoryHub — the wizard's materialize path (event-draft.service.ts)
  // already created one; this direct-POST path did not (Memory Hub
  // batch found this gap: "an event without a hub would fail silently
  // the moment someone tries to open it" — confirmed 0 live events were
  // missing one only because none had come through this path yet).
  //
  // assignCreator: the creator is a locked EVENT_ADMIN (eventService.create
  // decides), so they're assigned to the new event in the same transaction —
  // otherwise they'd create an event they can't open.
  //
  // coverFileId: the cover's StoredFile, already accepted
  // (event-cover-image.util.ts). afterCreate runs inside the same
  // transaction with the new event's id (the service attaches the cover
  // there, so a cover another save used in the meantime refuses this one).
  create: (
    tenantId: string,
    userId: string,
    data: CreateEventDto,
    assignCreator = false,
    coverFileId: string | null = null,
    afterCreate?: (tx: Tx, eventId: string) => Promise<void>
  ) =>
    prisma.$transaction(async (tx) => {
      const event = await tx.event.create({
        data: {
          tenantId,
          createdByUserId: userId,
          name: data.name,
          // Optional fields must be null (not undefined) for exactOptionalPropertyTypes
          description: data.description ?? null,
          coverImageUrl: data.coverImageUrl ?? null,
          coverImagePublicId: data.coverImagePublicId ?? null,
          coverFileId,
          status: 'DRAFT',
          visibility: data.visibility ?? 'PRIVATE',
          ticketing: data.ticketing ?? 'FREE',
          hostName: normalizeHostName(data.hostName),
          rsvpDeadline: data.rsvpDeadline ? parseDeadline(data.rsvpDeadline) : null,
          capacity: data.capacity ?? null,
          ticketsRefundable: data.ticketsRefundable ?? false,
          isArchived: false,
          createdBy: userId,
          updatedBy: userId,
        },
      });

      await tx.memoryHub.create({
        data: {
          eventId: event.id,
          title: null,
          description: null,
          isPublic: false,
          opensAt: null,
          isArchived: false,
          createdBy: userId,
          updatedBy: userId,
        },
      });

      if (assignCreator) {
        await eventAssignmentRepository.create(tx, tenantId, userId, event.id, userId);
      }

      if (afterCreate) await afterCreate(tx, event.id);

      // Every event has its activity on the calendar (EG-84).
      await syncEventActivity(tx, event.id, userId);

      return withPlainCoordinates(event);
    }),

  update: (id: string, userId: string, data: UpdateEventDto, db: Tx | typeof prisma = prisma) =>
    db.event.update({
      where: { id },
      data: {
        // Only include fields that are explicitly provided
        ...(data.name !== undefined && { name: data.name }),
        ...(data.description !== undefined && { description: data.description ?? null }),
        ...(data.coverImageUrl !== undefined && { coverImageUrl: data.coverImageUrl ?? null }),
        ...(data.coverImagePublicId !== undefined && { coverImagePublicId: data.coverImagePublicId ?? null }),
        ...(data.visibility !== undefined && { visibility: data.visibility }),
        // Ticket 18: a private event is never on e-velope's website. Every
        // path that makes an event private (PUT /api/events/:id, the full
        // update, the control centre's switch) writes through here, so the
        // website switch goes off in the same statement.
        ...(data.visibility === 'PRIVATE' && { showOnWebsite: false }),
        ...(data.ticketing !== undefined && { ticketing: data.ticketing }),
        // Switched off: nothing left to pause.
        ...(data.ticketing === 'FREE' && { salesPaused: false }),
        ...(data.hostName !== undefined && { hostName: normalizeHostName(data.hostName) }),
        ...(data.rsvpDeadline !== undefined && { rsvpDeadline: data.rsvpDeadline ? parseDeadline(data.rsvpDeadline) : null }),
        ...(data.capacity !== undefined && { capacity: data.capacity ?? null }),
        ...(data.ticketsRefundable !== undefined && { ticketsRefundable: data.ticketsRefundable }),
        updatedBy: userId,
      },
    }).then(withPlainCoordinates),

  // Ticket 18: the event's "Show on e-velope's website" switch. On only
  // while the event is still PUBLIC and live, in the same statement, so a
  // change to private racing it can't leave a private event on the website
  // (that change also clears it: update above). Returns how many rows
  // changed (0: no longer public).
  setShowOnWebsite: async (id: string, userId: string, showOnWebsite: boolean, db: Tx | typeof prisma = prisma): Promise<number> =>
    (
      await db.event.updateMany({
        where: { id, isArchived: false, ...(showOnWebsite && { visibility: 'PUBLIC' as const }) },
        data: { showOnWebsite, updatedBy: userId },
      })
    ).count,

  // archivedAt starts the Memory Hub retention clock
  // (media-retention.service.ts). Only a live event is archived (the caller
  // looks it up live first), so archiving never moves an existing clock.
  archive: (id: string, userId: string, db: Tx | typeof prisma = prisma) =>
    db.event
      .update({
        where: { id },
        data: { isArchived: true, archivedAt: new Date(), updatedBy: userId },
      })
      .then(withPlainCoordinates),

  // SUPER_ADMIN support action — mirrors user.repository.ts/tenant.repository.ts's
  // reactivate. Clearing archivedAt cancels a media purge that hasn't begun:
  // the sweep only claims an event still archived at that archivedAt, under
  // this same row (media-retention.repository.ts's claimPurge locks it).
  reactivate: (id: string, userId: string, db: Tx | typeof prisma = prisma) =>
    db.event
      .update({
        where: { id },
        data: { isArchived: false, archivedAt: null, updatedBy: userId },
      })
      .then(withPlainCoordinates),

  // The only writer of Event.status — publish() and cancel() in
  // event.service.ts are the sole callers. Kept separate from the
  // generic update() above (which no longer accepts a status field at
  // all) so a status transition can never be smuggled through a plain
  // PUT /api/events/:id alongside unrelated field edits.
  // `unlessStatus` makes the write conditional: it throws P2025 (Prisma's
  // record-not-found) when the event is already in that status. Cancel
  // passes CANCELLED, so of two cancels racing only one succeeds, and
  // guests get one cancellation email, not two.
  // Cancelling records cancelledAt: the cancelled event's documents are
  // deleted 30 days later (storage-retention.service.ts).
  updateStatus: (id: string, userId: string, status: EventStatus, unlessStatus?: EventStatus, db: Tx | typeof prisma = prisma) =>
    db.event
      .update({
        where: { id, ...(unlessStatus ? { status: { not: unlessStatus } } : {}) },
        data: { status, updatedBy: userId, ...(status === 'CANCELLED' && { cancelledAt: new Date() }) },
      })
      .then(withPlainCoordinates),
};