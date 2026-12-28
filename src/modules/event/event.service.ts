import { syncEventActivity } from '../activity/event-activity.sync.js';
import { adminAuditService } from '../admin-audit/admin-audit.service.js';
import { ADMIN_AUDIT_ACTIONS } from '../admin-audit/admin-audit.types.js';
import { dayHasVenue } from '../event-day/event-day-venue.util.js';
import { resolveEventDocumentStorage } from '../storage-retention/document-storage.util.js';
import { eventRepository } from './event.repository.js';
import { type CreateEventDto, type UpdateEventDto } from './event.types.js';
import { type PlatformRole, type EventStatus, type EventTicketing, type EventVisibility } from '@prisma/client';
import { HttpError } from '../../shared/errors/http-error.js';
import { assertEventCreatable, assertEventPublishable, assertEventRestorable, assertEventUpdatable } from '../subscription-tier-config/event-tier-enforcement.util.js';
import { withMediaRetention } from './event-media-retention.util.js';
import { withEffectiveStatus, assertEventIsPublished, type EventDayLike } from './event-status.util.js';
import { type EntitlementDerivableEvent } from '../event-pass/event-entitlement.util.js';
import { assertValidRsvpDeadline, parseDeadline } from './event-rsvp-deadline.util.js';
import { assertValidCapacity } from './event-capacity.util.js';
import { eventDayRepository } from '../event-day/event-day.repository.js';
import { capacityWarningsFor, countAttendingForDays, logLegacyCapacity, warningsFromCounts } from '../event-day/day-capacity.util.js';
import { assertValidHostName, assertHostNamePresent, assertHostNamePresentAfterEdit } from './event-host-name.util.js';
import { isInternalTenant } from '../tenant/internal-tenant.util.js';
import { acceptCover, applyCoverChange, planCoverChange, type CoverChange } from './event-cover-image.util.js';
import prisma from '../../shared/prisma/prisma.client.js';
import { storedFileService } from '../storage/stored-file.service.js';
import { resolveGuestLimit } from '../subscription-tier-config/guest-tier-enforcement.util.js';
import { resolveEventPlanView } from '../subscription-tier-config/event-plan-view.util.js';
import { guestRepository } from '../guest/guest.repository.js';
import { resolveTenantScope, isTenantScopeEmptyForList } from '../../shared/utils/tenant-scope.util.js';
import { canAccessEvents } from '../../shared/utils/event-access.util.js';
import { publicEventLinkFor } from '../../shared/utils/share-url.util.js';
import { assertPaidTicketingAvailable } from '../ticket/ticketing-availability.util.js';
import { assertNotCreatedPaid, assertTicketingSaveAllowed, assertPaidEventIsPublic } from '../ticket-sales/ticket-sales-rules.util.js';
import { assertPublicEventsAvailable } from './public-events-availability.util.js';
import { isFeatureEnabled } from '../../shared/features/feature-flags.js';
import { eventAssignmentLock, eventIdsFilter } from '../event-assignment/event-assignment-lock.util.js';
import { eventAssignmentRepository } from '../event-assignment/event-assignment.repository.js';
import { isRecordNotFound } from '../../shared/utils/prisma-error.util.js';
import { feedbackRepository } from '../feedback/feedback.repository.js';
import { eventListStateWhere, type EventListState } from './event-list-state.util.js';
import { withCardImage } from './event-card-image.util.js';

// WHO may look up an event, decided once for getById and the lean lookups
// below: SUPER_ADMIN is unscoped (that is the role's purpose); everyone else
// is scoped to their own tenant. A non-SUPER_ADMIN with no tenantId now
// fails CLOSED (resolveTenantScope throws 404) instead of falling through
// to an unscoped lookup — see tenant-scope.util.ts for why. Security sweep
// before G3: this used to convert null to undefined and silently widen the
// query to every tenant; not reachable through the ordinary self-service
// signup/create paths, but reachable the moment a SUPER_ADMIN creates an
// EVENT_ADMIN or TENANT_ADMIN without a tenantId (POST /api/users lets a
// SUPER_ADMIN omit it), and that role sits behind requireEventAdmin on
// nearly every organiser route.
// The one required organiser field on the event row itself (the venue is
// per day now, event-day-venue.util.ts). 422 with a message an organiser
// can act on — previously a missing name reached Prisma and came back as a
// generic 500, and a blank one was saved.
const assertEventName = (name: unknown): void => {
  if (typeof name !== 'string' || !name.trim()) {
    throw new HttpError(422, 'Your event needs a name.');
  }
};

// ─────────────────────────────────────────
//  THE EVENT SCOPE — who may see which events, decided here and only here
//
//  Three layers, in order:
//  1. Tenant (resolveTenantScope): SUPER_ADMIN unscoped; everyone else
//     confined to their own tenant, failing closed without one.
//  2. The assignment lock (event-assignment-lock.util.ts): a locked
//     EVENT_ADMIN (one with any EventAssignment rows) is further confined
//     to their assigned events. Their user id comes from the request viewer
//     (request-viewer.context.ts), so no caller has to pass it.
//  3. Event access (Ticket 23; event-access.util.ts): a role that may not
//     reach events at all (a vendor admin) is confined to none: eventIds is
//     [], so every lookup is the 404 and every list empty, whatever a route
//     lets past (the routes refuse them first, requireEventAdmin).
//
//  Every by-id lookup (getById, getScoped, getScopedWithPass) and the list
//  (getAll) resolves its scope here, and every event sub-resource (days,
//  program, guests, invites, RSVP fields, check-in, Memory Hub, Event Pass,
//  tickets, invitation design, uploads) gates on one of those lookups, so
//  an unassigned event is the same 404 as another tenant's everywhere.
//  /api/guests/:id, which reaches a guest without an event in its URL, uses
//  resolveEventScope directly (guest.service.ts). Do not build an event
//  `where` anywhere else.
// ─────────────────────────────────────────
export interface EventScope {
  tenantId: string | undefined;
  // Present only for a locked caller: the event must be one of these ([]:
  // none, a role with no event access).
  eventIds: string[] | undefined;
}

export const resolveEventScope = async (requestingRole: PlatformRole, tenantId: string | null): Promise<EventScope> => {
  const scopedTenantId = resolveTenantScope(requestingRole, tenantId, 'Event not found');
  if (!canAccessEvents(requestingRole)) return { tenantId: scopedTenantId, eventIds: [] };
  const lock = await eventAssignmentLock.resolveForRequest(requestingRole);
  return { tenantId: scopedTenantId, eventIds: eventIdsFilter(lock) };
};

// A locked member who creates an event is assigned to it (in the create
// transaction), or they couldn't open what they just made. "Locked" is read
// from the rows themselves: only an EVENT_ADMIN can hold assignments
// (team.service.ts refuses them for any other role and clears them on a
// promotion), so any rows at all means a locked EVENT_ADMIN. An unlocked
// creator stays unlocked: assigning them would narrow them to one event.
// Shared with the wizard's materialize (event-draft.service.ts).
// Cancel on an event whose last day has passed. Its own code, apart from the
// "already cancelled" 409, so the organiser's screen can say which.
export const EVENT_ALREADY_HAPPENED = 'EVENT_ALREADY_HAPPENED';

// ─────────────────────────────────────────
//  THE CHECKS ON AN EVENT UPDATE — written once, for PUT /api/events/:id
//  and the full event update (event-full-update.service.ts)
// ─────────────────────────────────────────

// The request's own values, before the event is even looked up.
export const assertEventFieldsValid = (data: UpdateEventDto): void => {
  if (data.name !== undefined) assertEventName(data.name);
  assertValidCapacity(data.capacity);
  assertValidHostName(data.hostName);
};

// Everything that needs the stored event. `days` is the event's live days
// as they will be once this save lands: its stored days for a plain event
// PUT, the edited list for the full update (the RSVP deadline can't be
// after the last of THOSE).
//
// Returns what the save does to the event's cover file (null: nothing),
// for the caller to apply inside its write (applyCoverChange).
export const assertEventUpdateAllowed = async (
  event: EntitlementDerivableEvent & {
    id: string;
    tenantId: string;
    coverImageUrl: string | null;
    coverImagePublicId: string | null;
    coverFileId: string | null;
    ticketing: EventTicketing;
    visibility: EventVisibility;
  },
  data: UpdateEventDto,
  days: EventDayLike[]
): Promise<CoverChange | null> => {
  // A new cover is accepted against the EVENT's tenant (right for a
  // SUPER_ADMIN too), through its StoredFile, and measured by Cloudinary:
  // too large, it is refused and requested for deletion. The id already
  // stored on this event is not re-checked (event-cover-image.util.ts).
  const coverChange = await planCoverChange(event, data);

  if (data.rsvpDeadline !== undefined) {
    // rejectPast: false — an organiser deliberately closing RSVPs early
    // by setting the deadline to "now" on a live event is legitimate;
    // only a past deadline at CREATION time is rejected (see create()).
    assertValidRsvpDeadline(data.rsvpDeadline ? parseDeadline(data.rsvpDeadline) : null, days, { rejectPast: false });
  }

  // Only a CHANGE to paid/public is refused while the feature is off.
  // Past that point, a switched-off feature's value can only be the one
  // already stored, so it stays out of the tier and payout checks below:
  // re-saving an older paid event must not 403 on a plan or ask for bank
  // details, whose routes are off too.
  assertPaidTicketingAvailable(data.ticketing, event.ticketing);
  assertPublicEventsAvailable(data.visibility, event.visibility);
  // Paid only through the ticket sales switch; a paid event stays public
  // (ticket-sales-rules.util.ts). Before any plan check.
  await assertTicketingSaveAllowed(event, data);
  // Limits are checked when something is created or switched on, never
  // when it is used: only a CHANGE to public is held to the plan. The stored
  // value re-sent by a full-form save passes, so an organisation whose plan
  // lapsed (to Free, say) can still edit its public or paid event, and a
  // paid event keeps selling. (A change to PAID never gets here: it is the
  // ticket sales switch's, which checks the plan and the payout account when
  // sales are switched on; ticket-sales.service.ts.)
  const visibility = isFeatureEnabled('publicEvents') && data.visibility !== event.visibility ? data.visibility : undefined;
  await assertEventUpdatable(event, {
    ...(visibility !== undefined && { visibility }),
  });
  return coverChange;
};

export const isCreatorLocked = async (userId: string): Promise<boolean> =>
  (await eventAssignmentRepository.countForUser(userId)) > 0;

export const eventService = {

  // Both list and detail flow through the SAME withEffectiveStatus
  // presenter, so they can never disagree about a given event's
  // status — there is no separate code path either could drift from.
  //
  // A locked EVENT_ADMIN's list holds only their assigned events.
  //
  // feedbackGiven: whether the event has its organiser feedback (the
  // card's "How did it go?" prompt), read for the whole list in one query.
  // Left out while `feedback` is off, like the feature's routes.
  //
  // state: which events (Ticket 16, Round 1: the filter pill;
  // event-list-state.util.ts), ACTIVE (not archived) by default; ARCHIVED is
  // the older ?archived=true. Archived ones are read-only, the same scope and
  // lock. Every event carries archivedAt and when its Memory Hub media is
  // deleted (withMediaRetention), and its card's picture (cardImageUrl and
  // cardImageSource: the cover, else the invitation design's card, else
  // null for the default card; event-card-image.util.ts).
  getAll: async (requestingRole: PlatformRole, tenantId: string | null, { state = 'ACTIVE' }: { state?: EventListState } = {}) => {
    if (isTenantScopeEmptyForList(requestingRole, tenantId)) return [];
    const scope = await resolveEventScope(requestingRole, tenantId);
    // No events at all (a vendor admin): nothing to read.
    if (scope.eventIds?.length === 0) return [];
    const events = (await eventRepository.findList(scope.tenantId, eventListStateWhere(state, new Date()), scope.eventIds))
      .map(withCardImage)
      .map(withEffectiveStatus)
      .map((event) => withMediaRetention(event));
    if (!isFeatureEnabled('feedback')) return events;
    const withFeedback = await feedbackRepository.findEventIdsWithFeedback(events.map((e) => e.id));
    return events.map((e) => ({ ...e, feedbackGiven: withFeedback.has(e.id) }));
  },

  // includeArchived is only ever true for the SUPER_ADMIN restore flow
  // (reactivate below, and tenantService.getEvents) — every other call
  // site relies on the default so an archived event stays a 404 for
  // everyone else, cross-tenant-access included.
  //
  // THE FULL EVENT — eight queries (the event plus seven relations). Use it
  // only where the relations are actually read or returned: guest export
  // (rsvpFields), the write endpoints that return the event in their
  // response (update/publish/cancel/reactivate), and getDetail. Every other
  // caller wants getScoped or getScopedWithPass below.
  //
  // includeArchived is also true for the read-only views of an archived
  // event an organiser may open (getDetail, the Memory Hub's reads and
  // download): never for a write.
  getById: async (id: string, requestingRole: PlatformRole, tenantId: string | null, includeArchived = false) => {
    const scope = await resolveEventScope(requestingRole, tenantId);
    const event = await eventRepository.findById(id, includeArchived, scope.tenantId, scope.eventIds);

    if (!event) throw new HttpError(404, 'Event not found');
    return withMediaRetention(withEffectiveStatus(event));
  },

  // THE LEAN OWNERSHIP GATE — the event row plus its live days, two queries
  // instead of getById's eight. Refuses exactly what getById refuses (same
  // scope helper, same repository filter): another tenant's event, an
  // archived event and a missing one are all the same 404, and `status` is
  // the EFFECTIVE status (a finished event reads COMPLETED) because eventDays
  // — everything resolveEffectiveStatus needs — are loaded.
  //
  // The return type has NO eventPass, tickets, rsvpFields, program or
  // memoryHub, so a caller that reads one fails to compile rather than
  // silently getting undefined: moving a caller here is checked by tsc.
  // A caller that needs the Event Pass (any tier/entitlement check) uses
  // getScopedWithPass; one that needs the other relations, or returns the
  // event to a client, stays on getById.
  getScoped: async (id: string, requestingRole: PlatformRole, tenantId: string | null, includeArchived = false) => {
    const scope = await resolveEventScope(requestingRole, tenantId);
    const event = await eventRepository.findScoped(id, includeArchived, scope.tenantId, scope.eventIds);

    if (!event) throw new HttpError(404, 'Event not found');
    return withEffectiveStatus(event);
  },

  // getScoped plus the Event Pass — three queries. What every tier check
  // needs (EntitlementDerivableEvent = tenantId + eventPass + eventDays).
  getScopedWithPass: async (id: string, requestingRole: PlatformRole, tenantId: string | null, includeArchived = false) => {
    const scope = await resolveEventScope(requestingRole, tenantId);
    const event = await eventRepository.findScopedWithPass(id, includeArchived, scope.tenantId, scope.eventIds);

    if (!event) throw new HttpError(404, 'Event not found');
    return withEffectiveStatus(event);
  },

  // Detail-view read only — adds extra queries on top of getById, so
  // this is deliberately NOT what every internal ownership-gate call
  // (guest/event-day/invite/attendance services all call plain getById)
  // pays on every request; only the actual GET /:id route uses this.
  //
  // guestLimit reuses resolveGuestLimit — the same resolution
  // assertGuestsCreatable enforces at write time — so this can never
  // tell an organiser they have room only for the write to then be
  // refused. currentCount is guestRepository.countForEvent, the exact
  // denominator that check compares against (organiser-added guests,
  // excluding plus-ones), not acceptedGuestCount above, which counts a
  // different thing (accepted invites, plus-ones included).
  //
  // An archived event is readable here (includeArchived), so an organiser can
  // open it from their Archived list and see its retention dates.
  //
  // documentStorage (while documentFields is on): the guests' documents'
  // own storage, used against the plan's allowance, nearLimit over 80%, and
  // deletesAt for the retention countdown (document-storage.util.ts).
  getDetail: async (id: string, requestingRole: PlatformRole, tenantId: string | null, { includeArchived = false }: { includeArchived?: boolean } = {}) => {
    const event = await eventService.getById(id, requestingRole, tenantId, includeArchived);
    const acceptedGuestCount = await eventRepository.countAcceptedInvitesForEvent(id);
    const pendingApproval = await eventRepository.countPendingApprovalForEvent(id);
    const guestLimitInfo = await resolveGuestLimit(event);
    const currentGuestCount = await guestRepository.countForEvent(id);
    const documentStorage = isFeatureEnabled('documentFields') ? await resolveEventDocumentStorage(event) : undefined;
    // What applies to this event after the custom tier, Event Pass and grant
    // rules (event-plan-view.util.ts): the frontend reads these, never
    // working out a granted event's features itself.
    const plan = await resolveEventPlanView(event, guestLimitInfo);
    // Per day: how many people attend it (day-capacity.util.ts's ATTENDING
    // count: accepted guests, by acceptedGuestCount's rule, plus valid sold
    // tickets admitting the day; never holds), against its own capacity.
    const attendingByDay = await countAttendingForDays(event.eventDays.map((d) => d.id));
    return {
      ...event,
      plan,
      eventDays: event.eventDays.map((d) => ({ ...d, attendingCount: attendingByDay.get(d.id) ?? 0 })),
      // Every live day with more people attending than its venue capacity
      // (informational: nothing is refused for it). Empty when none is.
      capacityWarnings: warningsFromCounts(event.eventDays, attendingByDay),
      ...(documentStorage && { documentStorage }),
      // Event-wide, as before. Venue capacity is per day now: compare each
      // day's attendingCount with its capacity, never this with the
      // deprecated event-level capacity.
      acceptedGuestCount,
      // Registrations awaiting approval, never in acceptedGuestCount:
      // the registrants (as the registration settings count them) and
      // their seats, plus-ones included.
      pendingApprovalCount: pendingApproval.registrations,
      pendingApprovalGuestCount: pendingApproval.guests,
      guestLimit: {
        limit: guestLimitInfo.limit, // null = unlimited; the object itself is always present
        currentCount: currentGuestCount,
        source: guestLimitInfo.boundByPass ? 'PASS' : 'PLAN',
        // The effective standard tier; null on a custom tier, which planName
        // names (display only).
        tenantTier: guestLimitInfo.tenantTier,
        planName: guestLimitInfo.planName,
        passTier: guestLimitInfo.passTier,
        passActive: guestLimitInfo.passActive,
      },
    };
  },

  // `template`: a super admin's template in the internal organisation
  // (event-grant.service.ts), which needs no host name: each granted copy
  // takes its receiving organisation's name (STEERING "Host name").
  create: async (tenantId: string, userId: string, data: CreateEventDto, { template = false }: { template?: boolean } = {}) => {
    assertEventName(data.name);
    assertValidCapacity(data.capacity);
    // Deprecated (day-capacity.util.ts). This route creates no days, so
    // there is no venue day to apply it to: it is stored on the event
    // column, which nothing reads; each day's capacity is set on the day.
    if (data.capacity !== undefined && data.capacity !== null) logLegacyCapacity('POST /api/events');
    assertValidHostName(data.hostName);
    // A cover from our uploader: accepted through its StoredFile (this
    // tenant's, signed for no event or this new one) and measured by
    // Cloudinary; too large, refused and requested for deletion.
    const coverFileId = data.coverImagePublicId ? await acceptCover(tenantId, null, data.coverImagePublicId, data.coverImageUrl) : null;
    // No event days exist yet on this path (direct POST never creates
    // them — see event-day.router.ts), so there's nothing to compare the
    // deadline against beyond "not in the past".
    assertValidRsvpDeadline(data.rsvpDeadline ? parseDeadline(data.rsvpDeadline) : null, [], { rejectPast: true });
    assertPaidTicketingAvailable(data.ticketing);
    assertPublicEventsAvailable(data.visibility);
    // Never created paid: ticket sales are switched on afterwards, once the
    // event has ticket types (ticket-sales-rules.util.ts).
    assertNotCreatedPaid(data.ticketing);
    await assertEventCreatable(tenantId, {
      ...(data.visibility !== undefined && { visibility: data.visibility }),
      ...(data.ticketing !== undefined && { ticketing: data.ticketing }),
    });
    // Last, so every other refusal (and its code) comes first.
    if (!template) assertHostNamePresent(data.hostName);
    return eventRepository.create(
      tenantId,
      userId,
      data,
      await isCreatorLocked(userId),
      coverFileId,
      coverFileId ? (tx, eventId) => storedFileService.attach(tx, coverFileId, { eventId }) : undefined
    );
  },

  update: async (id: string, userId: string, requestingRole: PlatformRole, tenantId: string | null, data: UpdateEventDto) => {
    assertEventFieldsValid(data);
    // Tier rules are evaluated against the EVENT's owning tenant, not the
    // requester's — a SUPER_ADMIN editing a FREE tenant's event must still
    // be bound by that tenant's plan, and a SUPER_ADMIN has no tenantId of
    // their own to fall back on.
    const event = await eventService.getById(id, requestingRole, tenantId);
    const coverChange = await assertEventUpdateAllowed(event, data, event.eventDays);
    // Last, as in the full update: an older event with no host name gets
    // one on its next edit. A template (the internal organisation's) needs
    // none.
    if (!(await isInternalTenant(event.tenantId))) assertHostNamePresentAfterEdit(event.hostName, data.hostName);
    // Compatibility (day-capacity.util.ts): this route has no days, so an
    // event-level capacity from an older frontend goes to every live venue
    // day whose number it changes. The event column is still written, never read.
    const legacyDayIds =
      data.capacity !== undefined
        ? event.eventDays.filter((d) => d.locationType !== 'ONLINE' && d.capacity !== (data.capacity ?? null)).map((d) => d.id)
        : [];
    if (data.capacity !== undefined) logLegacyCapacity('PUT /api/events/:id', id);

    // The save, the new cover attached and the replaced one requested for
    // deletion, together.
    await prisma.$transaction(async (tx) => {
      await eventRepository.update(id, userId, data, tx);
      if (legacyDayIds.length > 0) await eventDayRepository.setCapacity(legacyDayIds, data.capacity ?? null, userId, tx);
      if (coverChange) await applyCoverChange(tx, id, coverChange);
      await syncEventActivity(tx, id, userId);
    });
    // A day the save took below the number already attending: saved, and
    // warned about.
    const capacityWarnings = legacyDayIds.length > 0 ? await capacityWarningsFor(legacyDayIds) : [];

    // Re-fetched through getById (not the bare update() result) so this
    // response goes through the same withEffectiveStatus presenter as
    // every other read — PUT's response must agree with a subsequent
    // GET, not show raw status while GET shows derived.
    return { ...(await eventService.getById(id, requestingRole, tenantId)), capacityWarnings };
  },

  // Deleting an event archives it, and its files go (STEERING "Storage"):
  //  - every upload signed for it and never saved is requested for
  //    deletion, in the same transaction;
  //  - everything saved stays for 30 days: its cover, its uploaded
  //    invitation design, its Memory Hub photos and videos and its guests'
  //    documents, then goes with the archived-media purge
  //    (media-retention.service.ts), after its reminder. Restoring before
  //    then brings the event back with all of them. (Until 2026-11 the
  //    cover, design and documents were deleted at once.)
  // A feedback logo is the company's (kept in the tenant's folder, and
  // shown with any permission it gave), so it stays.
  archive: async (id: string, userId: string, requestingRole: PlatformRole, tenantId: string | null) => {
    await eventService.getById(id, requestingRole, tenantId);
    const archived = await prisma.$transaction(async (tx) => {
      const row = await eventRepository.archive(id, userId, tx);
      await storedFileService.requestDeletion(tx, {
        eventId: id,
        kind: { in: ['COVER', 'INVITATION_DESIGN', 'DESIGN_ASSET', 'DESIGN_RENDER', 'MEMORY_ITEM', 'FEEDBACK_LOGO'] },
        status: { in: ['SIGNED', 'UPLOADED'] },
      });
      await syncEventActivity(tx, id, userId);
      return row;
    });
    return archived;
  },

  // ─────────────────────────────────────────
  //  REACTIVATE — SUPER_ADMIN support action only (event.router.ts gates
  //  this route with requireSuperAdmin). Restores an archived event with
  //  no cascade to its EventDays/Guests/Invites — see the batch report
  //  for why archiving an event doesn't cascade to them in the first
  //  place, which is what makes "just flip isArchived back" sufficient
  //  here.
  //
  //  Restoring a published, unfinished event makes it active again, so it
  //  is held to the plan's event limit (403 EVENT_LIMIT_REACHED), counted
  //  under the tenant's event-limit lock in the same transaction as the
  //  restore; a draft, cancelled or finished one restores freely (Ticket 14,
  //  Round 3). Restoring before its Memory Hub media
  //  is purged cancels the purge (archivedAt cleared); after, the event
  //  comes back without its media (media-retention.service.ts).
  // ─────────────────────────────────────────
  reactivate: async (id: string, userId: string, requestingRole: PlatformRole, tenantId: string | null) => {
    // Must look up including archived — the whole point of reactivate is
    // to find an event that is currently archived and un-archive it.
    const event = await eventService.getById(id, requestingRole, tenantId, true);
    if (!event.isArchived) return event;
    await prisma.$transaction(async (tx) => {
      await eventRepository.lockEventCreation(tx, event.tenantId);
      await assertEventRestorable(event, tx);
      await eventRepository.reactivate(id, userId, tx);
      await syncEventActivity(tx, id, userId);
    });
    // A super admin action (the route is requireSuperAdmin): audit-logged.
    if (requestingRole === 'SUPER_ADMIN') {
      await adminAuditService.record({
        actorUserId: userId,
        tenantId: event.tenantId,
        action: ADMIN_AUDIT_ACTIONS.EVENT_RESTORED,
        details: { eventId: id, eventName: event.name, archivedAt: event.archivedAt },
      });
    }
    return eventService.getById(id, requestingRole, tenantId, true);
  },

  // PUBLIC-only: the organiser copies this link and distributes it
  // (WhatsApp group, etc) — a guest opening it lands on the public
  // registration page (event-public.service.ts / G2), which creates a
  // Guest+Invite for them and hands them into the same RSVP flow every
  // other guest uses. The link itself carries Event.shareToken, never
  // the raw Event.id: a cuid in a public URL would let anyone enumerate
  // events by guessing, and could never be revoked once shared
  // somewhere it shouldn't be — same reasoning as MemoryHub.shareToken.
  // Generated lazily on first request rather than at creation/publish
  // time — most events never get a share link requested at all (private
  // by default), so there's no reason to mint one nobody asked for.
  getShareLink: async (id: string, userId: string, requestingRole: PlatformRole, tenantId: string | null): Promise<{ url: string }> => {
    const event = await eventService.getById(id, requestingRole, tenantId);
    assertEventIsPublished(event.status);
    if (event.visibility !== 'PUBLIC') {
      throw new HttpError(400, 'Share links are only for public events. Private events use individual invitations.');
    }

    const shareToken = event.shareToken ?? (await eventRepository.generateShareToken(id, userId)).shareToken;
    return { url: publicEventLinkFor(shareToken!) };
  },

  // Explicit regenerate (Task-parallel to Memory Hub's regenerateShareLink)
  // — overwrites the token, so the previous link stops resolving to
  // anything. An organiser reaches for this after a link leaked
  // somewhere it shouldn't have (posted publicly, shared with the wrong
  // group) and needs the old one dead without waiting for anything else
  // to change.
  regenerateShareLink: async (id: string, userId: string, requestingRole: PlatformRole, tenantId: string | null): Promise<{ url: string }> => {
    const event = await eventService.getById(id, requestingRole, tenantId);
    assertEventIsPublished(event.status);
    if (event.visibility !== 'PUBLIC') {
      throw new HttpError(400, 'Share links are only for public events. Private events use individual invitations.');
    }

    const updated = await eventRepository.generateShareToken(id, userId);
    return { url: publicEventLinkFor(updated.shareToken!) };
  },

  // ─────────────────────────────────────────
  //  PUBLISH — DRAFT → PUBLISHED
  //
  //  The one and only way an event goes live. There is deliberately no
  //  UNPUBLISH: once invites may have gone out, every already-sent
  //  link (SMS especially) points at an event that must stay real.
  //  Even gating an unpublish on "no invite delivered yet" leaves a
  //  race — dispatch is sequential, so a batch could be mid-flight
  //  when the check runs — for a reversal nothing in the product
  //  actually asks for (an organiser who published too early can
  //  simply fix details in place, or use cancel() below if the event
  //  itself needs to stop). Cancel is the one-way-door escape hatch;
  //  publish has none, by design.
  // ─────────────────────────────────────────
  publish: async (id: string, userId: string, requestingRole: PlatformRole, tenantId: string | null) => {
    const event = await eventService.getById(id, requestingRole, tenantId); // effective status

    if (event.status !== 'DRAFT') {
      const messages: Partial<Record<EventStatus, string>> = {
        PUBLISHED: 'This event has already been published.',
        COMPLETED: 'This event has already taken place and can no longer be published.',
        CANCELLED: 'This event has been cancelled and can no longer be published.',
      };
      throw new HttpError(409, messages[event.status] ?? `Only a draft event can be published (current status: ${event.status}).`);
    }

    const missing: string[] = [];
    if (!event.name?.trim()) missing.push('a name');
    if (!event.eventDays.length) missing.push('at least one event day');
    // The venue belongs to each day. A day can only be SAVED with one now,
    // but a day that came through the venue migration from an event that
    // had none still exists without one — and guests must not be invited
    // to a day with nowhere to go.
    // An online day needs no venue (dayHasVenue).
    const daysWithoutVenue = event.eventDays.filter((d) => !dayHasVenue(d));
    if (daysWithoutVenue.length) {
      missing.push(`a venue for ${daysWithoutVenue.map((d) => `'${d.label}'`).join(', ')}`);
    }
    if (missing.length) {
      throw new HttpError(422, `This event isn't ready to publish yet. It's missing: ${missing.join(', ')}.`);
    }

    // Re-checked here, not just at create/update: the tenant's
    // subaccount can regress from ACTIVE to FAILED between when a PAID
    // event was created and when it's published (a rejected bank-detail
    // update attempt) — see payment-account-readiness.util.ts.
    assertPaidTicketingAvailable(event.ticketing);
    assertPublicEventsAvailable(event.visibility);
    // A paid private event (possible before 2026-11) isn't published.
    assertPaidEventIsPublic(event);
    // No plan or payout check for a paid event here: those are the ticket
    // sales switch's, when sales are switched on (STEERING "Ticket sales").

    // The plan's active-event limit (Ticket 14, Round 3, decision 3): a
    // published event becomes active, so it is counted here, not at create.
    // Under the tenant's event-limit lock, in the same transaction as the
    // status change, so two publishes at once can't both pass a limit only
    // one fits. 403 EVENT_LIMIT_REACHED. An Event Pass or granted event, or
    // one whose days have all passed, doesn't count and is never refused.
    await prisma.$transaction(async (tx) => {
      await eventRepository.lockEventCreation(tx, event.tenantId);
      await assertEventPublishable(event, tx);
      await eventRepository.updateStatus(id, userId, 'PUBLISHED', undefined, tx);
      await syncEventActivity(tx, id, userId);
    });
    return eventService.getById(id, requestingRole, tenantId);
  },

  // ─────────────────────────────────────────
  //  CANCEL — DRAFT/PUBLISHED → CANCELLED (never a COMPLETED one)
  //
  //  Not reversible — there is no un-cancel. Guests may already have
  //  been told, so recovering from a mistaken cancel is a support
  //  matter, not a self-service one. Cancelling does not archive the
  //  event or its guests and does not delete anything; it only blocks
  //  outbound actions (Task 3) and marks the event. Guests are emailed
  //  by the caller, announcement.service.ts's cancelEvent (the cancel
  //  route goes through it), once this has succeeded. Ticketed events
  //  don't trigger a refund here — that needs the (unbuilt) payment
  //  integration.
  // ─────────────────────────────────────────
  cancel: async (id: string, userId: string, requestingRole: PlatformRole, tenantId: string | null) => {
    const event = await eventService.getById(id, requestingRole, tenantId); // effective status

    if (event.status === 'CANCELLED') {
      throw new HttpError(409, 'This event has already been cancelled.');
    }
    // Its last day has passed (the derived COMPLETED): there is nothing left
    // to call off, and guests must not be told an event they attended was
    // cancelled.
    if (event.status === 'COMPLETED') {
      throw new HttpError(409, 'This event has already taken place, so it can no longer be cancelled.', EVENT_ALREADY_HAPPENED);
    }

    // Conditional: a second cancel racing this one past the check above is
    // refused here, so the guests' cancellation email
    // (announcement.service.ts's cancelEvent) goes out once.
    try {
      await prisma.$transaction(async (tx) => {
        await eventRepository.updateStatus(id, userId, 'CANCELLED', 'CANCELLED', tx);
        await syncEventActivity(tx, id, userId);
      });
    } catch (err) {
      if (isRecordNotFound(err)) throw new HttpError(409, 'This event has already been cancelled.');
      throw err;
    }
    return eventService.getById(id, requestingRole, tenantId);
  },
};
