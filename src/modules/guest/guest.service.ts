import { Readable, type Writable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { guestRepository } from './guest.repository.js';
import { checkInPassService } from '../check-in-pass/check-in-pass.service.js';
import { type CreateGuestDto, type UpdateGuestDto } from './guest.types.js';
import { type PlatformRole } from '@prisma/client';
import { HttpError } from '../../shared/errors/http-error.js';
import prisma from '../../shared/prisma/prisma.client.js';
import { eventService, resolveEventScope } from '../event/event.service.js';
import { eventDayRepository } from '../event-day/event-day.repository.js';
import { assertGuestsCreatable } from '../subscription-tier-config/guest-tier-enforcement.util.js';
import { assertWithinGuestCeiling } from './guest-ceiling.util.js';
import {
  normalizeEmail,
  assertValidEmail,
  normalizePhoneToE164,
  resolvePhoneCountry,
  assertExactlyOneContact,
  assertGuestHasEmail,
  assertValidPlusOnesAllowed,
  findDuplicateEmail,
  guestEmailTaken,
  isGuestEmailUniqueViolation,
} from './guest-validation.util.js';
import { parseImportFile, validateImportRows } from './guest-import.engine.js';
import { buildImportTemplateWorkbook } from './guest-template.util.js';
import { guestExportFilename, guestTicketLabels, writeGuestExport } from './guest-export.util.js';
import { assertGuestExportEnabled } from '../subscription-tier-config/guest-export-tier-enforcement.util.js';
import { resolveTenantScope, isTenantScopeEmptyForList } from '../../shared/utils/tenant-scope.util.js';
import { isFeatureEnabled } from '../../shared/features/feature-flags.js';
import { guestDocumentRepository } from '../guest-document/guest-document.repository.js';
import { eventPublicRepository } from '../event-public/event-public.repository.js';
import { attendingCount } from '../event-day/attending-count.js';
import { HOLDS_VALID_TICKET } from '../ticket-order/buyer-guest-where.util.js';

// Ticket 9, Round B (D10): a guest holding a valid ticket can't be removed.
export const GUEST_HOLDS_TICKETS = 'GUEST_HOLDS_TICKETS';

// Restoring a guest would take public registration past the event's cap.
export const GUEST_RESTORE_OVER_REGISTRATION_CAP = 'GUEST_RESTORE_OVER_REGISTRATION_CAP';

// PUBLIC events have no organiser-built guest list by design — guests
// self-create on RSVP. The frontend never offers add/import for a
// public event, but that's a UI choice, not a backend guarantee;
// invite send/resend already enforce this (assertEventAcceptsInvites
// in invite-dispatch.service.ts) and guest creation needs the same
// backstop.
const assertEventAcceptsOrganiserGuestList = (visibility: string): void => {
  if (visibility !== 'PRIVATE') {
    throw new HttpError(
      400,
      "Public events have no guest list to fill in. Guests add themselves when they RSVP."
    );
  }
};

// The unique index on a live guest's email (guest-validation.util.ts) is
// the same refusal as the pre-checks: 409 GUEST_EMAIL_TAKEN, never a 500.
const rethrowGuestEmailTaken = (err: unknown): never => {
  if (isGuestEmailUniqueViolation(err)) throw guestEmailTaken();
  throw err;
};

export const guestService = {
  // Guest has no tenantId of its own — ownership is transitive through
  // its invites' parent events. Every method gates through
  // eventService.getById() (for event-scoped operations) or an
  // invites-relation filter threaded through guestRepository (for
  // by-id/tenant-wide operations), mirroring event-day.service.ts and
  // user.service.ts respectively.

  getAll: async (requestingRole: PlatformRole, tenantId: string | null, includeArchived = false) => {
    if (requestingRole === 'SUPER_ADMIN') return guestRepository.findAll(undefined, includeArchived);
    // A non-SUPER_ADMIN with no tenantId should never exist — fail closed
    // with an empty list rather than an unscoped, every-tenant query. See
    // tenant-scope.util.ts.
    if (isTenantScopeEmptyForList(requestingRole, tenantId)) return Promise.resolve([]);
    // The event scope (tenant + assignment lock): a locked EVENT_ADMIN sees
    // only their assigned events' guests.
    const scope = await resolveEventScope(requestingRole, tenantId);
    return guestRepository.findAll(scope.tenantId, includeArchived, scope.eventIds);
  },

  getById: async (id: string, requestingRole: PlatformRole, tenantId: string | null, includeArchived = false) => {
    // Tenant first, with this record's own 404 wording; then the event scope
    // adds the assignment lock (a guest of an unassigned event is a 404 too).
    resolveTenantScope(requestingRole, tenantId, 'Guest not found');
    const scope = await resolveEventScope(requestingRole, tenantId);
    const guest = await guestRepository.findById(id, includeArchived, scope.tenantId, scope.eventIds);

    if (!guest) throw new HttpError(404, 'Guest not found');
    return guest;
  },

  // GET /api/guests/:id: the guest, plus documentCount, the documents
  // they sent with their replies that are still kept (every invite of
  // theirs). The organiser is warned with it before archiving: documents
  // of a guest still archived when the event finishes are deleted then.
  getDetail: async (id: string, requestingRole: PlatformRole, tenantId: string | null) => {
    const guest = await guestService.getById(id, requestingRole, tenantId);
    return { ...guest, documentCount: await guestDocumentRepository.countLiveForGuest(id) };
  },

  // Written as it is read (EG-80, Round 3): the whole list as one object
  // kept everyone else waiting while it was made.
  getAllForEvent: async (eventId: string, requestingRole: PlatformRole, tenantId: string | null, includeArchived = false): Promise<(out: Writable) => Promise<void>> => {
    await eventService.getById(eventId, requestingRole, tenantId); // throws 404 if wrong tenant
    // Each guest's tickets, named as everywhere else ([] for a guest with
    // none; Ticket 9, Round C). The orders themselves are not returned.
    const json = async function* () {
      let before = '{"status":"ok","data":[';
      for await (const rows of guestRepository.findAllForEvent(eventId, includeArchived)) {
        yield before + rows.map(({ ticketOrders, ...guest }) => JSON.stringify({ ...guest, tickets: guestTicketLabels(ticketOrders) })).join(',');
        before = ',';
      }
      yield (before === ',' ? '' : before) + ']}';
    };
    return (out) => pipeline(Readable.from(json()), out);
  },

  create: async (eventId: string, userId: string, requestingRole: PlatformRole, tenantId: string | null, data: CreateGuestDto) => {
    const event = await eventService.getById(eventId, requestingRole, tenantId);
    assertEventAcceptsOrganiserGuestList(event.visibility);

    if (!Array.isArray(data.eventDayIds) || !data.eventDayIds.length) {
      throw new HttpError(422, 'Choose at least one day to invite this guest to.');
    }
    const validDayIds = new Set(event.eventDays.map((d) => d.id));
    const unknownDayId = data.eventDayIds.find((id) => !validDayIds.has(id));
    if (unknownDayId) {
      throw new HttpError(400, `Event day '${unknownDayId}' does not belong to this event`);
    }

    // Blank (or whitespace) is "not supplied", never a stored "".
    const email = data.email?.trim() ? normalizeEmail(data.email) : null;
    if (email) assertValidEmail(email);
    const phoneNumber = data.phoneNumber?.trim() ? normalizePhoneToE164(data.phoneNumber, resolvePhoneCountry(data.phoneCountry)) : null;
    // Organiser-created guests are never plus-ones — hostGuestId isn't
    // settable through this path — so contact stays required here.
    assertExactlyOneContact(email, phoneNumber);
    if (!isFeatureEnabled('sms')) assertGuestHasEmail(email);

    const plusOnesAllowed = data.plusOnesAllowed ?? 0;
    assertValidPlusOnesAllowed(plusOnesAllowed);

    // By email only: guests may share a phone (guest-validation.util.ts).
    const existingContacts = await guestRepository.findContactsForEvent(eventId);
    const duplicate = findDuplicateEmail(existingContacts.map((g) => ({ guestId: g.id, email: g.email })), email);
    if (duplicate) throw guestEmailTaken();

    // Counted and written under the event's row lock, so two additions at
    // once can't both pass the plan's limit or the ceiling.
    //
    // Unwrapped to `.guest` — this route's response contract is (and
    // stays) the Guest row alone; the paired Invite that
    // createWithInvite now also returns is consumed by
    // event-public.service.ts's registration path instead.
    const { guest } = await guestRepository.withEventGuestLock(eventId, async (tx) => {
      await assertGuestsCreatable(event, 1, tx);
      return guestRepository.createWithInvite(eventId, userId, {
        firstName: data.firstName ?? null,
        surname: data.surname ?? null,
        email,
        phoneNumber,
        eventDayIds: data.eventDayIds,
        plusOnesAllowed,
      }, tx);
    }).catch(rethrowGuestEmailTaken);
    return guest;
  },

  // Checks only the fields this update changes. The "exactly one contact"
  // rule is a creation rule (guest-validation.util.ts): a guest who has
  // since given both at RSVP, or a phone-only guest kept from before sms
  // was switched off, can still have their name or plus-ones changed.
  update: async (id: string, requestingRole: PlatformRole, tenantId: string | null, data: UpdateGuestDto) => {
    const guest = await guestService.getById(id, requestingRole, tenantId);

    if (data.plusOnesAllowed !== undefined) assertValidPlusOnesAllowed(data.plusOnesAllowed);

    // A blank value clears the field like null does — it used to be
    // stored as "", which then passed as "has a contact" nowhere and as a
    // real value in exports.
    const nextEmail = data.email !== undefined
      ? (data.email === null || !data.email.trim() ? null : normalizeEmail(data.email))
      : guest.email;
    const nextPhone = data.phoneNumber !== undefined
      ? (data.phoneNumber === null || !data.phoneNumber.trim() ? null : normalizePhoneToE164(data.phoneNumber, resolvePhoneCountry(data.phoneCountry)))
      : guest.phoneNumber;

    // Only when a contact field changes is the contact judged, on the
    // guest the change leaves behind. Plus-ones (hostGuestId set) never
    // have a contact and are exempt.
    if (data.email !== undefined || data.phoneNumber !== undefined) {
      if (data.email !== undefined && nextEmail) assertValidEmail(nextEmail);
      // The same duplicate rule as create: one email, one guest per event.
      // Checked only when the email actually changes.
      if (
        data.email !== undefined && nextEmail && nextEmail !== guest.email &&
        (await guestRepository.isEmailUsedByOtherGuest(guest.eventId, nextEmail, guest.id))
      ) {
        throw guestEmailTaken();
      }
      if (!guest.hostGuestId && !nextEmail && !nextPhone) {
        throw new HttpError(422, 'A guest must have either an email or a phone number');
      }
      // With sms off, a contact change can't leave a guest reachable only
      // by phone.
      if (!isFeatureEnabled('sms')) assertGuestHasEmail(nextEmail, guest.hostGuestId);
    }

    return guestRepository.update(id, {
      ...data,
      ...(data.email !== undefined && { email: nextEmail }),
      ...(data.phoneNumber !== undefined && { phoneNumber: nextPhone }),
    }).catch(rethrowGuestEmailTaken);
  },

  // Archiving a guest cascades to every one of their Invites — a bulk
  // send in Part 2 must never dispatch to an archived guest. Mirrors
  // tenant.service.ts's suspend cascade exactly: fetch the affected
  // children first, then one transaction flips the parent plus every
  // child together (no delegation to invite.repository.ts/service.ts for
  // the cascade writes themselves).
  //
  // A guest holding a valid ticket is refused (Ticket 9, Round B, D10: 409
  // GUEST_HOLDS_TICKETS): the organiser cancels their tickets first, so the
  // buyer is told and the places are freed. Checked under the event's row
  // lock, the lock a confirmation links a buyer under, so a payment
  // confirming at the same moment can't slip a ticket past the check.
  archive: async (id: string, requestingRole: PlatformRole, tenantId: string | null) => {
    const guest = await guestService.getById(id, requestingRole, tenantId);

    await guestRepository.withEventGuestLock(guest.eventId, async (tx) => {
      if ((await tx.guest.count({ where: { id, ...HOLDS_VALID_TICKET } })) > 0) {
        throw new HttpError(
          409,
          "This guest has valid tickets. Cancel their tickets first (from the event's ticket sales), then remove them.",
          GUEST_HOLDS_TICKETS
        );
      }
      const attending = await attendingCount.begin(tx, guest.eventId, [id]);
      const invites = await tx.invite.findMany({ where: { guestId: id, isArchived: false } });
      await tx.guest.update({ where: { id }, data: { isArchived: true } });
      for (const invite of invites) {
        await tx.invite.update({ where: { id: invite.id }, data: { isArchived: true } });
      }
      await attending.finish();
    });

    // A removed guest's door codes stop scanning (a removed plus-one's too:
    // the party is reconciled). Restoring issues new ones.
    await checkInPassService.syncPartyQuietly(id);

    // Their uploaded documents are kept, so restoring the guest brings
    // them back. Still archived when the event finishes, they are deleted
    // then (storage-retention.service.ts); the guest details' documentCount
    // is what the organiser is warned with before archiving.
    return guestRepository.findById(id, true);
  },

  reactivate: async (id: string, requestingRole: PlatformRole, tenantId: string | null) => {
    // Must look up including archived — the whole point of reactivate is
    // to find a guest that is currently archived and un-archive them.
    const guest = await guestService.getById(id, requestingRole, tenantId, true);
    // The event, for the plan's limit (its pass can raise it). Archived
    // included, as the guest lookup above never refused a guest of an
    // archived event either.
    const event = await eventService.getScopedWithPass(guest.eventId, requestingRole, tenantId, true);

    // Per the same v1 approach as tenant.service.ts's reactivate: this
    // uniformly reactivates every archived invite under this guest,
    // including any that may have been archived individually (via
    // invite.service.ts's own archive) before the guest itself was
    // archived. A future version could track archive origin (individual
    // vs cascade) to preserve an individually-archived invite through a
    // guest reactivation — out of scope for v1, matching the tenant
    // precedent's documented simplification.
    // A declined registrant comes back with the plus-ones that decline
    // archived (registration-approval.repository.ts's decline stamps them
    // with the same registrationDeclinedAt), never a plus-one removed some
    // other way.
    const party =
      guest.registrationDeclinedAt && !guest.hostGuestId
        ? await guestRepository.findPlusOnesArchivedWith(id, guest.registrationDeclinedAt)
        : [];
    const restoredIds = [id, ...party.map((p) => p.id)];
    const invites = await prisma.invite.findMany({ where: { guestId: { in: restoredIds }, isArchived: true } });

    // A live guest may have this guest's email by now (archiving freed it):
    // restoring would make two, so it is refused, by the unique index if
    // not before.
    //
    // Restoring adds live guests back, so it is held to what adding them
    // is: the plan's own guest limit, then the hard ceiling
    // (guest-ceiling.util.ts), then the event's registration cap, counted
    // and written under the event's row lock (the one registration takes)
    // like add and import. A plus-one doesn't count toward the plan's limit
    // (guestRepository.countForEvent), only toward the ceiling and the cap.
    await guestRepository.withEventGuestLock(guest.eventId, async (tx) => {
      const seatsBefore = event.registrationCap === null ? null : await eventPublicRepository.countSeats(guest.eventId, tx);
      if (guest.isArchived) {
        if (guest.hostGuestId) await assertWithinGuestCeiling(guest.eventId, 1, tx);
        else await assertGuestsCreatable(event, 1, tx);
        if (party.length > 0) await assertWithinGuestCeiling(guest.eventId, restoredIds.length, tx);
      }
      // A declined registration restored is undecided again: back to
      // awaiting approval, so the organiser approves it (which sends the
      // invitation) or declines it once more (registration-approval.service.ts).
      // Its token stays shut until then (registration-approval-gate.util.ts).
      const attending = await attendingCount.begin(tx, guest.eventId, [id]);
      const undecline = { pendingApproval: true, registrationDeclinedAt: null, registrationDecidedBy: null };
      await tx.guest.update({ where: { id }, data: { isArchived: false, ...(guest.registrationDeclinedAt ? undecline : {}) } });
      if (party.length > 0) {
        await tx.guest.updateMany({ where: { id: { in: party.map((p) => p.id) } }, data: { isArchived: false, ...undecline } });
      }
      for (const invite of invites) {
        await tx.invite.update({ where: { id: invite.id }, data: { isArchived: false } });
      }
      await attending.finish();
      // The cap counts registrants who haven't declined and their plus-ones
      // (registration-rules.util.ts). Counted after the write, exactly as
      // registration counts it; a restore that adds seats past the cap is
      // refused and the whole restore rolls back.
      if (event.registrationCap !== null && seatsBefore) {
        const seatsAfter = await eventPublicRepository.countSeats(guest.eventId, tx);
        if (seatsAfter.registeredSeats > seatsBefore.registeredSeats && seatsAfter.registeredSeats > event.registrationCap) {
          throw new HttpError(
            422,
            `Restoring this guest would take registration past its cap of ${event.registrationCap}. ` +
              'Raise the cap in the registration settings, or remove someone else first.',
            GUEST_RESTORE_OVER_REGISTRATION_CAP
          );
        }
      }
    }).catch(rethrowGuestEmailTaken);

    // Back on the list: their door codes again, if they had accepted.
    await checkInPassService.syncPartyQuietly(id);
    return guestRepository.findById(id, true);
  },

  getImportTemplate: async (eventId: string, requestingRole: PlatformRole, tenantId: string | null) => {
    const event = await eventService.getById(eventId, requestingRole, tenantId);
    const eventDays = await eventDayRepository.findAll(eventId);
    return buildImportTemplateWorkbook(event, eventDays, { emailOnly: !isFeatureEnabled('sms') });
  },

  importGuests: async (
    eventId: string,
    userId: string,
    requestingRole: PlatformRole,
    tenantId: string | null,
    file: { buffer: Buffer; originalname: string; mimetype: string },
    // The upload's `phoneCountry` form field: the country a number in the
    // file without a country code is read in. Default ZA.
    phoneCountryRaw?: unknown
  ) => {
    const event = await eventService.getById(eventId, requestingRole, tenantId);
    assertEventAcceptsOrganiserGuestList(event.visibility);
    const phoneCountry = resolvePhoneCountry(phoneCountryRaw);

    const rows = await parseImportFile(file.buffer, file.originalname, file.mimetype);
    const eventDays = await eventDayRepository.findAll(eventId);
    const existingGuests = await guestRepository.findContactsForEvent(eventId);
    const existingContacts = existingGuests.map((g) => ({ guestId: g.id, email: g.email }));

    const { totalRows, validRows, failures } = validateImportRows(rows, eventDays, existingContacts, {
      requireEmail: !isFeatureEnabled('sms'),
      phoneCountry,
    });

    if (validRows.length > 0) {
      // Counted and written under the event's row lock (as add and
      // registration are), with the import's own 30-second allowance. A
      // violation here is a guest added with one of these emails while
      // the file was being checked: nothing was imported (one transaction).
      await guestRepository.withEventGuestLock(eventId, async (tx) => {
        await assertGuestsCreatable(event, validRows.length, tx);
        await guestRepository.bulkCreateWithInvites(eventId, userId, validRows, tx);
      }, 30_000).catch(rethrowGuestEmailTaken);
    }

    return { totalRows, created: validRows.length, failed: failures.length, failures };
  },

  // Celebrate and above (assertGuestExportEnabled). Archived guests are
  // excluded — an export is a working document for the caterer/organiser
  // right now, and someone removed from the list shouldn't reach it.
  // Guests with no name yet (imported by phone, not yet RSVP'd) ARE
  // included: they're invited, and the organiser needs to see the gap,
  // not have it silently hidden. Plus-ones get their own rows (their
  // hostGuestId already comes back on every row from
  // findAllForEvent/findById elsewhere, but export additionally names the
  // host by display name via guest-export.util.ts's groupByHost/hostGuest
  // lookup, since a caterer works from names, not ids).
  // The file's name, and what writes it (EG-80, Round 3: as it is read, never
  // all in memory). Every refusal is thrown before either is returned.
  exportGuests: async (eventId: string, requestingRole: PlatformRole, tenantId: string | null): Promise<{ filename: string; write: (out: Writable) => Promise<void> }> => {
    const event = await eventService.getById(eventId, requestingRole, tenantId);
    await assertGuestExportEnabled(event);

    const withTickets = await guestRepository.hasTicketBuyers(eventId);
    // A DOCUMENT answer is exported as "Received" while its file is kept,
    // never as a link or an id.
    const receivedDocumentIds = await guestDocumentRepository.findLiveAttachedIdsForEvent(eventId);
    return {
      filename: guestExportFilename(event),
      write: (out) => writeGuestExport(out, { eventDays: event.eventDays, rsvpFields: event.rsvpFields, withTickets, receivedDocumentIds }, guestRepository.findForExport(eventId)),
    };
  },
};
