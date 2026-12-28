import { PlatformRole } from '@prisma/client';
import { requireRole } from '../../shared/middleware/role.middleware.js';
import { resolveEventScope } from '../event/event.service.js';
import { eventAssignmentLock, eventIdsFilter } from '../event-assignment/event-assignment-lock.util.js';
import { vendorRepository } from '../vendor/vendor.repository.js';
import { type ActivityScope } from '../activity/activity-access.util.js';

// ─────────────────────────────────────────
//  WHO SEES WHAT ON THE CALENDAR (Ticket 23; EG-84; Levy) — decided here
//  and only here, by role. The route's guard (requireCalendarRole) and the
//  read (resolveCalendarScope) both come from this file, so a role is never
//  let in by one and forgotten by the other.
//
//  Every role uses the Calendar, under the organisation's plan setting
//  eventCalendarEnabled (event-calendar.service.ts checks it first, for
//  every role alike).
//
//  - SUPER_ADMIN, TENANT_ADMIN, EVENT_ADMIN: the events list's scope
//    (resolveEventScope: the organisation, then the assignment lock, so a
//    locked event admin sees only their assigned events). A super admin
//    sees their own organisation's calendar only.
//  - EVENT_VENDOR: no events. A vendor admin isn't assigned to events, so
//    GET /api/events/calendar is empty for them (200 with []), never a 403.
//    Decided here by role, not left to the events list's scope (which gives
//    them no events either: event-access.util.ts).
//
//  Activities (EG-84), `activities`: which ones the caller is an admin of,
//  and whose money they see (Round 4).
//  - SUPER_ADMIN, TENANT_ADMIN: every activity of the organisation, and its
//    money.
//  - EVENT_ADMIN: their events' activities and those linked to them (the
//    same scope as the events). Money only where a tenant admin gave them
//    access.
//  - EVENT_VENDOR: the activities their vendors own (the vendor admin rule:
//    linked to the space, in their own organisation, not archived), and
//    their money.
//  What anyone sees besides (what they created or were added to), and what
//  each may change, is activity-access.util.ts, by this scope.
//
//  A role added to PlatformRole fails to compile below until it is given
//  both.
// ─────────────────────────────────────────

export const CALENDAR_ROLES: readonly PlatformRole[] = [
  PlatformRole.SUPER_ADMIN,
  PlatformRole.TENANT_ADMIN,
  PlatformRole.EVENT_ADMIN,
  PlatformRole.EVENT_VENDOR,
];

export const requireCalendarRole = requireRole(...CALENDAR_ROLES);

// The events a caller sees on the Calendar: none, or the organisation's
// (tenantId), held to eventIds when present (the assignment lock).
export type CalendarEventScope =
  | { kind: 'NONE' }
  | { kind: 'EVENTS'; tenantId: string; eventIds: string[] | undefined };

export interface CalendarScope {
  events: CalendarEventScope;
  activities: ActivityScope;
}

// tenantId is the caller's own organisation (the service refuses a caller
// without one before this is asked); userId, the caller.
export const resolveCalendarScope = async (role: PlatformRole, tenantId: string, userId: string): Promise<CalendarScope> => {
  switch (role) {
    case PlatformRole.SUPER_ADMIN:
    case PlatformRole.TENANT_ADMIN: {
      const scope = await resolveEventScope(role, tenantId);
      return {
        events: { kind: 'EVENTS', tenantId: scope.tenantId ?? tenantId, eventIds: scope.eventIds },
        activities: { tenantId, userId, admin: { kind: 'ALL' }, money: 'ADMIN' },
      };
    }
    case PlatformRole.EVENT_ADMIN: {
      const scope = await resolveEventScope(role, tenantId);
      return {
        events: { kind: 'EVENTS', tenantId: scope.tenantId ?? tenantId, eventIds: scope.eventIds },
        activities: { tenantId, userId, admin: { kind: 'EVENTS', eventIds: scope.eventIds }, money: 'WHEN_GRANTED' },
      };
    }
    case PlatformRole.EVENT_VENDOR:
      return {
        events: { kind: 'NONE' },
        activities: {
          tenantId,
          userId,
          admin: { kind: 'VENDORS', vendorSpaceIds: await vendorRepository.findSpaceIdsForVendorAdmin({ id: userId, tenantId }) },
          money: 'ADMIN',
        },
      };
    default: {
      // Fails closed: a role this file doesn't know sees nothing of the
      // organisation's.
      const unknown: never = role;
      void unknown;
      return { events: { kind: 'NONE' }, activities: { tenantId, userId, admin: { kind: 'NONE' }, money: 'NONE' } };
    }
  }
};

// The activities scope of someone OTHER than the caller (may they be given a
// to-do, or access to money?). resolveCalendarScope reads the event
// assignments of whoever is signed in to this request, whatever userId it is
// given, so an event admin's are read here by who they are.
export const resolveActivityScopeOf = async (user: { id: string; role: PlatformRole }, tenantId: string): Promise<ActivityScope> =>
  user.role === PlatformRole.EVENT_ADMIN
    ? {
        tenantId,
        userId: user.id,
        admin: { kind: 'EVENTS', eventIds: eventIdsFilter(await eventAssignmentLock.resolveForUser(user.id, user.role)) },
        money: 'WHEN_GRANTED',
      }
    : (await resolveCalendarScope(user.role, tenantId, user.id)).activities;
