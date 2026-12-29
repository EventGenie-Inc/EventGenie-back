import { type ActivityTodoStatus, type Prisma } from '@prisma/client';
import prisma from '../../shared/prisma/prisma.client.js';
import { sastWallClock } from '../../shared/utils/sast-date.util.js';
import { activeUserWhere, EVENT_SELECT } from './activity.repository.js';
import { type ActivityTodoSummary } from './activity.types.js';

type Tx = Prisma.TransactionClient;
type Db = Tx | typeof prisma;

const TODO_SELECT = {
  id: true,
  title: true,
  notes: true,
  status: true,
  assigneeUserId: true,
  dueDate: true,
  dueTime: true,
  doneByUserId: true,
  doneAt: true,
  createdAt: true,
  updatedAt: true,
  assignee: { select: { id: true, username: true, role: true, tenantId: true, isActive: true, isArchived: true, lockedAt: true } },
  doneByUser: { select: { id: true, username: true } },
  createdByUser: { select: { id: true, username: true } },
} as const satisfies Prisma.ActivityTodoSelect;

const TODO_ACROSS_SELECT = {
  ...TODO_SELECT,
  activity: {
    select: {
      id: true,
      tenantId: true,
      kind: true,
      title: true,
      status: true,
      firstDate: true,
      lastDate: true,
      eventId: true,
      linkedEventId: true,
      vendorSpaceId: true,
      createdByUserId: true,
      event: { select: EVENT_SELECT },
      members: { select: { userId: true } },
    },
  },
} as const satisfies Prisma.ActivityTodoSelect;

export type ActivityTodoRow = Prisma.ActivityTodoGetPayload<{ select: typeof TODO_SELECT }>;
export type TodoAcrossRow = Prisma.ActivityTodoGetPayload<{ select: typeof TODO_ACROSS_SELECT }>;

export interface TodoFields {
  title: string;
  notes: string | null;
  assigneeUserId: string | null;
  dueDate: Date | null;
  dueTime: Date | null;
}

export interface TodoFilter {
  status: ActivityTodoStatus;
  assigneeUserId?: string;
  // Due dates, both ends counted; either leaves out to-dos with none.
  from: Date | null;
  to: Date | null;
}

const LIVE = { isArchived: false } as const;
// id last, so the order never varies.
const LIST_ORDER = [{ sortOrder: 'asc' }, { createdAt: 'asc' }, { id: 'asc' }] satisfies Prisma.ActivityTodoOrderByWithRelationInput[];

const dayOf = (wall: Date) => new Date(`${wall.toISOString().slice(0, 10)}T00:00:00.000Z`);

// Open and past its time, or past the whole of its day when it has none:
// the one rule, for each to-do shown and for every count.
export const isOverdue = (todo: { status: ActivityTodoStatus; dueDate: Date | null; dueTime: Date | null }, now: Date): boolean => {
  if (todo.status !== 'OPEN' || !todo.dueDate) return false;
  const wall = sastWallClock(now);
  return todo.dueTime ? todo.dueTime < wall : todo.dueDate < dayOf(wall);
};

// isOverdue, for open to-dos, as a query.
const overdueWhere = (now: Date): Prisma.ActivityTodoWhereInput => {
  const wall = sastWallClock(now);
  return { OR: [{ dueTime: { lt: wall } }, { dueTime: null, dueDate: { lt: dayOf(wall) } }] };
};

// Prisma queries only: who sees or changes what is activity-todo.service.ts's.
export const activityTodoRepository = {
  // Every id asked for is in the answer, with zeros when it has no to-dos.
  summaries: async (activityIds: string[], now: Date): Promise<Map<string, ActivityTodoSummary>> => {
    const summaries = new Map(activityIds.map((id) => [id, { open: 0, done: 0, overdue: 0 }]));
    if (activityIds.length === 0) return summaries;
    const where = { ...LIVE, activityId: { in: activityIds } };
    const [counts, due] = await Promise.all([
      prisma.activityTodo.groupBy({ by: ['activityId', 'status'], where, _count: true }),
      prisma.activityTodo.findMany({
        where: { ...where, status: 'OPEN', dueDate: { lte: dayOf(sastWallClock(now)) } },
        select: { activityId: true, status: true, dueDate: true, dueTime: true },
      }),
    ]);
    for (const row of counts) summaries.get(row.activityId)![row.status === 'OPEN' ? 'open' : 'done'] = row._count;
    for (const todo of due) if (isOverdue(todo, now)) summaries.get(todo.activityId)!.overdue += 1;
    return summaries;
  },

  findForActivity: (activityId: string, db: Db = prisma): Promise<ActivityTodoRow[]> =>
    db.activityTodo.findMany({ where: { activityId, ...LIVE }, select: TODO_SELECT, orderBy: LIST_ORDER }),

  findOne: (tx: Tx, activityId: string, id: string, isArchived: boolean): Promise<ActivityTodoRow | null> =>
    tx.activityTodo.findFirst({ where: { id, activityId, isArchived }, select: TODO_SELECT }),

  count: (tx: Tx, activityId: string) => tx.activityTodo.count({ where: { activityId, ...LIVE } }),

  // Due first, first. On one date those with a time come before those due by
  // the end of it. `activities` is the caller's own filter.
  findAcross: async (activities: Prisma.ActivityWhereInput, filter: TodoFilter, limit: number): Promise<{ rows: TodoAcrossRow[]; total: number }> => {
    const { status, assigneeUserId, from, to } = filter;
    const where: Prisma.ActivityTodoWhereInput = {
      ...LIVE,
      status,
      ...(assigneeUserId && { assigneeUserId }),
      ...((from || to) && { dueDate: { ...(from && { gte: from }), ...(to && { lte: to }) } }),
      activity: activities,
    };
    const [rows, total] = await Promise.all([
      prisma.activityTodo.findMany({
        where,
        select: TODO_ACROSS_SELECT,
        orderBy: [
          { dueDate: { sort: 'asc', nulls: 'last' } },
          { dueTime: { sort: 'asc', nulls: 'last' } },
          { activity: { firstDate: { sort: 'asc', nulls: 'last' } } },
          { activityId: 'asc' },
          ...LIST_ORDER,
        ],
        take: limit,
      }),
      prisma.activityTodo.count({ where }),
    ]);
    return { rows, total };
  },

  // Someone's open to-dos on `activities`: all, those overdue, and those
  // still to come due by `weekEnd`.
  countOpenOf: async (userId: string, activities: Prisma.ActivityWhereInput, weekEnd: Date, now: Date) => {
    const open = { ...LIVE, status: 'OPEN', assigneeUserId: userId, activity: activities } satisfies Prisma.ActivityTodoWhereInput;
    const [all, overdue, dueBySunday] = await Promise.all([
      prisma.activityTodo.count({ where: open }),
      prisma.activityTodo.count({ where: { ...open, ...overdueWhere(now) } }),
      prisma.activityTodo.count({ where: { ...open, dueDate: { lte: weekEnd } } }),
    ]);
    return { open: all, overdue, dueThisWeek: dueBySunday - overdue };
  },

  findPeople: (tenantId: string, among: Prisma.UserWhereInput, id?: string) =>
    prisma.user.findMany({
      where: { AND: [activeUserWhere(tenantId), among, ...(id === undefined ? [] : [{ id }])] },
      select: { id: true, username: true, role: true },
      orderBy: [{ username: 'asc' }, { id: 'asc' }],
    }),

  // Last on the list, a deleted one's place included, so a restored to-do
  // and a new one never share it.
  create: async (tx: Tx, activityId: string, userId: string, fields: TodoFields): Promise<{ id: string }> => {
    const { _max } = await tx.activityTodo.aggregate({ where: { activityId }, _max: { sortOrder: true } });
    return tx.activityTodo.create({
      data: { activityId, ...fields, sortOrder: (_max.sortOrder ?? -1) + 1, createdByUserId: userId, updatedBy: userId },
      select: { id: true },
    });
  },

  update: async (
    tx: Tx,
    id: string,
    userId: string,
    data: Partial<TodoFields> | Pick<Prisma.ActivityTodoUncheckedUpdateInput, 'status' | 'doneByUserId' | 'doneAt'> | { isArchived: boolean }
  ): Promise<void> => {
    await tx.activityTodo.update({ where: { id }, data: { ...data, updatedBy: userId } });
  },

  // updatedBy and updatedAt stay: a to-do's place isn't its content.
  reorder: async (tx: Tx, activityId: string, ids: string[]): Promise<void> => {
    await tx.$executeRaw`
      UPDATE "ActivityTodo" AS t SET "sortOrder" = o."place"::int - 1
      FROM unnest(${ids}::text[]) WITH ORDINALITY AS o("id", "place")
      WHERE t."id" = o."id" AND t."activityId" = ${activityId}`;
  },
};
