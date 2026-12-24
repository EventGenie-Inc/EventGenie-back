import { PlatformRole } from '@prisma/client';

// ─────────────────────────────────────────
//  WHO MAY REACH AN ORGANISATION'S EVENTS (Ticket 23; Levy, 24 Dec)
//
//  Super admins, tenant admins and event admins. Never a vendor admin
//  (EVENT_VENDOR): they aren't assigned to events, so they don't list or
//  open the organisation's events or anything under them.
//
//  Read in two layers, both from here:
//  - the routes: requireEventAdmin and requireEventAdminHidden
//    (role.middleware.ts), on every event route and sub-route, give anyone
//    else the standard 403 (the hidden one, the global 404); GET
//    /api/events is the one exception, an empty list for a vendor admin;
//    GET /api/vendors/nearby?eventId refuses them with the standard 403;
//  - the data: event.service.ts's resolveEventScope gives anyone else no
//    events, so every event lookup and list behind it fails closed too.
//
//  The Calendar has its own file (event-calendar-access.util.ts); public
//  event pages and guest-facing routes don't sign in and never read this.
// ─────────────────────────────────────────
export const EVENT_ACCESS_ROLES: readonly PlatformRole[] = [
  PlatformRole.SUPER_ADMIN,
  PlatformRole.TENANT_ADMIN,
  PlatformRole.EVENT_ADMIN,
];

export const canAccessEvents = (role: PlatformRole | string | undefined): boolean =>
  (EVENT_ACCESS_ROLES as readonly string[]).includes(role as string);
