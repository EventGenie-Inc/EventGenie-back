# Ticket 23, back office foundations: Round 1 (backend)

## Ticket and round

Ticket 23: back office foundations. Round 1, backend: event admins only
discover vendors; vendor admins can use the Calendar; and (added after
review, same round) vendor admins reach no event at all. The foundation for
ticket 24 (activities: calendar, to-do lists and budgets).

## Branch

`feat/ticket-23-foundations`, from `dev` (79a9840, up to date with
`origin/dev`; ticket 21 Rounds 1 and 2 merged).

## Status

Done. Levy approved the first part (2026-12-24) with every decision
confirmed, and asked for two additions on the same branch: close the vendor
admin events gap now, and fix the test typecheck error. Both done; then
committed on `feat/ticket-23-foundations` and merged into `dev` (the merge
commit is in Levy's report).

## Brief

As given (2026-12-24), in short.

**Decided by Levy (24 Dec):**
- Event admins (`EVENT_ADMIN`), under Vendors, can only discover: browse,
  nearby, discover profiles and the category list. They can't list the
  organisation's own vendors, open their management views, or create, edit,
  archive, restore or manage vendors, services, products, pictures, pages or
  vendor admins.
- Vendor admins (`EVENT_VENDOR`) can use the Calendar, under the same plan
  setting (`eventCalendarEnabled`) as event admins. Until activities exist
  (ticket 24), it shows what they're allowed to see, which may be nothing.
- The foundation for ticket 24: keep the Calendar's access rules in one
  place so ticket 24 can extend them.

**Audit first** (report, then stop if anything doesn't fit): (1) every
`/api/vendors` route (and the related upload, page and vendor-admin routes)
with the roles allowed today, discovery or management; (2) the Calendar's
routes, guard and data rules; (3) what a vendor admin would see on the
Calendar under today's rules, and whether anything could leak.

**Build:** (4) refuse every vendor management route to event admins with
the standard 403, in one shared role check, discovery (with the Event Pass
Nearby exception) unchanged, and no change for tenant admins, vendor admins
or super admins; (5) the Calendar for `EVENT_VENDOR` under
`eventCalendarEnabled`, no events unless an existing rule rightly gives them
some, an empty result and not a 403, "who sees what" in one function keyed
by role; (6) expose on `/me` whatever the frontend needs for its menu if it
can't already tell from the role. Tests revert-and-fail; full suite on mains
power, kept awake; `npm run db:check-drift`; a test `.env` with no real keys.
Don't commit.

**Addition (2026-12-24, after Levy's approval):**
1. Close the vendor admin events gap now, not in ticket 24. Vendor admins
   must not list or open the organisation's events or anything under them:
   `GET /api/events` an empty list; `GET /api/events/:id` and every event
   sub-route (guests, invites, check-in, schedule, documents, Memory Hub
   management, registrations, reports, exports, ticket sales management,
   any other) the standard 403. Audit every event route first and report
   which vendor admins could reach. The rule in one shared place like
   `requireVendorManagement`. Public event pages and guest-facing routes
   unaffected. Tests: every event route refused for vendor admins; tenant
   admins and event admins unchanged (revert-and-fail).
2. Fix the test typecheck error at `tests/public-api/api-keys.test.ts:174`.
Re-run the related suites and the full suite, `npm run db:check-drift`,
update the changelog, then commit, push and merge into dev.

## Audit summary

### 1. The vendor routes and who may call them today (before this round)

Every `/api/vendors` route is behind `authenticate` and
`requireFeature('vendors')` (`router.use`), then
`router.param('vendorSpaceId', requireVendorSpaceAccess)` holds an
`EVENT_VENDOR` to a space they're linked to in their own organisation (404
otherwise). The guards: `requireEventAdminOrVendor` = SUPER_ADMIN,
TENANT_ADMIN, EVENT_ADMIN, EVENT_VENDOR; `requireTenantAdmin` = SUPER_ADMIN,
TENANT_ADMIN; `requireVendorSpaceOwner` = SUPER_ADMIN, TENANT_ADMIN of the
space's organisation, EVENT_VENDOR linked to it (anyone else 403).

| Route | Kind | Guard | Event admin before |
|---|---|---|---|
| `GET /api/vendors/categories` | discovery | `requireEventAdminOrVendor` | allowed |
| `GET /api/vendors/browse` | discovery | `requireEventAdminOrVendor` | allowed |
| `GET /api/vendors/nearby` (coordinates, or `eventId` with the Event Pass exception) | discovery | `requireEventAdminOrVendor` | allowed |
| `GET /api/vendors/discover/:id` | discovery | `requireEventAdminOrVendor` | allowed |
| `GET /api/vendors` (the organisation's own spaces, `?state`) | management | `requireEventAdminOrVendor` | **allowed** |
| `GET /api/vendors/mine` | management (a vendor admin's chooser) | none (any signed-in user) | **allowed** (always `[]`) |
| `GET /api/vendors/:id` | management | `requireEventAdminOrVendor` | **allowed** |
| `GET /:vendorSpaceId/services`, `GET …/services/:id` | management | `requireEventAdminOrVendor` | **allowed** |
| `GET …/services/:serviceId/products`, `GET …/products/:id` | management | `requireEventAdminOrVendor` | **allowed** |
| `POST /api/vendors` | management | `requireTenantAdmin` | 403 |
| `PUT /api/vendors/:id`, `DELETE /api/vendors/:id` | management | `requireVendorSpaceOwner` | 403 |
| `GET`/`POST /:vendorSpaceId/users`, `DELETE …/users/:userId` | management (vendor admins) | `requireTenantAdmin` | 403 |
| `GET`/`PUT /:vendorSpaceId/page`, `GET …/page/slug-check` | management (Ticket 21) | `requireFeature('publicWebsite')`, `requireVendorSpaceOwner` | 403 |
| `POST`/`PUT`/`DELETE` services, `POST …/services/:id/reactivate` | management | `requireVendorSpaceOwner` | 403 |
| `POST`/`PUT`/`DELETE` products, `POST …/products/:id/reactivate` | management | `requireVendorSpaceOwner` | 403 |

Related routes:
- **Pictures:** `POST /api/uploads/signature` with a vendor purpose
  (`VENDOR_SPACE`, `VENDOR_SERVICE`, `VENDOR_PRODUCT`) used `requireVendor`
  (SUPER_ADMIN, TENANT_ADMIN, EVENT_VENDOR): an event admin was already 403,
  and `vendor-images.service.ts` refuses them again (the same 403).
- `POST /api/storage/files/release` (`requireEventAdminOrVendor`): only the
  caller's own unsaved uploads, and an event admin can't be signed a vendor
  picture, so it isn't vendor management. Unchanged.
- `/api/admin/vendors…` (`vendor-admin.router.ts`): super admins only, the
  global 404 for everyone else. Unchanged.
- Inviting a vendor admin (`POST /api/users/invites`, role `EVENT_VENDOR`)
  and the rest of `/api/users`: tenant admins only. Unchanged.
- Public reads (`/public/v1/vendors…`, `/public/v1/vendor-pages/:slug`, the
  share host's `/v/<name>`): no sign-in, the key guard. Unchanged.

So the gap was the reads: an event admin could list the organisation's own
vendors and open a space, its services and products. Every write was already
refused (but by three different guards).

### 2. The Calendar today

- `GET /api/events/calendar?from&to`, mounted before the event router.
  Guards: `authenticate`, `requireFeature('eventCalendar')` (off: the global
  404), `requireEventAdmin` (SUPER_ADMIN, TENANT_ADMIN, EVENT_ADMIN; an
  `EVENT_VENDOR` was 403).
- `event-calendar.service.ts`: no organisation, 403
  `EVENT_CALENDAR_NO_ORGANISATION`; the organisation's plan
  (`resolveTenantPlan`, so never a pass or grant) without
  `eventCalendarEnabled`, 403 `EVENT_CALENDAR_NOT_ON_PLAN`; the range (400
  `EVENT_CALENDAR_RANGE_INVALID`, 422 `EVENT_CALENDAR_RANGE_TOO_LONG` past
  62 days).
- Who sees which events: exactly the events list's scope,
  `resolveEventScope` (the organisation, then the assignment lock): a locked
  event admin (any `EventAssignment` rows) only their assigned events, an
  unlocked one every event of the organisation; tenant admins all; a super
  admin their own organisation's calendar only. Archived events and days
  left out.

### 3. A vendor admin on today's rules — a leak if simply let in

- The assignment lock applies to `EVENT_ADMIN` only
  (`event-assignment-lock.util.ts`: "EVENT_VENDOR isn't either: vendors
  reach events only through the read-only GET routes, by tenant").
  `resolveEventScope` for an `EVENT_VENDOR` is therefore their whole
  organisation.
- So letting `EVENT_VENDOR` through the Calendar's guard alone would have
  shown a vendor admin **every event of their organisation**: names,
  statuses, dates, times, venues. That is the leak, and why the Calendar's
  scope can't just reuse `resolveEventScope` for them.
- **An existing rule already gives them events elsewhere:** `GET
  /api/events` and `GET /api/events/:id` use `requireEventAdminOrVendor`, so
  a vendor admin can already list and open every event of their
  organisation through the events API today. This round doesn't change it
  (outside the brief; see Open items). I don't think it "rightly" gives them
  Calendar events: they aren't assigned to events, and the brief decides the
  Calendar shows them what they're allowed to see. So the Calendar shows
  them none.
- No other path would add events for them: `EventAssignment` is refused for
  any role but `EVENT_ADMIN` (team.service.ts) and cleared on a role change.

Nothing in the audit conflicted with the brief, so the build went ahead.

### 4. Every event route, and which a vendor admin could reach (the addition)

Every signed-in router that reaches an event, its guests or invites
(`app.ts`), with its guard before this addition:

| Routes | Guard | Vendor admin before |
|---|---|---|
| `GET /api/events` (the list) | `requireEventAdminOrVendor` | **reached: every event of the organisation** |
| `GET /api/events/:id` (the detail, archived ones too) | `requireEventAdminOrVendor` | **reached: any event of the organisation** |
| `GET /api/vendors/nearby?eventId` | `requireEventAdminOrVendor`, then the event looked up | **reached: confirmed an event exists, searched near its venue on its plan** |
| the rest of `/api/events/:id` (share link, create, duplicate, edit, visibility, website, archive, publish, cancel) | `requireEventAdmin` | 403 |
| `POST /api/events/:id/reactivate` | `requireSuperAdmin` | 403 |
| `/full`, `/days`, `/guests` (list, add, import, template, export), `/invites` (and sends, credit quote, remind, resend), `/check-in`, `/rsvp-fields`, `/program` and its items, `/registration-emails`, `/memory-hub` (hubs and items) | `requireEventAdmin` | 403 |
| `/reminder-schedules`, `/tickets`, `/ticket-sales` (settings, hosting, refund policy, refunds and export, summary, orders, cancel), `/invitation-design`, `/registration-settings`, `/registrations`, `/announcements`, `/feedback`, `/memory-hub/download` | their feature, then `requireEventAdmin` | 403 (or the feature's 404 while off) |
| `/pass` | reads `requireEventAdmin`; purchases and reconciles `requireTenantAdmin` | 403 |
| `/documents` (the list, a document's link) | `documentFields`, then `requireEventAdminHidden` | the global 404, on purpose |
| `/api/guests`, `/api/attendance`, `/api/invites/:id/rsvp-responses`, `/api/ticket-purchases`, `/api/event-drafts`, `/api/invitation-starters`, `/api/credits` | `requireEventAdmin` | 403 |
| `/api/uploads/signature` for an event's cover or Memory Hub | `requireEventAdmin` (and the service refuses a vendor again) | 403 |
| `/api/events/calendar` | `requireCalendarRole` | 200, no events (this round) |

Not event routes, unchanged: `/api/storage/files/release` (the caller's own
unsaved uploads), `/api/geocoding`, the organisation's billing and plan
routes. Public and guest-facing routes, unchanged and not signed in:
`/api/public-events`, `/api/rsvp`, `/api/ticket-orders`, `/api/memory-hub`
(by share token), `/api/team-invites`, `/public/v1`, the share host.

So three places gave a vendor admin event data; everything else already
refused them. And underneath, `resolveEventScope` gave an `EVENT_VENDOR` the
whole organisation, so any route that let them past its guard would have
too.

## Decisions

- 2026-12-24 (Levy, the brief): event admins only discover vendors; vendor
  admins use the Calendar under `eventCalendarEnabled`; the Calendar's access
  rules in one place for ticket 24.
- 2026-12-24 (Claude, from the audit): **the vendor rule is one guard, by
  position, fail-closed.** `requireVendorManagement` (SUPER_ADMIN,
  TENANT_ADMIN, EVENT_VENDOR) is applied once with `router.use` straight
  after the four discovery routes in `vendor.router.ts`. Every route after
  it, including any added later, refuses an event admin; a new discovery
  route has to be registered above it (the comment says so, and the tests
  fail otherwise). Each route keeps its own guard after it, so tenant admins,
  vendor admins and super admins get exactly the answers they had (proved
  against `dev`'s code, see Tests). `GET /api/vendors` moved below the
  guard. It replaces `requireVendor` (the same three roles), which the
  vendor picture upload signature now uses under the new name.
- 2026-12-24 (Claude): **refused before any lookup.** The guard runs before
  `router.param`'s space lookup, so an event admin gets the same 403 for a
  real space, another organisation's or one that doesn't exist.
- 2026-12-24 (Claude): **`GET /api/vendors/mine` counts as management.** It
  is a vendor admin's space chooser and was always `[]` for an event admin;
  now it is 403 for them like the rest (see Notes for the frontend).
- 2026-12-24 (Claude): the vendors feature switch still answers first (the
  global 404 for every role while `vendors` is off), as before.
- 2026-12-24 (Claude, from audit point 3): **a vendor admin sees no events
  on the Calendar**, a 200 with `[]`. Not the events list's scope, which
  would show them the whole organisation.
- 2026-12-24 (Claude): **one file decides the Calendar's access:**
  `event-calendar-access.util.ts`. `CALENDAR_ROLES` and
  `requireCalendarRole` (the route's guard) and `resolveCalendarScope(role,
  tenantId)` (what the read uses) live together. The scope is
  `{ events: { kind: 'NONE' } | { kind: 'EVENTS', tenantId, eventIds } }`,
  an object so ticket 24 can add a key per thing the Calendar shows. The
  `switch` is exhaustive over `PlatformRole`: a new role doesn't compile
  until it is given a scope, and at run time an unknown role sees nothing.
- 2026-12-24 (Claude): **vendor admins pass every check others do**: the
  organisation (403 `EVENT_CALENDAR_NO_ORGANISATION` for a platform-level
  vendor with none), the plan (403 `EVENT_CALENDAR_NOT_ON_PLAN`) and the
  range (400, 422), before the empty answer, so the frontend gets the same
  answers for the same mistakes, and an upgrade message when the plan lacks
  it.
- 2026-12-24 (Claude): **nothing added to `/me`.** The frontend already has
  what it needs: the role (in the session's `user.role`) and the
  organisation's `planSettings.eventCalendarEnabled` on `GET
  /api/tenants/me`, which a vendor admin already reads (tested). A second,
  derived permissions block would be a second source of the same rules.

- 2026-12-24 (Levy, after approval): close the vendor admin events gap
  now; fix the test typecheck error.
- 2026-12-24 (Claude, for the addition): **one rule, two layers.**
  `src/shared/utils/event-access.util.ts` holds who may reach an
  organisation's events (`EVENT_ACCESS_ROLES`: super admins, tenant admins,
  event admins) and `canAccessEvents`. The routes: `requireEventAdmin` and
  `requireEventAdminHidden` are now built from it, so every event route and
  sub-route above refuses a vendor admin from the same list. The data:
  `resolveEventScope` gives any role outside it no events (`eventIds: []`),
  so every event lookup and list behind it (every sub-resource gates on one)
  fails closed even if a route's guard were ever loosened. A shared util,
  not the middleware file, because the event service reads it too.
- 2026-12-24 (Claude): **`GET /api/events` stays open to vendor admins and
  answers an empty list**, as the addition asks (it reads nothing for them);
  `GET /api/events/:id` moved to `requireEventAdmin` (the standard 403).
- 2026-12-24 (Claude): **`GET /api/vendors/nearby?eventId` refuses a vendor
  admin with the standard 403**, before the event is looked up. Nearby by
  coordinates, browse and the rest of discovery stay open to them.
- 2026-12-24 (Claude): **the guest documents' routes keep their hidden
  404** (`requireEventAdminHidden`, the global 404 body for any other role, by
  an earlier deliberate decision so the route's existence isn't confirmed).
  The addition lists documents among the standard 403s; I kept the 404,
  which still refuses before any lookup, rather than undo that decision
  silently. Making it the 403 for vendor admins is a one-line change if
  Levy prefers it.
- 2026-12-24 (Claude): the api-keys test's typecheck error was the test's
  own type: `makeKey` cast the response without `rateLimitPerMinute`, which
  the route does return. Added to the cast; nothing else changed.

## Changes

- `src/shared/middleware/role.middleware.ts`: `requireVendorManagement`
  (SUPER_ADMIN, TENANT_ADMIN, EVENT_VENDOR), with the rule's comment;
  `requireVendor` removed (its one user moved to the new name).
- `src/modules/vendor/vendor.router.ts`: `router.use(requireVendorManagement)`
  straight after the discovery routes, with a comment on the rule; `GET
  /api/vendors` moved below it. No route's own guard changed.
- `src/modules/upload/upload.router.ts`: a vendor picture's signature uses
  `requireVendorManagement` (the same roles as before).
- `src/modules/event-calendar/event-calendar-access.util.ts` (new):
  `CALENDAR_ROLES`, `requireCalendarRole`, `resolveCalendarScope`,
  `CalendarScope`.
- `src/modules/event-calendar/event-calendar.router.ts`: `requireCalendarRole`
  in place of `requireEventAdmin`.
- `src/modules/event-calendar/event-calendar.service.ts`: the scope from
  `resolveCalendarScope`; `NONE` returns `[]` without reading events. The
  plan and range checks are unchanged and still come first.
- **The addition:**
  - `src/shared/utils/event-access.util.ts` (new): `EVENT_ACCESS_ROLES`,
    `canAccessEvents`.
  - `src/shared/middleware/role.middleware.ts`: `requireEventAdmin` and
    `requireEventAdminHidden` from it (the same roles as before).
  - `src/modules/event/event.service.ts`: `resolveEventScope`'s third
    layer (no events outside the rule); `getAll` returns `[]` without a
    query for an empty scope.
  - `src/modules/event/event.router.ts`: `GET /:id` behind
    `requireEventAdmin`; `GET /`'s comment.
  - `src/modules/vendor/vendor.router.ts`: nearby by event refuses a
    vendor admin.
  - Comments brought up to date: `event-assignment-lock.util.ts`,
    `event-calendar-access.util.ts`.
  - `tests/public-api/api-keys.test.ts`: `makeKey`'s cast includes
    `rateLimitPerMinute`.
- `STEERING.md`: this changelog's index line; a project rule for the two
  decisions; the events calendar rule points at the new file.
- No migration, no schema change, no new environment variable.

## Tests

New files (21 tests):
- `tests/ticket-23/vendor-management-roles.test.ts` (11): every management
  route in one table (27 requests: the organisation's list, `?state=ALL`,
  `/mine`, a space, services, a service, products, a product, the page, the
  slug check, vendor admins; create a space, edit it, the page's switch,
  create and edit a service and a product, the space's and a product's
  picture signatures; link and unlink a vendor admin; archive and restore a
  product and a service; archive the space): an event admin gets the
  standard 403 body on each and nothing changes (the space, its services,
  products, links, the organisation's space count, no stored file, no audit
  entry); the same 403 for a missing space and another organisation's
  (before any lookup); a locked event admin the same; vendors off is still
  the global 404. The same table for a tenant admin and for the space's own
  vendor admin, each with the exact status they had before; a vendor admin
  on a space they aren't linked to still 404; a super admin reads and edits.
  Discovery for an event admin: categories, browse, nearby by coordinates,
  nearby by event, a discover profile; the Event Pass exception (an event
  admin of a Free organisation: 403 without a pass, 200 near the Large-pass
  event, browse still 403); tenant and vendor admins still discover.
- `tests/ticket-23/calendar-vendor-admins.test.ts` (10): a vendor admin is
  let in and gets `{ status: 'ok', data: [] }` while the organisation has
  events (which its admin sees) and another organisation has some; still
  none with an `EventAssignment` row written straight to the table, and when
  linked to vendor spaces; plan-gated (Free 403 `EVENT_CALENDAR_NOT_ON_PLAN`,
  Celebrate 200); the same range errors and the feature's 404; a
  platform-level vendor 403 `EVENT_CALENDAR_NO_ORGANISATION`; `/api/tenants/me`
  gives a vendor admin `eventCalendarEnabled` true and false. Unchanged: a
  locked event admin sees only theirs, an unlocked one and the tenant admin
  all (a vendor admin beside them none); an event admin is still
  plan-gated. And `CALENDAR_ROLES` is every `PlatformRole`, with the scope
  each gets.

- `tests/ticket-23/vendor-admin-event-access.test.ts` (9, the addition):
  every signed-in event route in one table (138 requests: every route of
  every event router, `/api/guests`, `/api/attendance`, rsvp responses,
  ticket purchases, event drafts, invitation starters, the event upload
  signatures, nearby by event): a vendor admin gets the standard 403 body on
  each (the two documents routes their hidden 404), the event and drafts and
  files unchanged; `GET /api/events` is `{ status: 'ok', data: [] }` for
  every state; the same 403 for an event that doesn't exist; still none
  with an assignment row written straight to the table; the scope itself
  gives them `eventIds: []`; discovery by coordinates still works for them.
  Unchanged: a tenant admin and an event admin list and open the event and
  its days, guests, invites and RSVP fields; a locked event admin sees only
  theirs; and the same table (less the three event draft writes, which would
  make a draft), sent by each with an event that
  doesn't exist, never gets the role's 403 except where the route's own
  guard always refused them (`reactivate`: super admins; the pass's
  purchases: tenant admins).

**Revert-and-fail.**
- The whole source change reverted (`dev`'s five files, the new tests
  kept): the 3 event-admin refusal tests fail (`GET /api/vendors` was 200, a
  missing space 404, not 403); the 8 others pass, which proves the tenant
  admin, vendor admin and super admin answers and discovery are unchanged.
  (The Calendar file can't load without the new access file.)
- Ten mutations of the new code, each run against its test file; every one
  caught:

| Mutation | Result |
|---|---|
| M1 Calendar guard back to event admins only | 7 of 10 fail |
| M2 vendor admin given the events list's scope (the leak) | 5 of 10 fail |
| M3 vendor admin skips the plan check | 2 of 10 fail |
| M4 event admins see no Calendar events | 3 of 10 fail |
| M5 vendor admin refused (403) instead of an empty answer | 5 of 10 fail |
| M6 the management guard lets event admins in | 3 of 11 fail |
| M7 the management guard placed above discovery | 2 of 11 fail |
| M8 the management guard removed | 3 of 11 fail |
| M9 a vendor picture's signature behind `requireEventAdmin` | 1 of 11 fails |
| M10 the management guard also refuses vendor admins | 2 of 11 fail |

  One further variant survives, as it should: the picture signature behind
  `requireEventAdminOrVendor` (event admins let past the route) still
  refuses an event admin with the same 403, because
  `vendor-images.service.ts` checks the role again. Both layers hold.
- **The addition:** with all four changes reverted (the detail's guard,
  the scope, the list's short cut, nearby), 5 of 9 fail: every vendor admin
  test; the 3 tenant admin and event admin tests pass, which proves those
  roles unchanged. Then five mutations, each caught:

| Mutation | Result |
|---|---|
| R1 the scope gives vendor admins events again (the routes still guard) | 3 of 9 fail |
| R2 `GET /api/events/:id` open to vendor admins again | 3 of 9 fail |
| R3 nearby by event open to vendor admins again | 2 of 9 fail |
| R4 `EVENT_VENDOR` added to `EVENT_ACCESS_ROLES` | 5 of 9 fail |
| R5 `EVENT_ADMIN` dropped from `EVENT_ACCESS_ROLES` | 4 of 9 fail |

- After the mutation runs, no rows were left behind (the test spaces,
  events, organisations, platform users and audit entries counted: none).

**Related suites after the addition** (`tests/ticket-23`, `event`,
`event-calendar`, `tenant-scope`, `vendor`, `vendor-page`, `guest-document`,
`public-api`, `team`, `event-assignment`, `feature-flags`): 59 files, 630
tests, all passed.

**Full suite (first part)**, in a copy of the tree with a test `.env` holding no real
keys, on mains power (100% at start and end) with the PC and screen kept
awake (the keep-awake call returned a non-zero previous state; no sleep
events 506, 507 or 42 in the window): 236 of 236 files ran, 2,532 tests
passed, 10 skipped (2 files), and only the 2 known failures, both in
`tests/auth/db-guard.test.ts` (13.6 minutes, 19:00 to 19:14 SAST).

**`npm run db:check-drift`:** no drift (the committed migrations build
`schema.prisma` exactly).

**Full suite after the addition**, the same way (the copy, a test `.env`
with no real keys, mains power at 100% at start and end, kept awake, no
sleep events 506, 507 or 42): 237 of 237 files ran, 2,541 tests passed, 10
skipped (2 files), and only the 2 known failures in
`tests/auth/db-guard.test.ts` (13.3 minutes, 19:30 to 19:44 SAST).

**`npm run db:check-drift` after the addition:** no drift.

`tsc --noEmit` (the source) and `tsc -p tsconfig.test.json`: both clean
(the test typecheck's one error, `tests/public-api/api-keys.test.ts:174`, was
already on `dev` and is fixed in this round).

## Notes for the frontend

- **Event admins, Vendors:** show only Discover (Browse, Nearby, a vendor's
  profile, the category filter). Tell by the role: `user.role ===
  'EVENT_ADMIN'`. Don't call `GET /api/vendors`, `GET /api/vendors/mine`,
  `GET /api/vendors/:id` or anything under `/api/vendors/:id/…` for them, and
  don't offer create, edit, archive, restore, pictures, the page or vendor
  admins: each is now 403 with `{ status: 'error', message: 'You do not have
  permission to access this resource' }`. **Check whether anything calls
  `/api/vendors/mine` (or the vendor list) for every role on load**, such as
  a shell or a vendor-space chooser; for an event admin that was `[]` and is
  now a 403.
- **Event Pass Nearby** is unchanged: `GET /api/vendors/nearby?eventId=…`
  works for an event admin as before (including an organisation without the
  marketplace, with a pass event).
- **Vendor admins, Calendar:** show the Calendar entry when `user.role ===
  'EVENT_VENDOR'` and `planSettings.eventCalendarEnabled` on `GET
  /api/tenants/me` is true (the same setting as everyone; left out entirely
  while the `eventCalendar` feature is off). `GET /api/events/calendar`
  answers them `200 { status: 'ok', data: [] }` for now, so the empty month
  should read well (an empty state, not an error). Off the plan they get the
  same 403 `EVENT_CALENDAR_NOT_ON_PLAN` with its message as everyone.
- **Vendor admins and events:** `GET /api/events` answers them
  `{ status: 'ok', data: [] }`; `GET /api/events/:id` and every event
  screen's calls are the standard 403 (the guest documents' routes the
  global 404). Don't show them Events or any event screen; if a vendor admin
  shell reads the events list, it simply gets nothing. Nearby vendors by an
  event is 403 for them; by coordinates it still works.
- Nothing new on `/me`: role plus `planSettings` is enough.
- Event admins' and tenant admins' Calendar is unchanged.

## Open items / next

- ~~Vendor admins can read every event of their organisation through `GET
  /api/events` and `GET /api/events/:id`.~~ Closed in this round (Levy,
  2026-12-24): see the addition.
- The guest documents' routes answer a vendor admin the hidden 404, not the
  standard 403 (see Decisions); a one-line change if Levy wants the 403.
- Ticket 24 extends `event-calendar-access.util.ts`: activities per role in
  `CalendarScope`, alongside `events`.
- ~~`tests/public-api/api-keys.test.ts:174` fails the test typecheck.~~ Fixed
  in this round.
