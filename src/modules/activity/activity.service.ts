import { type Prisma } from '@prisma/client';
import { HttpError } from '../../shared/errors/http-error.js';
import { resolveCalendarScope } from '../event-calendar/event-calendar-access.util.js';
import { dateOnly, parseCalendarRange, requireCalendarPlan, wallClock } from '../event-calendar/event-calendar.service.js';
import { resolveEffectiveStatus } from '../event/event-status.util.js';
import { eventAssignmentLock, eventIdsFilter } from '../event-assignment/event-assignment-lock.util.js';
import { activityPermissions, addablePeopleWhere, mayOwnFor, reachesEvent, visibleActivitiesWhere, type ActivityScope } from './activity-access.util.js';
import { recordActivityChange, type ActivityAuditAction } from './activity-audit.js';
import { readActivityInput, readBody, readRoleNote, readStatus, requireTitleAndDays } from './activity-input.util.js';
import { activityRepository, type ActivityDayWrite, type ActivityDetailRow, type ActivityFields, type CalendarActivityRow } from './activity.repository.js';
import {
  ACTIVITY_CALENDAR_MAX_RANGE_DAYS,
  ACTIVITY_ERROR_CODES as CODES,
  type ActivityActor,
  type ActivityColor,
  type ActivityDayView,
  type ActivityDetail,
  type ActivityEventView,
  type CalendarActivity,
} from './activity.types.js';

// ─────────────────────────────────────────
//  ACTIVITIES (EG-84; docs/changelog/2026-12-28-1055-eg-84-activities.md)
//
//  - The plan setting eventCalendarEnabled, first, for every read and write
//    (requireCalendarPlan), as the events calendar.
//  - Who sees and manages what: activity-access.util.ts, by the scope
//    event-calendar-access.util.ts gives the caller's role. An activity the
//    caller doesn't see is a 404; one they see but don't manage, a 403.
//  - An event's own activity changes only with its event
//    (event-activity.sync.ts): 409 for an edit, a status, a delete. Its
//    members and money access are managed here like any other's.
//  - Every write holds the activity's row, judges it as it is then, and
//    records what it was and became (activity-audit.ts).
// ─────────────────────────────────────────

interface Caller {
  scope: ActivityScope;
  organisationName: string;
}

const resolveCaller = async (actor: ActivityActor): Promise<Caller> => {
  const tenant = await requireCalendarPlan(actor.tenantId);
  const { activities } = await resolveCalendarScope(actor.role, tenant.id, actor.userId);
  return { scope: activities, organisationName: tenant.name };
};

const notFound = () => new HttpError(404, 'Activity not found');

// ── What a caller is shown ──

const eventView = (scope: ActivityScope, row: CalendarActivityRow): ActivityEventView | null => {
  const event = row.event ?? row.linkedEvent;
  if (!event) return null;
  const canOpen = reachesEvent(scope, event.id);
  return { id: event.id, name: event.name, status: canOpen ? resolveEffectiveStatus(event) : null, canOpen };
};

const statusOf = (row: CalendarActivityRow) => (row.event && resolveEffectiveStatus(row.event) === 'COMPLETED' ? ('DONE' as const) : row.status);

const baseView = ({ scope, organisationName }: Caller, row: CalendarActivityRow) => ({
  id: row.id,
  kind: row.kind,
  title: row.title,
  status: statusOf(row),
  color: row.color as ActivityColor | null,
  owner: row.vendorSpace
    ? { type: 'VENDOR' as const, vendorSpaceId: row.vendorSpaceId, name: row.vendorSpace.name }
    : { type: 'ORGANISATION' as const, vendorSpaceId: null, name: organisationName },
  event: eventView(scope, row),
  firstDate: row.firstDate && dateOnly(row.firstDate),
  lastDate: row.lastDate && dateOnly(row.lastDate),
  totalDays: row.days.length,
  days: row.days.map(
    (day, index): ActivityDayView => ({
      id: day.id,
      date: dateOnly(day.date),
      allDay: day.allDay,
      startTime: wallClock(day.startTime),
      endTime: wallClock(day.endTime),
      endsNextDay: day.endTime !== null && dateOnly(day.endTime) > dateOnly(day.date),
      location: day.isOnline ? null : (day.location ?? row.location),
      isOnline: day.isOnline,
      dayNumber: index + 1,
    })
  ),
});

const permissionsOf = (scope: ActivityScope, row: ActivityDetailRow) =>
  activityPermissions(scope, row, {
    isMember: row.members.some((m) => m.userId === scope.userId),
    hasMoneyAccess: row.moneyAccess.some((m) => m.userId === scope.userId),
  });

const detailView = (caller: Caller, row: ActivityDetailRow): ActivityDetail => {
  const permissions = permissionsOf(caller.scope, row);
  return {
    ...baseView(caller, row),
    description: row.description,
    location: row.location,
    createdBy: { userId: row.createdByUser.id, name: row.createdByUser.username },
    members: row.members
      .filter((m) => !m.user.isArchived)
      .map((m) => ({ userId: m.userId, name: m.user.username, role: m.user.role, roleNote: m.roleNote, addedAt: m.createdAt })),
    permissions,
    ...(permissions.canGrantMoneyAccess && {
      moneyAccess: row.moneyAccess.map((m) => ({ userId: m.userId, name: m.user.username, grantedAt: m.createdAt })),
    }),
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
};

// ── Writes ──

const dayRecord = (day: ActivityDayWrite) => ({
  date: dateOnly(day.date),
  allDay: day.allDay,
  startTime: wallClock(day.startTime),
  endTime: wallClock(day.endTime),
  endsNextDay: day.endTime !== null && dateOnly(day.endTime) > dateOnly(day.date),
});

const fieldsOf = (row: ActivityDetailRow): ActivityFields => ({
  title: row.title,
  description: row.description,
  location: row.location,
  color: row.color,
  vendorSpaceId: row.vendorSpaceId,
  linkedEventId: row.linkedEventId,
});

const requireManage = (scope: ActivityScope, row: ActivityDetailRow): void => {
  if (!permissionsOf(scope, row).canManage) {
    throw new HttpError(403, "You can see this activity, but you can't change it.", CODES.NOT_ALLOWED);
  }
};

const requireEdit = (scope: ActivityScope, row: ActivityDetailRow): void => {
  requireManage(scope, row);
  if (row.kind === 'EVENT') {
    throw new HttpError(409, 'This is an event on your calendar. Edit the event to change it.', CODES.MANAGED_BY_EVENT);
  }
};

// The owner and the linked event, judged only when they change, on both what
// they were and what they become: nobody hands over, or takes away, what
// isn't theirs.
const assertPlacement = async (tx: Prisma.TransactionClient, scope: ActivityScope, next: ActivityFields, before: ActivityFields | null): Promise<void> => {
  if (!before || next.vendorSpaceId !== before.vendorSpaceId) {
    if (before && !mayOwnFor(scope, before.vendorSpaceId)) {
      throw new HttpError(403, "You can't change who this activity belongs to.", CODES.NOT_ALLOWED);
    }
    if (next.vendorSpaceId === null) {
      if (!mayOwnFor(scope, null)) throw new HttpError(422, 'Choose which of your vendors this activity is for.', CODES.INVALID);
    } else if (!mayOwnFor(scope, next.vendorSpaceId) || !(await activityRepository.findOwnerSpace(tx, scope.tenantId, next.vendorSpaceId))) {
      throw new HttpError(404, 'Vendor space not found');
    }
  }
  if (next.linkedEventId !== (before?.linkedEventId ?? null)) {
    if (before?.linkedEventId && !reachesEvent(scope, before.linkedEventId)) {
      throw new HttpError(403, "You can't change which event this activity is for.", CODES.NOT_ALLOWED);
    }
    if (
      next.linkedEventId !== null &&
      (!reachesEvent(scope, next.linkedEventId) || !(await activityRepository.findLinkableEvent(tx, scope.tenantId, next.linkedEventId)))
    ) {
      throw new HttpError(404, 'Event not found');
    }
  }
};

type Audit = (action: ActivityAuditAction, before: unknown, after: unknown) => Promise<void>;

// One change to one activity: found as the caller sees it, under its lock.
// Returns it as it is afterwards, or null when the change took it out of
// the caller's sight (they left it, or unlinked it from their event).
const change = async (
  id: string,
  actor: ActivityActor,
  apply: (tx: Prisma.TransactionClient, row: ActivityDetailRow, scope: ActivityScope, audit: Audit) => Promise<void>,
  { includeArchived = false }: { includeArchived?: boolean } = {}
): Promise<ActivityDetail | null> => {
  const caller = await resolveCaller(actor);
  const { scope } = caller;
  await activityRepository.withLock(id, async (tx) => {
    const row = await activityRepository.findOne(id, visibleActivitiesWhere(scope, includeArchived), tx);
    if (!row) throw notFound();
    await apply(tx, row, scope, (action, before, after) =>
      recordActivityChange(tx, { tenantId: scope.tenantId, activityId: id, actorUserId: actor.userId, action, before, after })
    );
  });
  const after = await activityRepository.findOne(id, visibleActivitiesWhere(scope));
  return after ? detailView(caller, after) : null;
};

export const activityService = {
  // GET /api/calendar?from&to
  getCalendar: async (actor: ActivityActor, query: { from?: unknown; to?: unknown }): Promise<CalendarActivity[]> => {
    const caller = await resolveCaller(actor);
    const { from, to } = parseCalendarRange(query.from, query.to, ACTIVITY_CALENDAR_MAX_RANGE_DAYS);
    const rows = await activityRepository.findInRange(visibleActivitiesWhere(caller.scope), from, to);
    const [first, last] = [dateOnly(from), dateOnly(to)];

    return rows
      .map((row): CalendarActivity => {
        const view = baseView(caller, row);
        const { canManage, canEdit } = activityPermissions(caller.scope, row, { isMember: false, hasMoneyAccess: false });
        return { ...view, days: view.days.filter((day) => day.date >= first && day.date <= last), canManage, canEdit };
      })
      .sort((a, b) => {
        const [x, y] = [a.days[0]!, b.days[0]!];
        // All-day first on its date, then by start time.
        return (
          x.date.localeCompare(y.date) ||
          (x.startTime ?? '').localeCompare(y.startTime ?? '') ||
          a.title.localeCompare(b.title) ||
          a.id.localeCompare(b.id)
        );
      });
  },

  // GET /api/activities/:id
  getDetail: async (id: string, actor: ActivityActor): Promise<ActivityDetail> => {
    const caller = await resolveCaller(actor);
    const row = await activityRepository.findOne(id, visibleActivitiesWhere(caller.scope));
    if (!row) throw notFound();
    return detailView(caller, row);
  },

  // POST /api/activities
  create: async (actor: ActivityActor, body: unknown): Promise<ActivityDetail> => {
    const caller = await resolveCaller(actor);
    const { scope } = caller;
    const input = readActivityInput(body);
    const { title, days } = requireTitleAndDays(input);
    const fields: ActivityFields = {
      title,
      description: input.description ?? null,
      location: input.location ?? null,
      color: input.color ?? null,
      vendorSpaceId: input.vendorSpaceId ?? null,
      linkedEventId: input.linkedEventId ?? null,
    };
    const { id } = await activityRepository.inTransaction(async (tx) => {
      await assertPlacement(tx, scope, fields, null);
      const created = await activityRepository.create(tx, scope.tenantId, actor.userId, fields, days);
      await recordActivityChange(tx, {
        tenantId: scope.tenantId,
        activityId: created.id,
        actorUserId: actor.userId,
        action: 'CREATED',
        before: null,
        after: { ...fields, days: days.map(dayRecord) },
      });
      return created;
    });
    return activityService.getDetail(id, actor);
  },

  // PUT /api/activities/:id: what is sent changes, the rest stays; days are
  // the whole list.
  update: (id: string, actor: ActivityActor, body: unknown) =>
    change(id, actor, async (tx, row, scope, audit) => {
      requireEdit(scope, row);
      const { days, ...sent } = readActivityInput(body);
      const before = fieldsOf(row);
      const fields: ActivityFields = { ...before, ...sent };
      await assertPlacement(tx, scope, fields, before);

      const recordBefore = { ...before, days: row.days.map(dayRecord) };
      const recordAfter = { ...fields, days: (days ?? row.days).map(dayRecord) };
      if (JSON.stringify(recordBefore) === JSON.stringify(recordAfter)) return;
      const daysChanged = JSON.stringify(recordBefore.days) !== JSON.stringify(recordAfter.days);
      await activityRepository.update(tx, id, actor.userId, fields, daysChanged && days ? days : null);
      await audit('UPDATED', recordBefore, recordAfter);
    }),

  // PUT /api/activities/:id/status { status }
  setStatus: (id: string, actor: ActivityActor, body: unknown) =>
    change(id, actor, async (tx, row, scope, audit) => {
      requireEdit(scope, row);
      const status = readStatus(readBody(body)['status']);
      if (status === row.status) return;
      await activityRepository.set(tx, id, actor.userId, { status });
      await audit('STATUS_CHANGED', { status: row.status }, { status });
    }),

  // DELETE /api/activities/:id (soft) and POST .../restore
  archive: (id: string, actor: ActivityActor) =>
    change(id, actor, async (tx, row, scope, audit) => {
      requireEdit(scope, row);
      await activityRepository.set(tx, id, actor.userId, { isArchived: true });
      await audit('DELETED', { isArchived: false }, { isArchived: true });
    }),

  restore: (id: string, actor: ActivityActor) =>
    change(
      id,
      actor,
      async (tx, row, scope, audit) => {
        requireEdit(scope, row);
        if (!row.isArchived) return;
        await activityRepository.set(tx, id, actor.userId, { isArchived: false });
        await audit('RESTORED', { isArchived: true }, { isArchived: false });
      },
      { includeArchived: true }
    ),

  // GET /api/activities/:id/member-options: whom this caller could add
  // (addablePeopleWhere), by name and role, never an email.
  getMemberOptions: async (id: string, actor: ActivityActor) => {
    const { scope } = await resolveCaller(actor);
    const row = await activityRepository.findOne(id, visibleActivitiesWhere(scope));
    if (!row) throw notFound();
    requireManage(scope, row);
    const on = new Set(row.members.map((m) => m.userId));
    return (await activityRepository.findActiveUsers(scope.tenantId, addablePeopleWhere(scope)))
      .filter((user) => !on.has(user.id))
      .map((user) => ({ userId: user.id, name: user.username, role: user.role }));
  },

  // POST /api/activities/:id/members { userId, roleNote? }: only someone in
  // the caller's own options; anyone else is a 404, as if not there.
  addMember: (id: string, actor: ActivityActor, body: unknown) =>
    change(id, actor, async (tx, row, scope, audit) => {
      requireManage(scope, row);
      const input = readBody(body);
      const roleNote = readRoleNote(input['roleNote']);
      const user =
        typeof input['userId'] === 'string'
          ? await activityRepository.findActiveUser(tx, scope.tenantId, input['userId'], addablePeopleWhere(scope))
          : null;
      if (!user) throw new HttpError(404, 'Team member not found');
      if (row.members.some((m) => m.userId === user.id)) {
        throw new HttpError(409, 'They are already on this activity.', CODES.MEMBER_EXISTS);
      }
      await activityRepository.addMember(tx, id, user.id, roleNote, actor.userId);
      await audit('MEMBER_ADDED', null, { userId: user.id, roleNote });
    }),

  // PUT /api/activities/:id/members/:userId { roleNote }
  updateMember: (id: string, userId: string, actor: ActivityActor, body: unknown) =>
    change(id, actor, async (tx, row, scope, audit) => {
      requireManage(scope, row);
      const member = row.members.find((m) => m.userId === userId);
      if (!member) throw new HttpError(404, 'Team member not found');
      const roleNote = readRoleNote(readBody(body)['roleNote']);
      if (roleNote === member.roleNote) return;
      await activityRepository.setMemberNote(tx, id, userId, roleNote);
      await audit('MEMBER_UPDATED', { userId, roleNote: member.roleNote }, { userId, roleNote });
    }),

  // DELETE /api/activities/:id/members/:userId: by whoever manages it, or
  // the member themselves.
  removeMember: (id: string, userId: string, actor: ActivityActor) =>
    change(id, actor, async (tx, row, scope, audit) => {
      if (userId !== actor.userId) requireManage(scope, row);
      const member = row.members.find((m) => m.userId === userId);
      if (!member) throw new HttpError(404, 'Team member not found');
      await activityRepository.removeMember(tx, id, userId);
      await audit('MEMBER_REMOVED', { userId, roleNote: member.roleNote }, null);
    }),

  // PUT and DELETE /api/activities/:id/money-access/:userId: a tenant admin
  // lets an event admin who manages the activity see its money (Round 4), or
  // takes that back.
  grantMoneyAccess: (id: string, userId: string, actor: ActivityActor) =>
    change(id, actor, async (tx, row, scope, audit) => {
      requireMoneyGranter(scope, row);
      const user = await activityRepository.findActiveUser(tx, scope.tenantId, userId, addablePeopleWhere(scope));
      if (!user) throw new HttpError(404, 'Team member not found');
      const theirs: ActivityScope = {
        tenantId: scope.tenantId,
        userId,
        admin: { kind: 'EVENTS', eventIds: eventIdsFilter(await eventAssignmentLock.resolveForUser(userId, user.role)) },
        money: 'WHEN_GRANTED',
      };
      if (user.role !== 'EVENT_ADMIN' || !permissionsOf(theirs, row).canManage) {
        throw new HttpError(422, 'Only an event admin who manages this activity can be given access to its money.', CODES.MONEY_ACCESS_NOT_ELIGIBLE);
      }
      if (row.moneyAccess.some((m) => m.userId === userId)) return;
      await activityRepository.grantMoneyAccess(tx, id, userId, actor.userId);
      await audit('MONEY_ACCESS_GRANTED', null, { userId });
    }),

  removeMoneyAccess: (id: string, userId: string, actor: ActivityActor) =>
    change(id, actor, async (tx, row, scope, audit) => {
      requireMoneyGranter(scope, row);
      if (!row.moneyAccess.some((m) => m.userId === userId)) return;
      await activityRepository.removeMoneyAccess(tx, id, userId);
      await audit('MONEY_ACCESS_REMOVED', { userId }, null);
    }),
};

const requireMoneyGranter = (scope: ActivityScope, row: ActivityDetailRow): void => {
  if (!permissionsOf(scope, row).canGrantMoneyAccess) {
    throw new HttpError(403, "Only your organisation's admins can choose who sees an activity's money.", CODES.NOT_ALLOWED);
  }
};
