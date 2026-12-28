import { type Prisma } from '@prisma/client';
import { recordActivityChange } from './activity-audit.js';
import { settleProofs } from './activity-proof-retention.js';

// ─────────────────────────────────────────
//  AN EVENT'S OWN ACTIVITY, KEPT IN STEP (EG-84)
//
//  The one writer of EVENT activities. Every path that creates an event, or
//  changes its name, days, status or archiving, calls syncEventActivity in
//  the SAME transaction, after its writes: it reads the event as it now is
//  and makes the activity match, so no caller says what changed, a missed
//  or older difference is put right by the next save, and calling it twice
//  does nothing. An event without one (from before the backfill) gets it.
//
//  Callers: eventRepository.create, eventService (update, archive,
//  reactivate, publish, cancel), eventDayService, the full update, the
//  wizard's materialize, duplicate (and through it grants), prisma/seed.ts.
//  tests/activity/event-activity-writers.test.ts lists every file that
//  writes Event or EventDay: a new one fails there until it is looked at.
//
//  Stored: CANCELLED for a cancelled event, else PLANNED (a draft too).
//  DONE is derived when read, from the event's own COMPLETED rule.
// ─────────────────────────────────────────

const time = (value: Date | null): number | null => value?.getTime() ?? null;

export const syncEventActivity = async (tx: Prisma.TransactionClient, eventId: string, actorUserId: string): Promise<void> => {
  // Two saves of one event take turns, so the second reads the first's days.
  // NO KEY: rows that only refer to the event don't wait.
  await tx.$queryRaw`SELECT "id" FROM "Event" WHERE "id" = ${eventId} FOR NO KEY UPDATE`;
  const event = await tx.event.findUniqueOrThrow({
    where: { id: eventId },
    select: {
      tenantId: true,
      createdByUserId: true,
      name: true,
      status: true,
      isArchived: true,
      eventDays: {
        where: { isArchived: false },
        orderBy: [{ date: 'asc' }, { startTime: 'asc' }, { id: 'asc' }],
        select: { id: true, date: true, startTime: true, endTime: true, location: true, locationType: true },
      },
      activity: {
        select: {
          id: true,
          title: true,
          status: true,
          isArchived: true,
          days: {
            orderBy: [{ date: 'asc' }, { startTime: 'asc' }, { eventDayId: 'asc' }],
            select: { eventDayId: true, date: true, allDay: true, startTime: true, endTime: true, location: true, isOnline: true },
          },
        },
      },
    },
  });

  const days = event.eventDays.map((day) => {
    const isOnline = day.locationType === 'ONLINE';
    return {
      eventDayId: day.id,
      date: day.date,
      allDay: day.startTime === null && day.endTime === null,
      startTime: day.startTime,
      endTime: day.endTime,
      location: isOnline ? null : day.location,
      isOnline,
    };
  });
  const fields = {
    title: event.name,
    status: event.status === 'CANCELLED' ? ('CANCELLED' as const) : ('PLANNED' as const),
    isArchived: event.isArchived,
  };
  const span = { firstDate: days[0]?.date ?? null, lastDate: days[days.length - 1]?.date ?? null };
  const after = { ...fields, days };

  const existing = event.activity;
  if (!existing) {
    const created = await tx.activity.create({
      data: {
        tenantId: event.tenantId,
        kind: 'EVENT',
        eventId,
        ...fields,
        ...span,
        createdByUserId: event.createdByUserId,
        updatedBy: actorUserId,
        days: { createMany: { data: days } },
      },
      select: { id: true },
    });
    await recordActivityChange(tx, { tenantId: event.tenantId, activityId: created.id, actorUserId, action: 'EVENT_SYNCED', before: null, after });
    return;
  }

  const { id: activityId, ...before } = existing;
  const storedDays = new Map(existing.days.map((day) => [day.eventDayId, day]));
  const changedDays = days.filter((day) => {
    const stored = storedDays.get(day.eventDayId);
    return (
      !stored ||
      time(stored.date) !== time(day.date) ||
      stored.allDay !== day.allDay ||
      time(stored.startTime) !== time(day.startTime) ||
      time(stored.endTime) !== time(day.endTime) ||
      stored.location !== day.location ||
      stored.isOnline !== day.isOnline
    );
  });
  const liveIds = new Set<string | null>(days.map((day) => day.eventDayId));
  const removedIds = existing.days.map((day) => day.eventDayId).filter((id): id is string => id !== null && !liveIds.has(id));
  const fieldsChanged = existing.title !== fields.title || existing.status !== fields.status || existing.isArchived !== fields.isArchived;
  if (!fieldsChanged && changedDays.length === 0 && removedIds.length === 0) return;

  if (removedIds.length > 0) await tx.activityDay.deleteMany({ where: { activityId, eventDayId: { in: removedIds } } });
  for (const day of changedDays) {
    await tx.activityDay.upsert({ where: { eventDayId: day.eventDayId }, create: { activityId, ...day }, update: day });
  }
  await tx.activity.update({ where: { id: activityId }, data: { ...fields, ...span, updatedBy: actorUserId } });
  if (existing.isArchived !== fields.isArchived) await settleProofs(tx, activityId);
  await recordActivityChange(tx, { tenantId: event.tenantId, activityId, actorUserId, action: 'EVENT_SYNCED', before, after });
};
