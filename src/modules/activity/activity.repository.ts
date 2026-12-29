import { type Prisma } from '@prisma/client';
import prisma from '../../shared/prisma/prisma.client.js';

type Tx = Prisma.TransactionClient;
type Db = Tx | typeof prisma;

// An event as an activity shows it, with what its effective status needs.
export const EVENT_SELECT = {
  id: true,
  name: true,
  status: true,
  eventDays: { where: { isArchived: false }, select: { date: true, endTime: true } },
} as const satisfies Prisma.EventSelect;

const DAYS = {
  // The order dayNumber counts in; id last, so it never varies.
  orderBy: [{ date: 'asc' }, { startTime: 'asc' }, { id: 'asc' }],
  select: { id: true, date: true, allDay: true, startTime: true, endTime: true, location: true, isOnline: true },
} as const satisfies Prisma.ActivityDayFindManyArgs;

const CALENDAR_SELECT = {
  id: true,
  kind: true,
  title: true,
  location: true,
  status: true,
  color: true,
  firstDate: true,
  lastDate: true,
  eventId: true,
  linkedEventId: true,
  vendorSpaceId: true,
  createdByUserId: true,
  vendorSpace: { select: { id: true, name: true } },
  event: { select: EVENT_SELECT },
  linkedEvent: { select: EVENT_SELECT },
  days: DAYS,
} as const satisfies Prisma.ActivitySelect;

const DETAIL_SELECT = {
  ...CALENDAR_SELECT,
  tenantId: true,
  description: true,
  isArchived: true,
  createdAt: true,
  updatedAt: true,
  createdByUser: { select: { id: true, username: true } },
  members: {
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    select: {
      userId: true,
      roleNote: true,
      createdAt: true,
      user: { select: { username: true, role: true, isArchived: true } },
    },
  },
  moneyAccess: {
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    select: { userId: true, createdAt: true, user: { select: { username: true } } },
  },
} as const satisfies Prisma.ActivitySelect;

export type CalendarActivityRow = Prisma.ActivityGetPayload<{ select: typeof CALENDAR_SELECT }>;
export type ActivityDetailRow = Prisma.ActivityGetPayload<{ select: typeof DETAIL_SELECT }>;

export interface ActivityDayWrite {
  date: Date;
  allDay: boolean;
  startTime: Date | null;
  endTime: Date | null;
}

export interface ActivityFields {
  title: string;
  description: string | null;
  location: string | null;
  color: string | null;
  vendorSpaceId: string | null;
  linkedEventId: string | null;
}

// Someone who could be on an activity: of the organisation, and able to
// sign in.
export const activeUserWhere = (tenantId: string) => ({ tenantId, isActive: true, isArchived: false, lockedAt: null });

const spanOf = (days: ActivityDayWrite[]) => {
  const times = days.map((day) => day.date.getTime());
  return { firstDate: new Date(Math.min(...times)), lastDate: new Date(Math.max(...times)) };
};

// With a day in [from, to]. The span narrows on the index; the days settle
// it (an activity on 1 and 30 March has none in the week between).
const inRange = (from: Date, to: Date): Prisma.ActivityWhereInput => ({
  firstDate: { lte: to },
  lastDate: { gte: from },
  days: { some: { date: { gte: from, lte: to } } },
});

// `where` is always the caller's own (activity-access.util.ts's
// visibleActivitiesWhere): nothing here decides who sees what.
export const activityRepository = {
  // Each with all its days.
  findInRange: (where: Prisma.ActivityWhereInput, from: Date, to: Date): Promise<CalendarActivityRow[]> =>
    prisma.activity.findMany({
      where: { AND: [where, inRange(from, to)] },
      select: CALENDAR_SELECT,
    }),

  countInRange: (where: Prisma.ActivityWhereInput, from: Date, to: Date): Promise<number> =>
    prisma.activity.count({ where: { AND: [where, inRange(from, to)] } }),

  findOne: (id: string, where: Prisma.ActivityWhereInput, db: Db = prisma): Promise<ActivityDetailRow | null> =>
    db.activity.findFirst({ where: { AND: [{ id }, where] }, select: DETAIL_SELECT }),

  // Runs fn holding the activity's row, so two changes at once take turns
  // and each records what it really changed.
  withLock: <T>(id: string, fn: (tx: Tx) => Promise<T>): Promise<T> =>
    prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT "id" FROM "Activity" WHERE "id" = ${id} FOR NO KEY UPDATE`;
      return fn(tx);
    }),

  inTransaction: <T>(fn: (tx: Tx) => Promise<T>): Promise<T> => prisma.$transaction(fn),

  create: (tx: Tx, tenantId: string, userId: string, fields: ActivityFields, days: ActivityDayWrite[]) =>
    tx.activity.create({
      data: { tenantId, kind: 'CUSTOM', ...fields, ...spanOf(days), createdByUserId: userId, updatedBy: userId, days: { createMany: { data: days } } },
      select: { id: true },
    }),

  // days: the whole new list, or null to leave them.
  update: async (tx: Tx, id: string, userId: string, fields: ActivityFields, days: ActivityDayWrite[] | null): Promise<void> => {
    if (days) await tx.activityDay.deleteMany({ where: { activityId: id } });
    await tx.activity.update({
      where: { id },
      data: { ...fields, updatedBy: userId, ...(days && { ...spanOf(days), days: { createMany: { data: days } } }) },
    });
  },

  set: async (tx: Tx, id: string, userId: string, data: Pick<Prisma.ActivityUncheckedUpdateInput, 'status' | 'isArchived'>): Promise<void> => {
    await tx.activity.update({ where: { id }, data: { ...data, updatedBy: userId } });
  },

  // `among`: the caller's own (linkableEventsWhere, ownableSpacesWhere), the
  // same for the one saved and the list offered.
  findLinkableEvent: (tx: Tx, id: string, among: Prisma.EventWhereInput) =>
    tx.event.findFirst({ where: { AND: [{ id }, among] }, select: { id: true } }),

  // Those not over by `today` first, the soonest first; then the past, the
  // latest first; then those with no days. Dates are the event's own
  // activity's (event-activity.sync.ts). Every word must be in the name.
  findLinkableEvents: async (among: Prisma.EventWhereInput, words: string[], today: Date, limit: number) => {
    const find = (activity: Prisma.EventWhereInput, orderBy: Prisma.EventOrderByWithRelationInput[]) =>
      prisma.event.findMany({
        // LIKE's own wildcards are escaped: Prisma passes them through.
        where: { AND: [among, activity, ...words.map((word) => ({ name: { contains: word.replace(/[\\%_]/g, '\\$&'), mode: 'insensitive' as const } }))] },
        select: { id: true, name: true, activity: { select: { firstDate: true } } },
        orderBy: [...orderBy, { name: 'asc' }, { id: 'asc' }],
        take: limit,
      });
    const groups = await Promise.all([
      find({ activity: { lastDate: { gte: today } } }, [{ activity: { firstDate: 'asc' } }]),
      find({ activity: { lastDate: { lt: today } } }, [{ activity: { lastDate: 'desc' } }]),
      find({ OR: [{ activity: null }, { activity: { lastDate: null } }] }, []),
    ]);
    return groups.flat().slice(0, limit);
  },

  findOwnerSpace: (tx: Tx, id: string, among: Prisma.VendorSpaceWhereInput) =>
    tx.vendorSpace.findFirst({ where: { AND: [{ id }, among] }, select: { id: true } }),

  findOwnerSpaces: (among: Prisma.VendorSpaceWhereInput) =>
    prisma.vendorSpace.findMany({ where: among, select: { id: true, name: true }, orderBy: [{ name: 'asc' }, { id: 'asc' }] }),

  // `among`: who the caller may choose from (addablePeopleWhere).
  findActiveUser: (tx: Tx, tenantId: string, id: string, among: Prisma.UserWhereInput) =>
    tx.user.findFirst({ where: { AND: [{ id }, activeUserWhere(tenantId), among] }, select: { id: true, role: true } }),

  findActiveUsers: (tenantId: string, among: Prisma.UserWhereInput) =>
    prisma.user.findMany({
      where: { AND: [activeUserWhere(tenantId), among] },
      select: { id: true, username: true, role: true },
      orderBy: [{ username: 'asc' }, { id: 'asc' }],
    }),

  addMember: (tx: Tx, activityId: string, userId: string, roleNote: string | null, addedByUserId: string) =>
    tx.activityMember.create({ data: { activityId, userId, roleNote, addedByUserId } }),

  setMemberNote: (tx: Tx, activityId: string, userId: string, roleNote: string | null) =>
    tx.activityMember.update({ where: { activityId_userId: { activityId, userId } }, data: { roleNote } }),

  removeMember: (tx: Tx, activityId: string, userId: string) =>
    tx.activityMember.delete({ where: { activityId_userId: { activityId, userId } } }),

  grantMoneyAccess: (tx: Tx, activityId: string, userId: string, grantedByUserId: string) =>
    tx.activityMoneyAccess.create({ data: { activityId, userId, grantedByUserId } }),

  removeMoneyAccess: (tx: Tx, activityId: string, userId: string) =>
    tx.activityMoneyAccess.delete({ where: { activityId_userId: { activityId, userId } } }),
};
