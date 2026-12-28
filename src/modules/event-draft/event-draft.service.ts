import { syncEventActivity } from '../activity/event-activity.sync.js';
import prisma from '../../shared/prisma/prisma.client.js';
import { eventDraftRepository } from './event-draft.repository.js';
import { eventRepository } from '../event/event.repository.js';
import { isCreatorLocked } from '../event/event.service.js';
import { withMediaRetention } from '../event/event-media-retention.util.js';
import { eventAssignmentRepository } from '../event-assignment/event-assignment.repository.js';
import { HttpError } from '../../shared/errors/http-error.js';
import { type UpsertEventDraftDto } from './event-draft.types.js';
import { type EventVisibility, type EventTicketing, type RsvpFieldType } from '@prisma/client';
import { assertEventCreatable } from '../subscription-tier-config/event-tier-enforcement.util.js';
import { resolveNewDay, findDuplicateDayLabel } from '../event-day/event-day-validation.util.js';
import { resolveTicketType } from '../ticket/ticket-validation.util.js';
import { assertTicketQuantityWithinCeiling } from '../guest/guest-ceiling.util.js';
import { ticketRepository } from '../ticket/ticket.repository.js';
import { assertNotCreatedPaid } from '../ticket-sales/ticket-sales-rules.util.js';
import { isFeatureEnabled } from '../../shared/features/feature-flags.js';
import { requireFieldLabel, requireFieldType, resolveDraftFieldOptions, resolveFieldDescription, assertChoiceOptions } from '../rsvp-field/rsvp-field-validation.util.js';
import {
  requireItemTitle,
  requireItemStartTime,
  optionalItemDuration,
  assertItemHasDay,
  resolveItemDayIndex,
  assertItemStartsOnItsDay,
  assertProgramVisibilityFlag,
} from '../program-item/program-item-validation.util.js';
import { assertValidHostName, assertHostNamePresent } from '../event/event-host-name.util.js';
import { assertValidRsvpDeadline, parseDeadline } from '../event/event-rsvp-deadline.util.js';
import { assertValidCapacity } from '../event/event-capacity.util.js';
import { usesLegacyCapacity, applyLegacyCapacity, logLegacyCapacity } from '../event-day/day-capacity.util.js';
import { acceptCover } from '../event/event-cover-image.util.js';
import { storedFileService } from '../storage/stored-file.service.js';
import { storedFileRepository } from '../storage/stored-file.repository.js';
import { parseClientDateTime } from '../../shared/utils/date-input.util.js';
import { assertPaidTicketingAvailable } from '../ticket/ticketing-availability.util.js';
import { assertPublicEventsAvailable } from '../event/public-events-availability.util.js';
import { assertValidOpensAt } from '../memory-hub/memory-hub-validation.util.js';

// ─────────────────────────────────────────
//  DRAFT EXPIRY — a draft untouched for DRAFT_EXPIRY_DAYS is deleted, and
//  the cover it holds is requested for deletion with it (the storage sweep,
//  storage-deletion.worker.ts). Touched means saved: every autosave moves
//  updatedAt. Each draft read or saved carries its expiresAt, so the wizard
//  can say when; it keeps no copy of the 30 days.
// ─────────────────────────────────────────
export const DRAFT_EXPIRY_DAYS = 30;
const DRAFT_EXPIRY_MS = DRAFT_EXPIRY_DAYS * 24 * 60 * 60 * 1000;
const EXPIRE_BATCH = 100;

const withExpiry = <T extends { updatedAt: Date }>(draft: T): T & { expiresAt: Date } => ({
  ...draft,
  expiresAt: new Date(draft.updatedAt.getTime() + DRAFT_EXPIRY_MS),
});

export const eventDraftService = {

  getCurrentDraft: async (tenantId: string, userId: string) => {
    const draft = await eventDraftRepository.findByTenantAndUser(tenantId, userId);
    return draft ? withExpiry(draft) : null;
  },

  // One pass of draft expiry: every draft untouched for 30 days, deleted
  // with its cover requested for deletion, one transaction each. Returns
  // how many were deleted.
  expireStale: async (now: Date = new Date()): Promise<number> => {
    const cutoff = new Date(now.getTime() - DRAFT_EXPIRY_MS);
    let expired = 0;
    for (const { id } of await eventDraftRepository.findStale(cutoff, EXPIRE_BATCH)) {
      const deleted = await prisma.$transaction(async (tx) => {
        if (!(await eventDraftRepository.deleteIfStale(id, cutoff, tx))) return false;
        await storedFileService.requestDeletion(tx, { draftId: id }, now);
        return true;
      });
      if (deleted) expired++;
    }
    return expired;
  },

  // Autosave. The payload stays the frontend's own JSON, but the cover it
  // names is HELD by the draft (its StoredFile ATTACHED, draftId set), so
  // the unsaved-uploads sweep never takes a cover the wizard still shows.
  // A cover the draft no longer names (replaced, or removed) is requested
  // for deletion with the save: only the current one is kept. A cover id
  // that isn't this user's own unsaved cover upload (an older draft's
  // legacy id, say) is left as it is; materialising checks it properly.
  saveDraft: (tenantId: string, userId: string, data: UpsertEventDraftDto) =>
    prisma.$transaction(async (tx) => {
      const draft = await eventDraftRepository.upsert(tenantId, userId, data, tx);
      const payload = (data.payload ?? {}) as Record<string, unknown>;
      const coverPublicId = typeof payload.coverImagePublicId === 'string' ? payload.coverImagePublicId : null;

      let heldFileId: string | null = null;
      if (coverPublicId) {
        const file = await storedFileRepository.findByPublicId(coverPublicId, tx);
        const holdable = !!file && file.kind === 'COVER' && file.tenantId === tenantId && file.eventId === null;
        if (holdable && file.status === 'ATTACHED' && file.draftId === draft.id) {
          heldFileId = file.id;
        } else if (holdable && (file.status === 'SIGNED' || file.status === 'UPLOADED') && file.uploadedByUserId === userId) {
          await storedFileService.attach(tx, file.id, { eventId: null, draftId: draft.id });
          heldFileId = file.id;
        }
      }
      await storedFileService.requestDeletion(tx, { draftId: draft.id, ...(heldFileId ? { id: { not: heldFileId } } : {}) });
      return withExpiry(draft);
    }),

  // Discarding releases the draft's cover with it.
  discardDraft: async (tenantId: string, userId: string) => {
    const draft = await eventDraftRepository.findByTenantAndUser(tenantId, userId);
    if (!draft) throw new HttpError(404, 'No draft found to discard');
    return prisma.$transaction(async (tx) => {
      await storedFileService.requestDeletion(tx, { draftId: draft.id });
      return eventDraftRepository.delete(draft.id, tx);
    });
  },

  materialize: async (tenantId: string, userId: string) => {
    const draft = await eventDraftRepository.findByTenantAndUser(tenantId, userId);
    if (!draft) throw new HttpError(404, 'No draft found to create event from');

    // Payload shape is owned by the frontend wizard and stored opaquely —
    // only the fields actually needed here are validated/read.
    const p = draft.payload as Record<string, unknown>;

    // 422, the same status and words the direct endpoints use — each
    // required field is checked by the SAME helper the matching endpoint
    // calls (event name here; days, tickets, custom fields and program
    // items below), so the wizard can't save what an edit would refuse.
    // No event-level venue any more: it belongs to each day.
    if (typeof p.name !== 'string' || !p.name.trim()) {
      throw new HttpError(422, 'Your event needs a name.');
    }
    const eventName = p.name.trim();
    assertValidHostName(p.hostName);
    if (!Array.isArray(p.days) || p.days.length === 0) {
      throw new HttpError(422, 'Your event needs at least one day.');
    }

    // The same rules as POST .../days (resolveNewDay), the past-date rule
    // included: every day here is new.
    // Each day's capacity is its own (day-capacity.util.ts).
    const resolvedDays = (p.days as Array<Record<string, unknown>>).map((day) => resolveNewDay(day));

    // Duplicate day labels within this draft would make the import
    // engine's Day-column matching ambiguous later — checked purely
    // in-memory, before the transaction starts, since the event doesn't
    // exist yet and there's nothing external to race against. Matches
    // event-day-validation.util.ts's case-insensitive rule.
    const duplicateLabel = findDuplicateDayLabel(resolvedDays.map((d) => d.label));
    if (duplicateLabel !== null) {
      throw new HttpError(409, `Duplicate day label '${duplicateLabel}'. Day labels must be unique.`);
    }

    // Same both-or-neither/plausibility treatment extended to the two
    // Batch A fields — the wizard is the primary event-creation path, so
    // leaving these validated only on the direct POST would make the
    // deadline/capacity feature unreachable from real event creation.
    const capacity = p.capacity !== undefined && p.capacity !== null ? Number(p.capacity) : undefined;
    assertValidCapacity(capacity);
    // Compatibility (day-capacity.util.ts): a draft from the older wizard
    // has one event-level capacity and none on its days; every venue day
    // takes it. The event column is still written below, never read.
    const legacy = capacity !== undefined && usesLegacyCapacity(capacity, p.days as Array<Record<string, unknown>>);
    if (legacy) logLegacyCapacity('POST /api/event-drafts/current/materialize');
    const days = legacy
      ? resolvedDays.map((day) => ({ ...day, venue: applyLegacyCapacity(day.venue, capacity ?? null) }))
      : resolvedDays;

    const rsvpDeadline = p.rsvpDeadline !== undefined && p.rsvpDeadline !== null ? parseDeadline(p.rsvpDeadline as string) : undefined;
    assertValidRsvpDeadline(rsvpDeadline ?? null, days, { rejectPast: true });

    // The cover, as the direct POST path (event.service.ts): accepted
    // through its StoredFile (this tenant's, signed for no event, unsaved
    // or held by this draft) and measured by Cloudinary; too large, refused
    // and requested for deletion. coverImageBytes in the payload is ignored.
    const coverImagePublicId = typeof p.coverImagePublicId === 'string' ? p.coverImagePublicId : undefined;
    const coverFileId = coverImagePublicId ? await acceptCover(tenantId, null, coverImagePublicId, p.coverImageUrl, draft.id) : null;

    // Ticket types (ticket sales Round A): only for a public event, through
    // the ticket endpoints' own rules (resolveTicketType), in cents. The
    // event is created FREE; ticket sales are switched on afterwards. A type
    // names the days it admits by their positions in the draft's `days`
    // (`admittedDayIndexes`, null or left out for every day), since the
    // days have no ids yet. A private event's tickets are ignored, as they
    // always were for a free event.
    // Stand-in ids for the draft's days (positions), swapped for the real
    // ids once the days are created below.
    const dayRef = (index: number): string => `draft-day-${index}`;
    const draftDays = days.map((d, i) => ({ id: dayRef(i), date: d.date, endTime: d.endTime }));
    const sellsTickets = p.visibility === 'PUBLIC' && isFeatureEnabled('ticketing');
    const tickets = (sellsTickets && Array.isArray(p.tickets) ? (p.tickets as Array<Record<string, unknown>>) : []).map((ticket, index) => {
      const { admittedDayIndexes, ...fields } = ticket;
      if (admittedDayIndexes !== undefined && admittedDayIndexes !== null &&
        (!Array.isArray(admittedDayIndexes) || !admittedDayIndexes.every((i) => Number.isInteger(i)))) {
        throw new HttpError(400, 'admittedDayIndexes must be a list of day positions, or null for every day.');
      }
      const admittedDayIds = Array.isArray(admittedDayIndexes)
        ? (admittedDayIndexes as number[]).map((i) => (i >= 0 && i < days.length ? dayRef(i) : `draft-day-unknown-${i}`))
        : null;
      return resolveTicketType({ ...fields, admittedDayIds }, null, { eventDays: draftDays, sold: 0, nextSortOrder: index }).write;
    });
    // The safety cap at setup (decision D1, guest-ceiling.util.ts): the
    // event is new, so it has no guests yet; its types alone must fit.
    assertTicketQuantityWithinCeiling(0, 0, tickets.reduce((sum, t) => sum + (t.totalQuantity ?? 0), 0));
    const customFields = (Array.isArray(p.customFields) ? (p.customFields as Array<Record<string, unknown>>) : []).map((field) => {
      const label = requireFieldLabel(field.label);
      const fieldType = requireFieldType(field.fieldType, label);
      // The same rule and code as the other paths (RSVP_FIELD_OPTIONS_INVALID),
      // instead of storing whatever the draft holds.
      const options = resolveDraftFieldOptions(field.options, label);
      // A new question: a choice one's options held to the same rules.
      assertChoiceOptions(fieldType, options, label);
      const description = resolveFieldDescription(field.description, label) ?? null;
      return { ...field, label, fieldType, options, description } as Record<string, unknown> & {
        label: string;
        fieldType: RsvpFieldType;
        options: string | null;
        description: string | null;
      };
    });
    const program = p.program as Record<string, unknown> | undefined;
    // Each item names its day by `dayIndex`, its position in the draft's
    // `days` list (the days have no ids until the transaction below creates
    // them). Required on a multi-day draft, the same rule the program-item
    // endpoints apply; optional on a single-day one, where an item without
    // it is left NULL and placed by date. An index that isn't a whole
    // number naming one of the draft's days is 422.
    const programItems = (Array.isArray(program?.items) ? (program.items as Array<Record<string, unknown>>) : []).map((item) => {
      const title = requireItemTitle(item.title);
      const startTime = requireItemStartTime(item.startTime, title);
      const durationMins = optionalItemDuration(item.durationMins, title);
      const dayIndex = resolveItemDayIndex(item.dayIndex, days.length, title);
      assertItemHasDay(dayIndex !== null, days.length, title);
      assertItemStartsOnItsDay(startTime, dayIndex === null ? null : days[dayIndex]!, title);
      return { ...item, title, startTime, durationMins, dayIndex } as Record<string, unknown> & {
        title: string;
        startTime: Date;
        durationMins: number | null;
        dayIndex: number | null;
      };
    });
    // Visible to guests by default (STEERING "Event program"); the wizard's
    // "hide from guests" sends false.
    assertProgramVisibilityFlag(program?.isPublished);
    const programPublished = program?.isPublished !== false;
    const memoryHub = p.memoryHub as Record<string, unknown> | undefined;
    assertValidOpensAt(memoryHub?.opensAt);

    assertPaidTicketingAvailable(p.ticketing as EventTicketing | undefined);
    assertPublicEventsAvailable(p.visibility as EventVisibility | undefined);
    // Created FREE: ticket sales are switched on afterwards.
    assertNotCreatedPaid(p.ticketing as EventTicketing | undefined);
    await assertEventCreatable(tenantId, {
      ...(p.visibility !== undefined && { visibility: p.visibility as EventVisibility }),
      ...(p.ticketing !== undefined && { ticketing: p.ticketing as EventTicketing }),
      hasCustomRsvpFields: customFields.length > 0,
    });
    // Last, so every other refusal (and its code) comes first, as on the
    // direct create.
    assertHostNamePresent(p.hostName);

    // A locked member is assigned to the event they create, in the same
    // transaction (eventService.create does the same; see isCreatorLocked).
    const assignCreator = await isCreatorLocked(userId);

    // No event limit: the event is created as a draft, and drafts never
    // count (Ticket 14, Round 3). The limit is checked when it's published.
    const result = await prisma.$transaction(async (tx) => {
      const event = await tx.event.create({
        data: {
          tenantId,
          createdByUserId: userId,
          name: eventName,
          description: (p.description as string) ?? null,
          coverImageUrl: (p.coverImageUrl as string) ?? null,
          coverImagePublicId: coverImagePublicId ?? null,
          coverFileId,
          status: 'DRAFT',
          visibility: (p.visibility as EventVisibility) ?? 'PRIVATE',
          ticketing: 'FREE',
          // Shown to guests as the host line; an empty one means no host line.
          hostName: typeof p.hostName === 'string' && p.hostName.trim() ? p.hostName.trim() : null,
          rsvpDeadline: rsvpDeadline ?? null,
          capacity: capacity ?? null,
          isArchived: false,
          createdBy: userId,
          updatedBy: userId,
        },
      });

      // Created in the draft's order, so createdDayIds[i] is days[i]'s id —
      // what a program item's dayIndex resolves to.
      const createdDayIds: string[] = [];
      for (const day of days) {
        const createdDay = await tx.eventDay.create({
          data: {
            eventId: event.id,
            label: day.label,
            date: day.date,
            startTime: day.startTime,
            endTime: day.endTime,
            location: day.venue.location,
            address: day.venue.address,
            latitude: day.venue.latitude,
            longitude: day.venue.longitude,
            locationType: day.venue.locationType,
            onlineUrl: day.venue.onlineUrl,
            capacity: day.venue.capacity,
            isArchived: false,
            createdBy: userId,
            updatedBy: userId,
          },
        });
        createdDayIds.push(createdDay.id);
      }

      for (const ticket of tickets) {
        await ticketRepository.create(
          event.id,
          userId,
          // The draft's day positions become the days just created.
          { ...ticket, admittedDayIds: ticket.admittedDayIds.map((ref) => createdDayIds[Number(ref.slice('draft-day-'.length))]!) },
          tx
        );
      }

      for (const [index, field] of customFields.entries()) {
        await tx.rsvpField.create({
          data: {
            eventId: event.id,
            label: field.label,
            fieldType: field.fieldType,
            isRequired: (field.isRequired as boolean) ?? false,
            options: field.options,
            description: field.description,
            order: index,
            isArchived: false,
            createdBy: userId,
            updatedBy: userId,
          },
        });
      }

      if (programItems.length > 0) {
        const eventProgram = await tx.eventProgram.create({
          data: {
            eventId: event.id,
            title: (program?.title as string) ?? null,
            isPublished: programPublished,
            isArchived: false,
            createdBy: userId,
            updatedBy: userId,
          },
        });

        for (const [index, item] of programItems.entries()) {
          await tx.programItem.create({
            data: {
              programId: eventProgram.id,
              title: item.title,
              description: (item.description as string) ?? null,
              startTime: item.startTime,
              durationMins: item.durationMins,
              order: index,
              eventDayId: item.dayIndex === null ? null : createdDayIds[item.dayIndex]!,
              isArchived: false,
              createdBy: userId,
              updatedBy: userId,
            },
          });
        }
      }

      // Every event gets a MemoryHub record on creation; tier-gating on
      // whether it's actually usable happens elsewhere, not at creation time.
      await tx.memoryHub.create({
        data: {
          eventId: event.id,
          title: null,
          description: null,
          isPublic: false,
          opensAt: memoryHub?.opensAt ? parseClientDateTime(memoryHub.opensAt as string) : null,
          isArchived: false,
          createdBy: userId,
          updatedBy: userId,
        },
      });

      if (assignCreator) {
        await eventAssignmentRepository.create(tx, tenantId, userId, event.id, userId);
      }

      // The cover passes from the draft to the event; anything else the
      // draft still held is requested for deletion with it.
      if (coverFileId) await storedFileService.attach(tx, coverFileId, { eventId: event.id, draftId: null, fromDraftId: draft.id });
      await storedFileService.requestDeletion(tx, { draftId: draft.id });

      // Its activity on the calendar (EG-84).
      await syncEventActivity(tx, event.id, userId);

      return event;
    }, {
      // Task 0 (Subscription Billing batch) audit: found with neither
      // timeout nor maxWait set. This materializes a whole wizard draft
      // in sequential per-row loops (days, tickets, custom RSVP fields,
      // program items) — unbounded by any of those counts, the same
      // shape of bug bulkCreateWithInvites and rsvp.service.ts's
      // transaction already hit at real row counts. A draft with a
      // multi-day program and a long custom-field list is a realistic
      // way to exceed Prisma's defaults (~2s connection acquisition,
      // ~5s execution) well before touching Neon's own cold-start cost.
      maxWait: 10000,
      timeout: 15000,
    });

    // Only delete the draft after the transaction fully succeeds.
    await eventDraftRepository.delete(draft.id);

    const event = await eventRepository.findById(result.id);
    return event ? withMediaRetention(event) : null;
  },
};
