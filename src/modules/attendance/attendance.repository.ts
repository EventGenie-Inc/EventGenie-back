import prisma from '../../shared/prisma/prisma.client.js';
import { attendingCount } from '../event-day/attending-count.js';

type Guest = { eventId: string; guestId: string };

export const attendanceRepository = {
  findAll: (inviteId: string) =>
    prisma.attendance.findMany({
      where: { inviteId },
      include: { eventDay: true },
    }),

  findById: (id: string) =>
    prisma.attendance.findFirst({ where: { id }, include: { eventDay: true, invite: true } }),

  // Both change who attends a day, so its count moves with them.
  create: (invite: Guest, inviteId: string, eventDayId: string) =>
    prisma.$transaction(async (tx) => {
      const attending = await attendingCount.begin(tx, invite.eventId, [invite.guestId]);
      const row = await tx.attendance.create({ data: { inviteId, eventDayId } });
      await attending.finish();
      return row;
    }, { maxWait: 10_000, timeout: 15_000 }),

  delete: (invite: Guest, id: string) =>
    prisma.$transaction(async (tx) => {
      const attending = await attendingCount.begin(tx, invite.eventId, [invite.guestId]);
      const row = await tx.attendance.delete({ where: { id } });
      await attending.finish();
      return row;
    }, { maxWait: 10_000, timeout: 15_000 }),
};