import { type Prisma } from '@prisma/client';
import { HttpError } from '../../shared/errors/http-error.js';
import { resolveActivityScopeOf } from '../event-calendar/event-calendar-access.util.js';
import { dateOnly, wallClock } from '../event-calendar/event-calendar.service.js';
import {
  activityPermissions,
  assignablePeopleWhere,
  managedActivitiesWhere,
  seesActivity,
  visibleActivitiesWhere,
  type AccessibleActivity,
  type ActivityScope,
} from './activity-access.util.js';
import { recordActivityChange, type ActivityAuditAction } from './activity-audit.js';
import { invalid, readBody } from './activity-input.util.js';
import { activityRepository, type ActivityDetailRow } from './activity.repository.js';
import { notFound, permissionsOf, requireManage, resolveCaller, statusOf } from './activity.service.js';
import { ACTIVITY_ERROR_CODES as CODES, type ActivityActor } from './activity.types.js';
import { namesAssignee, readTodoFields, readTodoOrder, readTodoQuery, readTodoStatus } from './activity-todo-input.util.js';
import { activityTodoRepository, isOverdue, type ActivityTodoRow, type TodoFields, type TodoFilter } from './activity-todo.repository.js';
import {
  TODO_LIMITS,
  type ActivityTodoList,
  type ActivityTodoView,
  type PersonView,
  type TodoAcrossView,
  type TodoAssigneeOption,
  type TodoListAcross,
} from './activity-todo.types.js';

// ─────────────────────────────────────────
//  TO-DOS (EG-84, Round 3; docs/changelog/2026-12-28-1702-eg-84-todos.md)
//
//  - Who sees and changes them is the activity's (activity-access.util.ts),
//    behind the same plan setting: seen by whoever sees the activity,
//    changed by whoever manages it. Anyone else may only tick and untick
//    their own.
//  - A to-do is only ever someone's while they see the activity. Giving it
//    to anyone who doesn't is refused; when its assignee stops seeing it
//    (removed, off the vendor, assigned to other events, suspended), the row
//    keeps their id and every read shows nobody, so it is theirs again if
//    they return.
//  - Every write holds the ACTIVITY's row, as activity.service.ts's do, so
//    a to-do and who is on the activity never change at once, and is
//    recorded in the activity's history.
// ─────────────────────────────────────────

const person = (user: { id: string; username: string } | null): PersonView | null => user && { userId: user.id, name: user.username };

type SightedActivity = AccessibleActivity & { tenantId: string; members: { userId: string }[] };

// Whether someone sees an activity now, each person's scope read once
// however many to-dos are asked about.
const sightOf = () => {
  const scopes = new Map<string, Promise<ActivityScope>>();
  return async (user: Parameters<typeof resolveActivityScopeOf>[0], activity: SightedActivity): Promise<boolean> => {
    let scope = scopes.get(user.id);
    if (!scope) {
      scope = resolveActivityScopeOf(user, activity.tenantId);
      scopes.set(user.id, scope);
    }
    return seesActivity(await scope, activity, activity.members.some((m) => m.userId === user.id));
  };
};

const todoView = async (
  todo: ActivityTodoRow,
  activity: SightedActivity,
  viewer: { userId: string; canManage: boolean },
  sees: ReturnType<typeof sightOf>,
  now: Date
): Promise<ActivityTodoView> => {
  const { assignee } = todo;
  const isTheirs =
    assignee !== null &&
    assignee.tenantId === activity.tenantId &&
    assignee.isActive &&
    !assignee.isArchived &&
    !assignee.lockedAt &&
    (await sees(assignee, activity));
  return {
    id: todo.id,
    title: todo.title,
    notes: todo.notes,
    status: todo.status,
    assignee: isTheirs ? person(assignee) : null,
    dueDate: todo.dueDate && dateOnly(todo.dueDate),
    dueTime: wallClock(todo.dueTime),
    overdue: isOverdue(todo, now),
    doneBy: person(todo.doneByUser),
    doneAt: todo.doneAt,
    createdBy: person(todo.createdByUser)!,
    canTick: viewer.canManage || todo.assigneeUserId === viewer.userId,
    createdAt: todo.createdAt,
    updatedAt: todo.updatedAt,
  };
};

const listView = async (scope: ActivityScope, row: ActivityDetailRow): Promise<ActivityTodoList> => {
  const { canManageTodos } = permissionsOf(scope, row);
  const now = new Date();
  const todos = await activityTodoRepository.findForActivity(row.id);
  const [sees, viewer] = [sightOf(), { userId: scope.userId, canManage: canManageTodos }];
  return {
    todos: await Promise.all(todos.map((todo) => todoView(todo, row, viewer, sees, now))),
    // Of the to-dos listed, so the two never disagree.
    todoSummary: {
      open: todos.filter((todo) => todo.status === 'OPEN').length,
      done: todos.filter((todo) => todo.status === 'DONE').length,
      overdue: todos.filter((todo) => isOverdue(todo, now)).length,
    },
    canManageTodos,
  };
};

// Whom the caller may give a to-do on this activity: the options, and
// (`only`) the check on a save. Those they may add or already see on it
// (`current`: whoever has the to-do now) who also see the activity.
const findAssignable = async (scope: ActivityScope, row: ActivityDetailRow, only?: { id: string; current: string | null }): Promise<TodoAssigneeOption[]> => {
  const known = [...row.members.map((m) => m.userId), ...(only?.current ? [only.current] : [])];
  const people = await activityTodoRepository.findPeople(scope.tenantId, assignablePeopleWhere(scope, known), only?.id);
  const sees = sightOf();
  const seeing = await Promise.all(people.map((user) => sees(user, row)));
  return people.filter((_, i) => seeing[i]).map((user) => ({ userId: user.id, name: user.username, role: user.role }));
};

const requireAssignable = async (scope: ActivityScope, row: ActivityDetailRow, userId: string, current: string | null): Promise<void> => {
  // The same for someone who doesn't see it and someone who doesn't exist.
  if ((await findAssignable(scope, row, { id: userId, current })).length === 0) {
    throw new HttpError(422, 'Choose someone who can see this activity. If they should, add them to it first.', CODES.TODO_ASSIGNEE_NOT_ELIGIBLE);
  }
};

const requireRoom = async (tx: Prisma.TransactionClient, activityId: string): Promise<void> => {
  if ((await activityTodoRepository.count(tx, activityId)) >= TODO_LIMITS.perActivity) {
    throw new HttpError(422, `An activity can have at most ${TODO_LIMITS.perActivity} to-dos. Delete some first.`, CODES.TODO_LIMIT);
  }
};

const todoRecord = (id: string, fields: TodoFields) => ({
  todoId: id,
  title: fields.title,
  notes: fields.notes,
  assigneeUserId: fields.assigneeUserId,
  dueDate: fields.dueDate && dateOnly(fields.dueDate),
  dueTime: wallClock(fields.dueTime),
});

const fieldsOf = ({ title, notes, assigneeUserId, dueDate, dueTime }: ActivityTodoRow): TodoFields => ({ title, notes, assigneeUserId, dueDate, dueTime });

interface TodoChange {
  tx: Prisma.TransactionClient;
  row: ActivityDetailRow;
  scope: ActivityScope;
  audit: (action: ActivityAuditAction, before: unknown, after: unknown) => Promise<void>;
  // A 404 when this activity has no such to-do.
  find: (todoId: string, isArchived?: boolean) => Promise<ActivityTodoRow>;
}

// One change to one activity's to-dos, under its lock. Answers with the list
// as it is afterwards.
const change = async (activityId: string, actor: ActivityActor, apply: (change: TodoChange) => Promise<void>): Promise<ActivityTodoList> => {
  const { scope } = await resolveCaller(actor);
  const row = await activityRepository.withLock(activityId, async (tx) => {
    const found = await activityRepository.findOne(activityId, visibleActivitiesWhere(scope), tx);
    if (!found) throw notFound();
    await apply({
      tx,
      row: found,
      scope,
      audit: (action, before, after) => recordActivityChange(tx, { tenantId: scope.tenantId, activityId, actorUserId: actor.userId, action, before, after }),
      find: async (todoId, isArchived = false) => {
        const todo = await activityTodoRepository.findOne(tx, activityId, todoId, isArchived);
        if (!todo) throw new HttpError(404, 'To-do not found', CODES.TODO_NOT_FOUND);
        return todo;
      },
    });
    return found;
  });
  return listView(scope, row);
};

const manage = (activityId: string, actor: ActivityActor, apply: (change: TodoChange) => Promise<void>): Promise<ActivityTodoList> =>
  change(activityId, actor, async (c) => {
    requireManage(c.scope, c.row);
    await apply(c);
  });

const findAcross = async (scope: ActivityScope, activities: Prisma.ActivityWhereInput, filter: TodoFilter): Promise<TodoListAcross> => {
  const { rows, total } = await activityTodoRepository.findAcross(activities, filter, TODO_LIMITS.acrossActivities);
  const [sees, now] = [sightOf(), new Date()];
  const todos = await Promise.all(
    rows.map(async ({ activity, ...todo }): Promise<TodoAcrossView> => {
      const { canManage } = activityPermissions(scope, activity, { isMember: false, hasMoneyAccess: false });
      return {
        ...(await todoView(todo, activity, { userId: scope.userId, canManage }, sees, now)),
        activity: {
          id: activity.id,
          kind: activity.kind,
          title: activity.title,
          status: statusOf(activity),
          firstDate: activity.firstDate && dateOnly(activity.firstDate),
          lastDate: activity.lastDate && dateOnly(activity.lastDate),
          canManage,
        },
      };
    })
  );
  return { todos, total };
};

export const activityTodoService = {
  // GET /api/activities/:activityId/todos
  getList: async (activityId: string, actor: ActivityActor): Promise<ActivityTodoList> => {
    const { scope } = await resolveCaller(actor);
    const row = await activityRepository.findOne(activityId, visibleActivitiesWhere(scope));
    if (!row) throw notFound();
    return listView(scope, row);
  },

  // GET …/todos/assignee-options: whom this caller may give one to, by name
  // and role, never an email.
  getAssigneeOptions: async (activityId: string, actor: ActivityActor): Promise<TodoAssigneeOption[]> => {
    const { scope } = await resolveCaller(actor);
    const row = await activityRepository.findOne(activityId, visibleActivitiesWhere(scope));
    if (!row) throw notFound();
    requireManage(scope, row);
    return findAssignable(scope, row);
  },

  // POST …/todos { title, notes?, assigneeUserId?, dueDate?, dueTime? }
  create: (activityId: string, actor: ActivityActor, body: unknown) =>
    manage(activityId, actor, async ({ tx, row, scope, audit }) => {
      const fields = readTodoFields(body, null);
      if (fields.assigneeUserId) await requireAssignable(scope, row, fields.assigneeUserId, null);
      await requireRoom(tx, activityId);
      const { id } = await activityTodoRepository.create(tx, activityId, actor.userId, fields);
      await audit('TODO_CREATED', null, todoRecord(id, fields));
    }),

  // PUT …/todos/:todoId: what is sent changes, the rest stays. Assigning is
  // assigneeUserId; null takes it back.
  update: (activityId: string, todoId: string, actor: ActivityActor, body: unknown) =>
    manage(activityId, actor, async ({ tx, row, scope, audit, find }) => {
      const before = fieldsOf(await find(todoId));
      const fields = readTodoFields(body, before);
      // Asked even when it names whoever has it: they may no longer see it.
      if (namesAssignee(body)) await requireAssignable(scope, row, fields.assigneeUserId!, before.assigneeUserId);
      const [recordBefore, recordAfter] = [todoRecord(todoId, before), todoRecord(todoId, fields)];
      if (JSON.stringify(recordBefore) === JSON.stringify(recordAfter)) return;
      await activityTodoRepository.update(tx, todoId, actor.userId, fields);
      await audit('TODO_UPDATED', recordBefore, recordAfter);
    }),

  // PUT …/todos/:todoId/status { status }: tick and untick, by whoever
  // manages the activity or whoever the to-do is given to.
  setStatus: (activityId: string, todoId: string, actor: ActivityActor, body: unknown) =>
    change(activityId, actor, async ({ tx, row, scope, audit, find }) => {
      const todo = await find(todoId);
      if (!permissionsOf(scope, row).canManageTodos && todo.assigneeUserId !== actor.userId) {
        throw new HttpError(403, 'You can only tick off to-dos that are yours.', CODES.NOT_ALLOWED);
      }
      const status = readTodoStatus(readBody(body)['status']);
      if (status === todo.status) return;
      const done = status === 'DONE' ? { doneByUserId: actor.userId, doneAt: new Date() } : { doneByUserId: null, doneAt: null };
      await activityTodoRepository.update(tx, todoId, actor.userId, { status, ...done });
      await audit(
        status === 'DONE' ? 'TODO_DONE' : 'TODO_REOPENED',
        { todoId, status: todo.status, doneByUserId: todo.doneByUserId, doneAt: todo.doneAt },
        { todoId, status, ...done }
      );
    }),

  // PUT …/todos/order { todoIds }: every to-do there is, in the new order.
  // Refused when it isn't (one was added or deleted meanwhile).
  reorder: (activityId: string, actor: ActivityActor, body: unknown) =>
    manage(activityId, actor, async ({ tx, audit }) => {
      const next = readTodoOrder(body);
      const now = (await activityTodoRepository.findForActivity(activityId, tx)).map((todo) => todo.id);
      if (next.length !== now.length || new Set(next).size !== next.length || !next.every((id) => now.includes(id))) {
        throw new HttpError(409, 'The to-do list has changed since you opened it. Reload it and try again.', CODES.TODO_ORDER_STALE);
      }
      if (next.every((id, i) => id === now[i])) return;
      await activityTodoRepository.reorder(tx, activityId, next);
      await audit('TODOS_REORDERED', { todoIds: now }, { todoIds: next });
    }),

  // DELETE …/todos/:todoId (soft) and POST …/todos/:todoId/restore
  archive: (activityId: string, todoId: string, actor: ActivityActor) =>
    manage(activityId, actor, async ({ tx, audit, find }) => {
      const todo = await find(todoId);
      await activityTodoRepository.update(tx, todoId, actor.userId, { isArchived: true });
      await audit('TODO_DELETED', { ...todoRecord(todoId, fieldsOf(todo)), status: todo.status }, null);
    }),

  restore: (activityId: string, todoId: string, actor: ActivityActor) =>
    manage(activityId, actor, async ({ tx, audit, find }) => {
      const todo = await find(todoId, true);
      await requireRoom(tx, activityId);
      await activityTodoRepository.update(tx, todoId, actor.userId, { isArchived: false });
      await audit('TODO_RESTORED', null, { ...todoRecord(todoId, fieldsOf(todo)), status: todo.status });
    }),

  // GET /api/todos/mine?status&from&to: the caller's own, on every activity
  // they still see.
  getMine: async (actor: ActivityActor, query: Record<string, unknown>): Promise<TodoListAcross> => {
    const { scope } = await resolveCaller(actor);
    return findAcross(scope, visibleActivitiesWhere(scope), { ...readTodoQuery(query), assigneeUserId: scope.userId });
  },

  // GET /api/todos?scope=managed&from&to: every open to-do on the activities
  // the caller manages, whoever it is given to.
  getManaged: async (actor: ActivityActor, query: Record<string, unknown>): Promise<TodoListAcross> => {
    const { scope } = await resolveCaller(actor);
    if (query['scope'] !== 'managed') throw invalid('Choose which to-dos to show: scope=managed.');
    return findAcross(scope, managedActivitiesWhere(scope), { ...readTodoQuery(query), status: 'OPEN' });
  },
};
