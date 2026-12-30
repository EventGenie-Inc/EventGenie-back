import prisma from '../../shared/prisma/prisma.client.js';
import { type CreateInviteDto, type UpdateInviteDto } from './invite.types.js';
import crypto from 'crypto';
import { parseClientDateTime } from '../../shared/utils/date-input.util.js';
import { GUEST_NOT_AWAITING_APPROVAL, INVITE_TOKEN_USABLE } from '../registration-approval/registration-approval-gate.util.js';
import { type Prisma } from '@prisma/client';
import { ACTIVE_DESIGN } from '../invitation-design/design-kinds.js';
import { attendingCount } from '../event-day/attending-count.js';

// The client or a transaction: the scheduled-reminder worker claims and
// releases cooldowns inside its own transaction.
type Db = Prisma.TransactionClient | typeof prisma;

// An invite's status or archiving decides whether its guest counts as
// attending (attending-count.ts).
const updateCounted = async (tx: Prisma.TransactionClient, id: string, data: Prisma.InviteUpdateInput) => {
  const { eventId, guestId } = await tx.invite.findUniqueOrThrow({ where: { id }, select: { eventId: true, guestId: true } });
  const attending = await attendingCount.begin(tx, eventId, [guestId]);
  const invite = await tx.invite.update({ where: { id }, data });
  await attending.finish();
  return invite;
};
const COUNTED_OPTIONS = { maxWait: 10_000, timeout: 15_000 };

export const inviteRepository = {

  // Excludes plus-ones' invites — they never had one to send, so they don't
  // belong in the invite management / outstanding-invitations / resend
  // list. A plus-one is visible instead via the guest table, where their
  // hostGuestId names their host.
  findAll: (eventId: string) =>
    prisma.invite.findMany({
      where: { eventId, isArchived: false, guest: { hostGuestId: null } },
      include: { guest: true, inviteEventDay: { include: { eventDay: true } } },
      orderBy: { createdAt: 'desc' },
    }),

  findById: (id: string, includeArchived = false) =>
    prisma.invite.findFirst({
      where: { id, ...(includeArchived ? {} : { isArchived: false }) },
      include: {
        guest: true,
        inviteEventDay: { include: { eventDay: true } },
        attendances: { include: { eventDay: true } },
      },
    }),

  // Doubles as the guest-ownership/eligibility check for the bulk-send
  // flow — must filter BOTH isArchived flags explicitly (an invite can be
  // archived independently of its guest and vice versa), plus hostGuestId
  // (a plus-one has no invitation of their own to send). Any requested
  // guestId missing from the result is wrong-event, archived-guest,
  // archived-invite, a plus-one or a registration not approved; the caller
  // sorts those out (invite-selection.util.ts) and sends the rest.
  findByGuestIds: (eventId: string, guestIds: string[]) =>
    prisma.invite.findMany({
      where: {
        eventId,
        guestId: { in: guestIds },
        isArchived: false,
        guest: { isArchived: false, hostGuestId: null, ...GUEST_NOT_AWAITING_APPROVAL },
      },
      // Invited days with their venues — the email names this guest's
      // own days and where each is (invite-dispatch.service.ts).
      include: { guest: true, inviteEventDay: { where: { eventDay: { isArchived: false } }, include: { eventDay: true } } },
    }),

  // The selected guests a send or reminder couldn't take, by id alone and
  // UNSCOPED: invite-selection.util.ts's sortOutUnsendable checks each one's
  // tenant and event itself before naming anyone.
  findSelectedGuests: (guestIds: string[]) =>
    prisma.guest.findMany({
      where: { id: { in: guestIds } },
      select: {
        id: true,
        eventId: true,
        firstName: true,
        surname: true,
        email: true,
        phoneNumber: true,
        isArchived: true,
        hostGuestId: true,
        pendingApproval: true,
        registrationDeclinedAt: true,
        event: { select: { tenantId: true } },
      },
    }),

  markDelivered: (id: string) =>
    prisma.invite.update({ where: { id }, data: { deliveredAt: new Date() } }),

  // Reminder candidates — STRUCTURAL filter only: this event, live invite,
  // live guest, and never a plus-one (hostGuestId: null — a plus-one has
  // no contact and cannot be reminded, so they are excluded here rather
  // than left to fail at send time). Every live invite of each matching
  // guest is returned, deliberately NOT narrowed to status PENDING /
  // delivered: whether a guest "has responded" must be judged across all
  // of their live invites (one ACCEPTED invite means answered, even if an
  // older duplicate is still PENDING), and that cannot be seen once the
  // answered one has been filtered out. invite-reminder.util.ts's
  // classifyGuestForReminder applies the state rules to the result.
  // guestIds omitted = every guest on the event.
  findReminderCandidates: (eventId: string, guestIds?: string[]) =>
    prisma.invite.findMany({
      where: {
        eventId,
        isArchived: false,
        guest: { isArchived: false, hostGuestId: null, ...GUEST_NOT_AWAITING_APPROVAL },
        ...(guestIds ? { guestId: { in: guestIds } } : {}),
      },
      include: { guest: true, inviteEventDay: { where: { eventDay: { isArchived: false } }, include: { eventDay: true } } },
      orderBy: { createdAt: 'desc' },
    }),

  // Atomically claims the right to remind these invites' guests, in one
  // UPDATE that re-checks, at the moment of the write, everything that must
  // still be true for each — still live, still un-responded, not reminded
  // since `cutoff` — so of two overlapping "remind" requests exactly one
  // wins each invite and the guest is reminded once. A read-then-send check
  // could not give that guarantee. Returns the ids it claimed; an invite
  // missing from it was lost, whatever the reason (already reminded, or the
  // guest just answered).
  claimReminders: async (ids: string[], cutoff: Date, claimedAt: Date, db: Db = prisma): Promise<Set<string>> => {
    if (!ids.length) return new Set();
    const claimed = await db.invite.updateManyAndReturn({
      where: {
        id: { in: ids },
        isArchived: false,
        status: 'PENDING',
        OR: [{ lastRemindedAt: null }, { lastRemindedAt: { lte: cutoff } }],
      },
      data: { lastRemindedAt: claimedAt },
      select: { id: true },
    });
    return new Set(claimed.map((i) => i.id));
  },

  // Undoes claims after failed sends so a guest who never received the
  // reminder isn't locked out of the next attempt. Matches on claimedAt so
  // it can only ever undo THIS claim, never a later one. Each invite goes
  // back to its own previous value: one write per distinct value (usually
  // one, never reminded before), not one per invite.
  releaseReminderClaims: async (invites: { id: string; previous: Date | null }[], claimedAt: Date, db: Db = prisma): Promise<void> => {
    const byPrevious = new Map<number | null, { previous: Date | null; ids: string[] }>();
    for (const { id, previous } of invites) {
      const key = previous ? previous.getTime() : null;
      const group = byPrevious.get(key) ?? { previous, ids: [] };
      group.ids.push(id);
      byPrevious.set(key, group);
    }
    for (const { previous, ids } of byPrevious.values()) {
      await db.invite.updateMany({
        where: { id: { in: ids }, lastRemindedAt: claimedAt },
        data: { lastRemindedAt: previous },
      });
    }
  },

  // guest.plusOnes, attendances, rsvpResponses, and ticketPurchases are
  // included so rsvp.service.ts's validate() can hand an edit form
  // everything it needs to prefill a guest's previous answer — validate()
  // is the only caller, and this is its sole query.
  //
  // A removed guest, or a registration awaiting approval or declined, is no
  // invite at all here: the same null as an unknown token, so every guest
  // route answers it identically (registration-approval-gate.util.ts).
  findByToken: (token: string) =>
    prisma.invite.findUnique({
      where: { token, ...INVITE_TOKEN_USABLE },
      include: {
        guest: { include: { plusOnes: { where: { isArchived: false } } } },
        // Guest-facing: an ARCHIVED event day is no longer part of the
        // event, so it is filtered out here rather than in each caller
        // (rsvp.service.ts's validate() and event-program.service.ts's
        // getProgramForInvite both read this list). Archiving a day only
        // flips its flag; the InviteEventDay row survives, which is why
        // this filter is needed at all.
        inviteEventDay: { where: { eventDay: { isArchived: false } }, include: { eventDay: true } },
        attendances: true,
        rsvpResponses: true,
        ticketPurchases: true,
        event: {
          include: {
            eventDays: { where: { isArchived: false } },
            rsvpFields: { where: { isArchived: false }, orderBy: { order: 'asc' } },
            tickets: { where: { isArchived: false, isAvailable: true } },
            // Event Pass batch — alongside eventDays, needed by
            // memory-hub.service.ts's guest-facing paths (which resolve
            // this invite's `.event` into event-scoped tier checks) to
            // resolve entitlement with no extra query.
            eventPass: true,
            // The active invitation design (at most one non-archived row,
            // enforced by a partial unique index) for rsvp.service.ts's
            // validate(), which projects it through toGuestDesign. A CANVAS
            // design's document is the organiser's only and never read here
            // (up to 200KB per validate); its rendered card's file gives its URL.
            // A row of a retired kind isn't found (design-kinds.ts): no design.
            invitationDesigns: {
              where: ACTIVE_DESIGN,
              take: 1,
              omit: { document: true },
              include: { pngStoredFile: { select: { publicId: true, format: true } } },
            },
          },
        },
      },
    }),

  // POST /api/rsvp/qr (rsvp.service.ts's getInviteQr): findByToken's own
  // `where`, so a token opens a QR code exactly when it opens the
  // invitation (a removed, pending or declined guest's is null, like an
  // unknown one), and nothing read beyond what the answer needs.
  findTokenForQr: (token: string) =>
    prisma.invite.findUnique({
      where: { token, ...INVITE_TOKEN_USABLE },
      select: { token: true, event: { select: { isArchived: true } } },
    }),

  // POST /api/rsvp/short-link (rsvp.service.ts's resolveShortLink):
  // findByToken's own `where` on the short code, so a code opens exactly
  // what its token does (a removed, pending or declined guest's, or an
  // archived invite's, is null, like an unknown code).
  findTokenByShortCode: (shortCode: string) =>
    prisma.invite.findUnique({
      where: { shortCode, ...INVITE_TOKEN_USABLE },
      select: { token: true, event: { select: { isArchived: true } } },
    }),

  // invite-short-code.service.ts: a code is written only where the invite
  // has none, so it is never changed once given. Whether it was written.
  setShortCodeIfMissing: async (inviteId: string, shortCode: string): Promise<boolean> => {
    const { count } = await prisma.invite.updateMany({ where: { id: inviteId, shortCode: null }, data: { shortCode } });
    return count === 1;
  },

  findShortCode: async (inviteId: string): Promise<string | null> =>
    (await prisma.invite.findUnique({ where: { id: inviteId }, select: { shortCode: true } }))?.shortCode ?? null,

  // Feeds event-public.service.ts's duplicate-registration path: a
  // returning public registrant is matched back to their existing Guest
  // by contact, then handed the token of THIS invite so they land back
  // in their own RSVP rather than a stranded dead end. Most-recent
  // non-archived invite — a guest can in principle hold more than one
  // (an organiser can archive one invite without archiving its guest,
  // see invite.service.ts's archive), so this picks the one still live.
  findLatestActiveByGuestId: (guestId: string) =>
    prisma.invite.findFirst({
      where: { guestId, isArchived: false },
      orderBy: { createdAt: 'desc' },
    }),

  create: (eventId: string, userId: string, data: CreateInviteDto) =>
    prisma.$transaction(async (tx) => {
      const invite = await tx.invite.create({
        data: {
          eventId,
          guestId: data.guestId,
          token: crypto.randomBytes(32).toString('hex'),
          status: 'PENDING',
          used: false,
          deliveryMethod: data.deliveryMethod,
          // Optional fields must be null (not undefined) for exactOptionalPropertyTypes
          expiresAt: data.expiresAt ? parseClientDateTime(data.expiresAt) : null,
          isArchived: false,
          createdBy: userId,
          updatedBy: userId,
        },
      });

      await tx.inviteEventDay.createMany({
        data: data.invitedDayIds.map((eventDayId) => ({
          inviteId: invite.id,
          eventDayId,
        })),
      });

      return invite;
    }),

  update: (id: string, userId: string, data: UpdateInviteDto) =>
    prisma.$transaction((tx) => updateCounted(tx, id, {
        ...(data.status !== undefined && { status: data.status }),
        ...(data.deliveryMethod !== undefined && { deliveryMethod: data.deliveryMethod }),
        // For nullable DateTime: explicitly set null or the Date value
        ...(data.expiresAt !== undefined && {
          expiresAt: data.expiresAt ? parseClientDateTime(data.expiresAt) : null,
        }),
        updatedBy: userId,
    }), COUNTED_OPTIONS),

  archive: (id: string, userId: string) =>
    prisma.$transaction((tx) => updateCounted(tx, id, { isArchived: true, updatedBy: userId }), COUNTED_OPTIONS),

  // Under the event's row lock, which the finish-time deletion of archived
  // invites' documents takes too (storage-retention.service.ts): a restore
  // lands wholly before that claim (its documents kept) or after it.
  reactivate: (id: string, userId: string, eventId: string) =>
    prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT "id" FROM "Event" WHERE "id" = ${eventId} FOR UPDATE`;
      return updateCounted(tx, id, { isArchived: false, updatedBy: userId });
    }, COUNTED_OPTIONS),
};