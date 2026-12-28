import { type ActivityKind, type Prisma } from '@prisma/client';
import { type ActivityPermissions } from './activity.types.js';

// ─────────────────────────────────────────
//  WHO SEES AND WHO MANAGES AN ACTIVITY (EG-84; Levy)
//
//  A caller's ActivityScope is decided by role in ONE place,
//  event-calendar-access.util.ts (resolveCalendarScope). This file is the
//  rule applied to it, for the feed, the detail and every write alike, and
//  never looks at a role.
//
//  Sees: its admins (below); whoever created it, if CUSTOM; whoever was
//  added to it.
//  Manages: its admins; whoever created it, if CUSTOM. A member only sees
//  it (and may take themselves off, and tick the to-dos given to them).
//
//  Its admins: tenant admins, every activity; event admins, the activities
//  of their events, and those linked to them; vendor admins, those their
//  vendors own.
//
//  "Created" never counts for an EVENT activity: the system made it, and
//  an event admin locked to other events must not see an event again
//  because they once created it.
// ─────────────────────────────────────────

export type ActivityAdminScope =
  | { kind: 'ALL' }
  // Held to eventIds when present (the assignment lock).
  | { kind: 'EVENTS'; eventIds: string[] | undefined }
  | { kind: 'VENDORS'; vendorSpaceIds: string[] }
  | { kind: 'NONE' };

// Who sees, and changes, an activity's money (Round 4). ADMIN: the activities they are an
// admin of. WHEN_GRANTED: those they manage and a tenant admin has given
// them access to (ActivityMoneyAccess).
export type ActivityMoneyRule = 'ADMIN' | 'WHEN_GRANTED' | 'NONE';

export interface ActivityScope {
  tenantId: string;
  userId: string;
  admin: ActivityAdminScope;
  money: ActivityMoneyRule;
}

export interface AccessibleActivity {
  kind: ActivityKind;
  eventId: string | null;
  linkedEventId: string | null;
  vendorSpaceId: string | null;
  createdByUserId: string;
}

const adminWhere = (admin: Exclude<ActivityAdminScope, { kind: 'ALL' }>): Prisma.ActivityWhereInput[] => {
  switch (admin.kind) {
    case 'EVENTS': {
      const event = admin.eventIds ? { in: admin.eventIds } : { not: null };
      return [{ eventId: event }, { linkedEventId: event }];
    }
    case 'VENDORS':
      return [{ vendorSpaceId: { in: admin.vendorSpaceIds } }];
    case 'NONE':
      return [];
  }
};

const activitiesWhere = (scope: ActivityScope, includeArchived: boolean, orElse: Prisma.ActivityWhereInput[]): Prisma.ActivityWhereInput => ({
  tenantId: scope.tenantId,
  ...(includeArchived ? {} : { isArchived: false }),
  // ALL adds no OR: Prisma drops an empty {} inside one, so "everything"
  // can't be said there.
  ...(scope.admin.kind !== 'ALL' && {
    OR: [...adminWhere(scope.admin), { kind: 'CUSTOM' as const, createdByUserId: scope.userId }, ...orElse],
  }),
});

// Every activity the caller sees, deleted ones left out unless asked for.
export const visibleActivitiesWhere = (scope: ActivityScope, includeArchived = false): Prisma.ActivityWhereInput =>
  activitiesWhere(scope, includeArchived, [{ members: { some: { userId: scope.userId } } }]);

// Every activity the caller manages: canManage, as a filter.
export const managedActivitiesWhere = (scope: ActivityScope): Prisma.ActivityWhereInput => activitiesWhere(scope, false, []);

// The activities whose money the caller sees: canSeeMoney (activityPermissions
// below) as a query, for a read across activities. The two are one rule, held
// together by activity-budget-access.test.ts.
export const moneyActivitiesWhere = (scope: ActivityScope): Prisma.ActivityWhereInput => {
  const live = { tenantId: scope.tenantId, isArchived: false };
  const admin = scope.admin.kind === 'ALL' ? null : adminWhere(scope.admin);
  switch (scope.money) {
    case 'ADMIN':
      return { ...live, ...(admin && { OR: admin }) };
    case 'WHEN_GRANTED':
      return {
        ...live,
        moneyAccess: { some: { userId: scope.userId } },
        ...(admin && { OR: [...admin, { kind: 'CUSTOM' as const, createdByUserId: scope.userId }] }),
      };
    case 'NONE':
      return { ...live, id: { in: [] } };
  }
};

// The vendors the caller may name on a budget entry: what the options list
// and the save both ask. An event admin may name any (they discover them
// all); a vendor admin only their own.
export const payableSpacesWhere = (scope: ActivityScope): Prisma.VendorSpaceWhereInput => ({
  tenantId: scope.tenantId,
  isArchived: false,
  ...(scope.admin.kind === 'VENDORS' && { id: { in: scope.admin.vendorSpaceIds } }),
  ...(scope.admin.kind === 'NONE' && { id: { in: [] } }),
});

// The events that are the caller's; undefined: every one.
const reachedEventIds = (scope: ActivityScope): string[] | undefined => {
  switch (scope.admin.kind) {
    case 'ALL':
      return undefined;
    case 'EVENTS':
      return scope.admin.eventIds;
    case 'VENDORS':
    case 'NONE':
      return [];
  }
};

// Whether an event is one of the caller's: may be opened, and unlinked.
export const reachesEvent = (scope: ActivityScope, eventId: string): boolean => {
  const ids = reachedEventIds(scope);
  return !ids || ids.includes(eventId);
};

// The events the caller may link an activity to: what the options list and
// the save both ask.
export const linkableEventsWhere = (scope: ActivityScope): Prisma.EventWhereInput => {
  const ids = reachedEventIds(scope);
  return { tenantId: scope.tenantId, isArchived: false, ...(ids && { id: { in: ids } }) };
};

// Whom the caller may own an activity for; vendorSpaceIds undefined: any
// vendor. A vendor admin only their own vendors; an event admin, who only
// discovers vendors, only the organisation.
const ownerReach = (scope: ActivityScope): { organisation: boolean; vendorSpaceIds: string[] | undefined } => {
  switch (scope.admin.kind) {
    case 'ALL':
      return { organisation: true, vendorSpaceIds: undefined };
    case 'EVENTS':
      return { organisation: true, vendorSpaceIds: [] };
    case 'VENDORS':
      return { organisation: false, vendorSpaceIds: scope.admin.vendorSpaceIds };
    case 'NONE':
      return { organisation: false, vendorSpaceIds: [] };
  }
};

// Whether an activity of this owner's (null: the organisation) is the
// caller's to give or take.
export const mayOwnFor = (scope: ActivityScope, vendorSpaceId: string | null): boolean => {
  const { organisation, vendorSpaceIds } = ownerReach(scope);
  return vendorSpaceId === null ? organisation : !vendorSpaceIds || vendorSpaceIds.includes(vendorSpaceId);
};

// The vendors the caller may make an activity for: what the options list and
// the save both ask.
export const ownableSpacesWhere = (scope: ActivityScope): Prisma.VendorSpaceWhereInput => {
  const { vendorSpaceIds } = ownerReach(scope);
  return { tenantId: scope.tenantId, isArchived: false, ...(vendorSpaceIds && { id: { in: vendorSpaceIds } }) };
};

// Whom the caller may add to an activity (Levy, 28 Dec): what the options
// list and the add itself both ask, so nobody outside the list can be added.
//  - tenant admins: everyone in the organisation;
//  - event admins: its tenant admins and event admins, and the vendor
//    admins of vendors with an activity linked to one of their events;
//  - vendor admins: its tenant admins, and their own vendors' people.
// Within the organisation and able to sign in: activity.repository.ts.
export const addablePeopleWhere = (scope: ActivityScope): Prisma.UserWhereInput => {
  const vendorPeople = (vendorSpace: Prisma.VendorSpaceWhereInput): Prisma.UserWhereInput => ({
    role: 'EVENT_VENDOR',
    vendorSpaceUsers: { some: { vendorSpace: { tenantId: scope.tenantId, isArchived: false, ...vendorSpace } } },
  });
  switch (scope.admin.kind) {
    case 'ALL':
      return {};
    case 'EVENTS':
      return {
        OR: [
          { role: { in: ['TENANT_ADMIN', 'EVENT_ADMIN'] } },
          vendorPeople({
            activities: { some: { isArchived: false, linkedEventId: scope.admin.eventIds ? { in: scope.admin.eventIds } : { not: null } } },
          }),
        ],
      };
    case 'VENDORS':
      return { OR: [{ role: 'TENANT_ADMIN' }, vendorPeople({ id: { in: scope.admin.vendorSpaceIds } })] };
    case 'NONE':
      return { id: { in: [] } };
  }
};

// Whom the caller may choose from when giving out a to-do: whom they may add,
// and those they already see on it (`known`: its members), and themselves.
// Each must also see the activity (seesActivity, for that person's scope).
export const assignablePeopleWhere = (scope: ActivityScope, known: string[]): Prisma.UserWhereInput => {
  const addable = addablePeopleWhere(scope);
  // Everyone is an empty {}, which Prisma would drop from the OR.
  return scope.admin.kind === 'ALL' ? addable : { OR: [addable, { id: { in: [...known, scope.userId] } }] };
};

const isAdminOf = (scope: ActivityScope, activity: AccessibleActivity): boolean => {
  switch (scope.admin.kind) {
    case 'ALL':
      return true;
    case 'EVENTS': {
      const eventId = activity.eventId ?? activity.linkedEventId;
      return eventId !== null && reachesEvent(scope, eventId);
    }
    case 'VENDORS':
      return activity.vendorSpaceId !== null && scope.admin.vendorSpaceIds.includes(activity.vendorSpaceId);
    case 'NONE':
      return false;
  }
};

const managesActivity = (scope: ActivityScope, activity: AccessibleActivity): boolean =>
  isAdminOf(scope, activity) || (activity.kind === 'CUSTOM' && activity.createdByUserId === scope.userId);

// visibleActivitiesWhere, for one activity already read.
export const seesActivity = (scope: ActivityScope, activity: AccessibleActivity, isMember: boolean): boolean =>
  isMember || managesActivity(scope, activity);

export const activityPermissions = (
  scope: ActivityScope,
  activity: AccessibleActivity,
  { isMember, hasMoneyAccess }: { isMember: boolean; hasMoneyAccess: boolean }
): ActivityPermissions => {
  const isAdmin = isAdminOf(scope, activity);
  const canManage = managesActivity(scope, activity);
  return {
    canManage,
    canEdit: canManage && activity.kind === 'CUSTOM',
    canManageMembers: canManage,
    canManageTodos: canManage,
    canLeave: isMember,
    canGrantMoneyAccess: scope.admin.kind === 'ALL',
    canSeeMoney: (scope.money === 'ADMIN' && isAdmin) || (scope.money === 'WHEN_GRANTED' && canManage && hasMoneyAccess),
  };
};
