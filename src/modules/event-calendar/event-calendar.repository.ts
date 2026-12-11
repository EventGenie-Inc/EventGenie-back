import prisma from '../../shared/prisma/prisma.client.js';

// ─────────────────────────────────────────
//  The calendar's one read: the organisation's live (not archived) events
//  with at least one live day in [from, to], each with ALL its live days
//  (the effective status is derived from the last of them), in two queries
//  whatever the number of events (Prisma loads the days in one batched
//  query). The scope (tenant, assignment lock) comes from the service,
//  which takes it from resolveEventScope, like the events list.
// ─────────────────────────────────────────

export const eventCalendarRepository = {
  findInRange: (tenantId: string, from: Date, to: Date, eventIds?: string[]) =>
    prisma.event.findMany({
      where: {
        tenantId,
        isArchived: false,
        ...(eventIds ? { id: { in: eventIds } } : {}),
        eventDays: { some: { isArchived: false, date: { gte: from, lte: to } } },
      },
      select: {
        id: true,
        name: true,
        status: true,
        eventDays: {
          where: { isArchived: false },
          // The order dayNumber counts in (event-calendar.service.ts); id last
          // so two days with the same date and start always number the same.
          orderBy: [{ date: 'asc' }, { startTime: 'asc' }, { id: 'asc' }],
          select: { id: true, date: true, startTime: true, endTime: true, locationType: true, location: true },
        },
      },
    }),
};
