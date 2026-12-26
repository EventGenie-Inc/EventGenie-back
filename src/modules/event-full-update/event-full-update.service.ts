import { PlatformRole } from '@prisma/client';
import { HttpError } from '../../shared/errors/http-error.js';
import { isFeatureEnabled } from '../../shared/features/feature-flags.js';
import { parseClientDateTime, isSameUtcDate } from '../../shared/utils/date-input.util.js';
import {
  eventService,
  assertEventFieldsValid,
  assertEventUpdateAllowed,
} from '../event/event.service.js';
import { parseShowOnWebsite, planWebsiteSwitch, applyWebsiteSwitch, type WebsiteSwitchChange } from '../event/event-switches.service.js';
import { applyCoverChange, type CoverChange } from '../event/event-cover-image.util.js';
import { normalizeHostName } from '../event/event.repository.js';
import { assertHostNamePresentAfterEdit } from '../event/event-host-name.util.js';
import { isInternalTenant } from '../tenant/internal-tenant.util.js';
import { parseDeadline } from '../event/event-rsvp-deadline.util.js';
import { type UpdateEventDto } from '../event/event.types.js';
import { type EventDayWrite, type EventDayPatch } from '../event-day/event-day.repository.js';
import { type DayVenue } from '../event-day/event-day-venue.util.js';
import {
  usesLegacyCapacity,
  applyLegacyCapacity,
  logLegacyCapacity,
} from '../event-day/day-capacity.util.js';
import {
  resolveNewDay,
  resolveDayChanges,
  findDuplicateDayLabel,
  duplicateDayLabelMessage,
} from '../event-day/event-day-validation.util.js';
import { resolveTicketType, toStoredTicketType } from '../ticket/ticket-validation.util.js';
import { ticketRepository } from '../ticket/ticket.repository.js';
import { guestRepository } from '../guest/guest.repository.js';
import { assertTicketQuantityWithinCeiling } from '../guest/guest-ceiling.util.js';
import { ticketSalesCounts } from '../ticket/ticket-sales-count.util.js';
import { ticketHasSalesError } from '../ticket/ticket.service.js';
import { assertDaysRemovable } from '../ticket/ticket-day-guard.util.js';
import { TICKETING_UNAVAILABLE_MESSAGE } from '../ticket/ticketing-availability.util.js';
import { assertFieldTypeChangeAllowed, resolveNewField, resolveFieldChanges } from '../rsvp-field/rsvp-field-validation.util.js';
import {
  requireItemTitle,
  requireItemStartTime,
  optionalItemDuration,
  assertItemHasDay,
  resolveItemDayIndex,
  assertItemStartsOnItsDay,
  assertProgramVisibilityFlag,
} from '../program-item/program-item-validation.util.js';
import { assertEventUpdatable } from '../subscription-tier-config/event-tier-enforcement.util.js';
import { assertValidOpensAt } from '../memory-hub/memory-hub-validation.util.js';
import { eventFullUpdateRepository, type FullUpdatePlan, type DayRef, type PlannedItem } from './event-full-update.repository.js';
import {
  type FullEventUpdateDto,
  type FullUpdateEventFields,
  type FullUpdateDay,
  type FullUpdateTicket,
  type FullUpdateRsvpField,
  type FullUpdateProgramItem,
} from './event-full-update.types.js';

// ─────────────────────────────────────────
//  THE FULL EVENT UPDATE — all or nothing
//
//  The wizard's edit mode used to save each step as the organiser tapped
//  Next, so guests saw a new date before "Save changes" and leaving midway
//  kept half the edit. This applies the whole edited event at once:
//
//  1. Scope: eventService.getById, so tenant scoping and the assignment
//     lock are exactly every other event lookup's (another tenant's or an
//     unassigned event is a 404).
//  2. Plan: every part is checked by the SAME helpers its own endpoint
//     calls (event-day-validation.util.ts, ticket-validation.util.ts,
//     rsvp-field-validation.util.ts, program-item-validation.util.ts, and
//     event.service.ts's assertEventFieldsValid/assertEventUpdateAllowed,
//     event-switches.service.ts's planWebsiteSwitch),
//     so every refusal is that endpoint's refusal, same status, words and
//     code. A child id that isn't this event's live child is that
//     endpoint's 404. Nothing has been written yet.
//  3. Write: only what changed, in one transaction under the event's row
//     lock (eventRepository.withEventWriteLock). Any failure there rolls
//     everything back.
//
//  Cancelled and completed events follow today's rules, which is to say
//  none: no per-part edit endpoint refuses them, so neither does this.
//  Removing a day archives it, as DELETE .../days/:id does, with the same
//  (lack of) refusals.
// ─────────────────────────────────────────

const WEBSITE_UNAVAILABLE_MESSAGE = "Showing events on e-velope's website isn't available yet.";

// ── Request shape (400 for a malformed body, as a wrong type is elsewhere) ──

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const optionalObject = (value: unknown, what: string): Record<string, unknown> | undefined => {
  if (value === undefined) return undefined;
  if (!isPlainObject(value)) throw new HttpError(400, `${what} must be an object.`);
  return value;
};

const optionalList = <T>(value: unknown, what: string): T[] | undefined => {
  if (value === undefined) return undefined;
  if (!Array.isArray(value) || !value.every(isPlainObject)) throw new HttpError(400, `${what} must be a list of objects.`);
  return value as T[];
};

// The saved row each `id` names, once each. An unknown id is the 404 the
// row's own endpoint gives for an id that isn't this event's.
const matchSavedRows = <Row extends { id?: string }, Saved extends { id: string }>(
  rows: Row[],
  saved: Saved[],
  what: string,
  notFound: string
): { row: Row; stored: Saved | null }[] => {
  const seen = new Set<string>();
  return rows.map((row) => {
    if (row.id === undefined || row.id === null) return { row, stored: null };
    if (typeof row.id !== 'string') throw new HttpError(400, `Each ${what}'s id must be a string.`);
    if (seen.has(row.id)) throw new HttpError(400, `The same ${what} appears twice in this request.`);
    seen.add(row.id);
    const stored = saved.find((s) => s.id === row.id);
    if (!stored) throw new HttpError(404, notFound);
    return { row, stored };
  });
};

const removedRows = <Saved extends { id: string }>(saved: Saved[], rows: { id?: string }[]): string[] => {
  const kept = new Set(rows.map((r) => r.id).filter((id): id is string => typeof id === 'string'));
  return saved.filter((s) => !kept.has(s.id)).map((s) => s.id);
};

const sameInstant = (a: Date | null, b: Date | null): boolean => (a?.getTime() ?? null) === (b?.getTime() ?? null);
const plainNumber = (value: unknown): number | null => (value === null || value === undefined ? null : Number(value));

type LoadedEvent = Awaited<ReturnType<typeof eventService.getById>>;

// ── The event row ──

const eventFieldsChanged = (event: LoadedEvent, d: UpdateEventDto): boolean =>
  (d.name !== undefined && d.name !== event.name) ||
  (d.description !== undefined && (d.description ?? null) !== event.description) ||
  (d.coverImageUrl !== undefined && (d.coverImageUrl ?? null) !== event.coverImageUrl) ||
  (d.coverImagePublicId !== undefined && (d.coverImagePublicId ?? null) !== event.coverImagePublicId) ||
  (d.visibility !== undefined && d.visibility !== event.visibility) ||
  (d.ticketing !== undefined && d.ticketing !== event.ticketing) ||
  (d.hostName !== undefined && normalizeHostName(d.hostName) !== event.hostName) ||
  (d.rsvpDeadline !== undefined && !sameInstant(d.rsvpDeadline ? parseDeadline(d.rsvpDeadline) : null, event.rsvpDeadline)) ||
  // Event.capacity is deprecated and never read (day-capacity.util.ts): a
  // capacity sent on the event goes to its venue days, so it alone is no
  // reason to write the event row.
  (d.ticketsRefundable !== undefined && d.ticketsRefundable !== event.ticketsRefundable);

// ── Days ──

// A day as it will be after this save, for the RSVP deadline, the item
// rules and the label check.
interface ResultingDay {
  ref: DayRef;
  id: string | null;
  label: string;
  date: Date;
  endTime: Date | null;
  dateChanged: boolean;
}

// `legacyCapacity`: an event-level capacity from an older frontend, applied
// to every venue day in the list (undefined: none sent).
const planDays = (event: LoadedEvent, input: FullUpdateDay[] | undefined, legacyCapacity?: number | null) => {
  const withLegacy = <T extends { venue: DayVenue }>(day: T): T =>
    legacyCapacity === undefined ? day : { ...day, venue: applyLegacyCapacity(day.venue, legacyCapacity) };
  if (input === undefined) {
    const resulting: ResultingDay[] = event.eventDays.map((d) => ({
      ref: { kind: 'saved', id: d.id },
      id: d.id,
      label: d.label,
      date: d.date,
      endTime: d.endTime,
      dateChanged: false,
    }));
    // No days in the request, but an event-level capacity: it goes to the
    // saved venue days whose number it changes, and only their capacity is
    // written (their other fields aren't re-judged).
    const capacityOnly: FullUpdatePlan['days']['capacityOnly'] =
      legacyCapacity === undefined
        ? null
        : {
            capacity: legacyCapacity,
            ids: event.eventDays.filter((d) => d.locationType !== 'ONLINE' && d.capacity !== legacyCapacity).map((d) => d.id),
          };
    return {
      resulting,
      creates: [] as EventDayWrite[],
      updates: [] as { id: string; patch: EventDayPatch; relabel: boolean }[],
      archives: [] as string[],
      capacityOnly,
    };
  }

  const creates: EventDayWrite[] = [];
  const updates: { id: string; patch: EventDayPatch; relabel: boolean }[] = [];
  const resulting: ResultingDay[] = [];

  for (const { row, stored } of matchSavedRows(input, event.eventDays, 'day', 'Event day not found')) {
    if (!stored) {
      const day = withLegacy(resolveNewDay(row));
      resulting.push({ ref: { kind: 'new', index: creates.length }, id: null, label: day.label, date: day.date, endTime: day.endTime, dateChanged: true });
      creates.push(day);
      continue;
    }
    const patch = withLegacy(resolveDayChanges(row, stored));
    const label = patch.label ?? stored.label;
    const date = patch.date ?? stored.date;
    const startTime = patch.startTime !== undefined ? patch.startTime : stored.startTime;
    const endTime = patch.endTime !== undefined ? patch.endTime : stored.endTime;
    const changed =
      label !== stored.label ||
      !isSameUtcDate(date, stored.date) ||
      !sameInstant(startTime, stored.startTime) ||
      !sameInstant(endTime, stored.endTime) ||
      patch.venue.location !== stored.location ||
      patch.venue.address !== stored.address ||
      patch.venue.latitude !== plainNumber(stored.latitude) ||
      patch.venue.longitude !== plainNumber(stored.longitude) ||
      patch.venue.locationType !== (stored.locationType ?? 'VENUE') ||
      patch.venue.onlineUrl !== stored.onlineUrl ||
      patch.venue.capacity !== stored.capacity;
    if (changed) updates.push({ id: stored.id, patch, relabel: label !== stored.label });
    resulting.push({ ref: { kind: 'saved', id: stored.id }, id: stored.id, label, date, endTime, dateChanged: !isSameUtcDate(date, stored.date) });
  }

  // Unique per event, ignoring case — the same rule (and words) as
  // POST/PUT .../days, judged on the days this save leaves.
  const duplicate = findDuplicateDayLabel(resulting.map((d) => d.label));
  if (duplicate !== null) throw new HttpError(409, duplicateDayLabelMessage(duplicate));

  return { resulting, creates, updates, archives: removedRows(event.eventDays, input), capacityOnly: null };
};

// ── Tickets ──

// Each row through the ticket endpoints' own rules (resolveTicketType),
// judged against the days this save leaves: a saved row re-sent unchanged
// is never re-checked. A row names its admitted days by the ids of saved
// days (a day this save creates has none yet: add it to a ticket type
// after saving). A removed row with sales is refused, as its DELETE is.
const planTickets = async (eventId: string, resultingDays: ResultingDay[], input: FullUpdateTicket[] | undefined) => {
  const plan = { creates: [] as FullUpdatePlan['tickets']['creates'], updates: [] as FullUpdatePlan['tickets']['updates'], archives: [] as string[] };
  if (input === undefined) return plan;

  const saved = await ticketRepository.findAll(eventId);
  const counts = await ticketSalesCounts(saved.map((t) => t.id));
  // A day this save creates has no id yet: it counts for when sales may
  // end, but no type can name it.
  const eventDays = resultingDays.map((d, i) => ({ id: d.id ?? `new-day-${i}`, date: d.date, endTime: d.endTime }));
  const admittableDayIds = resultingDays.flatMap((d) => (d.id ? [d.id] : []));
  let nextSortOrder = saved.reduce((max, t) => Math.max(max, t.sortOrder + 1), 0);

  for (const { row, stored } of matchSavedRows(input, saved, 'ticket type', 'Ticket not found')) {
    const { id: _id, ...fields } = row;
    if (!stored) {
      plan.creates.push(resolveTicketType(fields, null, { eventDays, admittableDayIds, sold: 0, nextSortOrder: nextSortOrder++ }).write);
      continue;
    }
    const sold = counts.get(stored.id)?.sold ?? 0;
    const { write, changed } = resolveTicketType(fields, toStoredTicketType(stored), { eventDays, admittableDayIds, sold, nextSortOrder: stored.sortOrder });
    if (changed) plan.updates.push({ id: stored.id, data: write });
  }
  plan.archives = removedRows(saved, input);
  const withSales = saved.find((t) => plan.archives.includes(t.id) && (counts.get(t.id)?.sold ?? 0) > 0);
  if (withSales) throw ticketHasSalesError(withSales.name);
  // The safety cap at setup (decision D1, guest-ceiling.util.ts): judged on
  // the types this save leaves, refused only if it raises the total. Here
  // for its place among the other refusals; judged again inside the write,
  // under the event's row lock (D8, event-full-update.repository.ts).
  const before = saved.reduce((sum, t) => sum + (t.totalQuantity ?? 0), 0);
  const after =
    saved
      .filter((t) => !plan.archives.includes(t.id))
      .reduce((sum, t) => sum + ((plan.updates.find((u) => u.id === t.id)?.data.totalQuantity ?? t.totalQuantity) ?? 0), 0) +
    plan.creates.reduce((sum, t) => sum + (t.totalQuantity ?? 0), 0);
  if (after > before) assertTicketQuantityWithinCeiling(await guestRepository.countAllForEvent(eventId), before, after);
  return plan;
};

// ── Custom RSVP questions ──

const planRsvpFields = (event: LoadedEvent, input: FullUpdateRsvpField[] | undefined) => {
  const plan = { creates: [] as FullUpdatePlan['rsvpFields']['creates'], updates: [] as FullUpdatePlan['rsvpFields']['updates'], archives: [] as string[] };
  if (input === undefined) return plan;

  matchSavedRows(input, event.rsvpFields, 'additional field', 'Additional field not found').forEach(({ row, stored }, order) => {
    if (!stored) {
      plan.creates.push({
        ...resolveNewField(row),
        isRequired: row.isRequired ?? false,
        ...(row.options !== undefined && row.options !== null && { options: row.options }),
        order,
      });
      return;
    }
    const { id: _id, ...fields } = row;
    const data = { ...fields, ...resolveFieldChanges(row, stored), order };
    const changed =
      (data.label !== undefined && data.label !== stored.label) ||
      (data.fieldType !== undefined && data.fieldType !== stored.fieldType) ||
      (data.isRequired !== undefined && data.isRequired !== stored.isRequired) ||
      (data.options !== undefined && (data.options ?? null) !== stored.options) ||
      (data.description !== undefined && (data.description ?? null) !== stored.description) ||
      order !== stored.order;
    if (changed) plan.updates.push({ id: stored.id, data });
  });
  plan.archives = removedRows(event.rsvpFields, input);
  return plan;
};

// ── Program and its items ──

const planProgram = (event: LoadedEvent, input: Record<string, unknown> | undefined, days: ResultingDay[]): FullUpdatePlan['program'] => {
  if (input === undefined) return null;
  assertProgramVisibilityFlag(input.isPublished);
  if (input.title !== undefined && input.title !== null && typeof input.title !== 'string') {
    throw new HttpError(400, "The program's title must be text.");
  }
  const programTitle = input.title as string | null | undefined;
  const isPublished = input.isPublished as boolean | undefined;
  const items = optionalList<FullUpdateProgramItem>(input.items, 'program.items');

  // An archived program still holds the event's one program row
  // (EventProgram.eventId is unique), and nothing restores one.
  const stored = event.program && !event.program.isArchived ? event.program : null;
  if (event.program?.isArchived && items?.length) {
    throw new HttpError(409, "This event's program was archived, so items can't be added to it.");
  }

  const savedItems = stored?.programItems ?? [];
  const planned = { creates: [] as PlannedItem[], updates: [] as (PlannedItem & { id: string })[], archives: [] as string[] };

  (items ? matchSavedRows(items, savedItems, 'program item', 'Program item not found') : []).forEach(({ row, stored: saved }, order) => {
    // The same helpers as POST/PUT .../items; on a saved item, a field left
    // out keeps its stored value, as PUT does.
    const title = saved && row.title === undefined ? saved.title : requireItemTitle(row.title);
    const startTime = saved && row.startTime === undefined ? saved.startTime : requireItemStartTime(row.startTime, title);
    const durationMins = saved && row.durationMins === undefined ? saved.durationMins : optionalItemDuration(row.durationMins, title);
    const description = saved && row.description === undefined ? saved.description : row.description ?? null;

    // Its day: by position in this save's days. Left out on a saved item,
    // its stored day is kept, as PUT .../items/:id keeps it (and, as there,
    // isn't then required on a multi-day event).
    let day: DayRef | null;
    let resultingDay: ResultingDay | null;
    if (row.dayIndex !== undefined || !saved) {
      const index = resolveItemDayIndex(row.dayIndex, days.length, title);
      assertItemHasDay(index !== null, days.length, title);
      resultingDay = index === null ? null : days[index]!;
      day = resultingDay ? resultingDay.ref : null;
    } else {
      // A stored day this save archives is no longer live, so there is
      // nothing left to match it against.
      resultingDay = saved.eventDayId ? days.find((d) => d.id === saved.eventDayId) ?? null : null;
      day = saved.eventDayId ? { kind: 'saved', id: saved.eventDayId } : null;
    }

    const dayChanged = !saved || day?.kind === 'new' || (day?.kind === 'saved' ? day.id : null) !== saved.eventDayId;
    const startChanged = !saved || startTime.getTime() !== saved.startTime.getTime();
    if (dayChanged || startChanged || resultingDay?.dateChanged) {
      assertItemStartsOnItsDay(startTime, resultingDay, title);
    }

    const values: PlannedItem = { title, description, startTime, durationMins, order, day };
    if (!saved) {
      planned.creates.push(values);
    } else if (
      dayChanged || startChanged ||
      title !== saved.title || description !== saved.description ||
      durationMins !== saved.durationMins || order !== saved.order
    ) {
      planned.updates.push({ id: saved.id, ...values });
    }
  });
  if (items) planned.archives = removedRows(savedItems, items);

  // A program is created once it has items, as the wizard always did.
  const needsProgram = !stored && planned.creates.length > 0;
  const programChanged =
    !!stored &&
    ((programTitle !== undefined && (programTitle ?? null) !== stored.title) ||
      (isPublished !== undefined && isPublished !== stored.isPublished));

  return {
    programId: stored?.id ?? null,
    create: needsProgram ? { title: programTitle ?? null, isPublished: isPublished !== false } : null,
    update: programChanged
      ? { ...(programTitle !== undefined && { title: programTitle }), ...(isPublished !== undefined && { isPublished }) }
      : null,
    items: planned,
  };
};

// ── Memory Hub opening time ──

const planMemoryHub = (event: LoadedEvent, input: Record<string, unknown> | undefined): FullUpdatePlan['memoryHub'] => {
  if (input === undefined || input.opensAt === undefined) return null;
  assertValidOpensAt(input.opensAt);
  const opensAt = input.opensAt as string | null;
  const hub = event.memoryHub;
  // PUT .../memory-hub/:id's own lookup refuses an archived hub.
  if (hub?.isArchived) throw new HttpError(404, 'Memory hub not found');
  if (hub && sameInstant(opensAt ? parseClientDateTime(opensAt) : null, hub.opensAt)) return null;
  return { hubId: hub?.id ?? null, opensAt };
};

// ── Show on e-velope's website (event.showOnWebsite) ──

// PUT /api/events/:id/website's rule, judged on the visibility this save
// leaves. Left out: unchanged (going private still clears it,
// eventRepository.update). That route is a 404 while `publicWebsite` is off,
// except for a super admin (requireFeature); here only switching it on is
// refused, so the rest of the form still saves with the stored value re-sent.
const planWebsite = async (event: LoadedEvent, input: FullUpdateEventFields | undefined, requestingRole: PlatformRole): Promise<WebsiteSwitchChange | null> => {
  if (input?.showOnWebsite === undefined) return null;
  const showOnWebsite = parseShowOnWebsite(input.showOnWebsite);
  if (showOnWebsite && !event.showOnWebsite && !isFeatureEnabled('publicWebsite') && requestingRole !== PlatformRole.SUPER_ADMIN) {
    throw new HttpError(422, WEBSITE_UNAVAILABLE_MESSAGE);
  }
  return planWebsiteSwitch(event, showOnWebsite, input.visibility ?? event.visibility);
};

const hasChanges = (plan: FullUpdatePlan): boolean =>
  plan.event !== null ||
  plan.days.creates.length + plan.days.updates.length + plan.days.archives.length + (plan.days.capacityOnly?.ids.length ?? 0) > 0 ||
  plan.tickets.creates.length + plan.tickets.updates.length + plan.tickets.archives.length > 0 ||
  plan.rsvpFields.creates.length + plan.rsvpFields.updates.length + plan.rsvpFields.archives.length > 0 ||
  (plan.program !== null &&
    (plan.program.create !== null ||
      plan.program.update !== null ||
      plan.program.items.creates.length + plan.program.items.updates.length + plan.program.items.archives.length > 0)) ||
  plan.memoryHub !== null;

export const eventFullUpdateService = {

  update: async (eventId: string, userId: string, requestingRole: PlatformRole, tenantId: string | null, body: unknown) => {
    if (!isPlainObject(body)) throw new HttpError(400, 'The request body must be an object.');
    const dto = body as FullEventUpdateDto;
    const eventFields = optionalObject(dto.event, 'event') as FullUpdateEventFields | undefined;
    const daysInput = optionalList<FullUpdateDay>(dto.days, 'days');
    const ticketsInput = optionalList<FullUpdateTicket>(dto.tickets, 'tickets');
    const fieldsInput = optionalList<FullUpdateRsvpField>(dto.rsvpFields, 'rsvpFields');
    const programInput = optionalObject(dto.program, 'program');
    const hubInput = optionalObject(dto.memoryHub, 'memoryHub');

    // Scope first: another tenant's event, or one a locked member isn't
    // assigned to, is a 404 before anything about the body is judged.
    const event = await eventService.getById(eventId, requestingRole, tenantId);

    // The event's own fields, then each part, in the wizard's order.
    if (eventFields) assertEventFieldsValid(eventFields);
    // Compatibility (day-capacity.util.ts): an event-level capacity and no
    // capacity on any day goes to every venue day.
    const legacy = usesLegacyCapacity(eventFields?.capacity, daysInput);
    if (legacy) logLegacyCapacity('PUT /api/events/:eventId/full', eventId);
    const days = planDays(event, daysInput, legacy ? (eventFields!.capacity ?? null) : undefined);
    const coverChange: CoverChange | null = eventFields ? await assertEventUpdateAllowed(event, eventFields, days.resulting) : null;
    // After the visibility's own checks: making the event public has to be
    // allowed before showing it on the website can be.
    const websiteChange = await planWebsite(event, eventFields, requestingRole);

    const tickets = await planTickets(eventId, days.resulting, ticketsInput);
    // A day removed while a ticket type with sales admits it, or that is the
    // only day a type admits (after this save's own ticket changes), is
    // refused as DELETE .../days/:id refuses it.
    await assertDaysRemovable(
      eventId,
      days.archives.map((id) => ({ id, label: event.eventDays.find((d) => d.id === id)?.label ?? 'This day' })),
      undefined,
      new Map<string, { admitsAllDays: boolean; admittedDayIds: string[] } | null>([
        ...tickets.updates.map(({ id, data }) => [id, { admitsAllDays: data.admitsAllDays, admittedDayIds: data.admittedDayIds }] as const),
        ...tickets.archives.map((id) => [id, null] as const),
      ])
    );
    // The ticket routes are switched off with `ticketing`; a change to
    // tickets is refused here as a change to paid ticketing is (422,
    // before any tier check). Re-sending them unchanged is fine.
    if (tickets.creates.length + tickets.updates.length + tickets.archives.length > 0 && !isFeatureEnabled('ticketing')) {
      throw new HttpError(422, TICKETING_UNAVAILABLE_MESSAGE);
    }

    const rsvpFields = planRsvpFields(event, fieldsInput);
    // Adding a question is the tier-gated capability, as on POST
    // .../rsvp-fields; editing or archiving one is not.
    if (rsvpFields.creates.length > 0) await assertEventUpdatable(event, { hasCustomRsvpFields: true });
    // A question with answers keeps being, or not being, a file upload.
    for (const { id, data } of rsvpFields.updates) {
      const stored = event.rsvpFields.find((f) => f.id === id);
      if (stored) await assertFieldTypeChangeAllowed(stored, data.fieldType);
    }

    const program = planProgram(event, programInput, days.resulting);
    const memoryHub = planMemoryHub(event, hubInput);

    // Required on every save, even one that leaves the event's own fields
    // alone: an older event with no host name gets one on its next edit.
    // Last, so each part's own refusal (and its code) comes first. A
    // template (the internal organisation's) needs none.
    if (!(await isInternalTenant(event.tenantId))) assertHostNamePresentAfterEdit(event.hostName, eventFields?.hostName);

    const plan: FullUpdatePlan = {
      event: eventFields && eventFieldsChanged(event, eventFields) ? eventFields : null,
      days: { creates: days.creates, updates: days.updates, archives: days.archives, capacityOnly: days.capacityOnly },
      tickets,
      rsvpFields,
      program,
      memoryHub,
    };

    if (hasChanges(plan) || websiteChange) {
      // In the same transaction as the save, after the event row (so after a
      // new visibility): the new cover attached and the replaced one
      // requested for deletion, and the website switch.
      await eventFullUpdateRepository.apply(
        eventId,
        userId,
        plan,
        async (tx) => {
          if (plan.event && coverChange) await applyCoverChange(tx, eventId, coverChange);
          if (websiteChange) await applyWebsiteSwitch(eventId, userId, websiteChange, tx);
        }
      );
    }

    // The same shape as GET /api/events/:id, so the wizard can re-baseline
    // from the response. Its capacityWarnings name every day now over its
    // venue capacity, so a day this save took over is among them.
    return eventService.getDetail(eventId, requestingRole, tenantId);
  },
};
