import { PlatformRole } from '@prisma/client';
import { requireRole } from '../../shared/middleware/role.middleware.js';
import { resolveEventScope } from '../event/event.service.js';

// ─────────────────────────────────────────
//  WHO SEES WHAT ON THE CALENDAR (Ticket 23; Levy, 24 Dec) — decided here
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
//    the Calendar is empty for them (200 with []), never a 403. Decided
//    here by role, not left to the events list's scope (which, since the
//    same round, gives them no events either: event-access.util.ts).
//
//  Ticket 24 (activities: calendar, to-do lists and budgets) extends this:
//  a scope grows a kind per thing the Calendar shows, each decided by role
//  here. A role added to PlatformRole fails to compile below until it is
//  given a scope.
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
}

// tenantId is the caller's own organisation (the service refuses a caller
// without one before this is asked).
export const resolveCalendarScope = async (role: PlatformRole, tenantId: string): Promise<CalendarScope> => {
  switch (role) {
    case PlatformRole.SUPER_ADMIN:
    case PlatformRole.TENANT_ADMIN:
    case PlatformRole.EVENT_ADMIN: {
      const scope = await resolveEventScope(role, tenantId);
      return { events: { kind: 'EVENTS', tenantId: scope.tenantId ?? tenantId, eventIds: scope.eventIds } };
    }
    case PlatformRole.EVENT_VENDOR:
      return { events: { kind: 'NONE' } };
    default: {
      // Fails closed: a role this file doesn't know sees nothing.
      const unknown: never = role;
      void unknown;
      return { events: { kind: 'NONE' } };
    }
  }
};
