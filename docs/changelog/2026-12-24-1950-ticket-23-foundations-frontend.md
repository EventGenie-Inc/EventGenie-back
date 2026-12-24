# Ticket 23, back office foundations: Round 2 (frontend)

## Ticket and round

Ticket 23: back office foundations. Round 2, frontend: menus and screens
follow the role rules of Round 1 (backend,
`2026-12-24-1848-ticket-23-foundations.md`).

## Branch

`feat/ticket-23-foundations-frontend`, from `dev` (647ceb7, up to date with
`origin/dev`; ticket 21 merged), in the worktree
`eventgenie-front/tmp/t23`.

## Status

Approved by Levy (2026-12-24), with one change: the role-aware upgrade
prompt (see Decisions and Follow-up below). Then committed and merged into
`dev`.

## Brief

As given (2026-12-24), in short.

**Read first:** the Round 1 changelog on backend dev, especially its notes
for the frontend. Audit the sidebar for each role, the Vendors workspace,
the Calendar, and every call made on load that could hit a route now
refused (the vendor list, `/mine`, events for vendor admins). Stop and
report if anything doesn't fit.

**Build:**
1. Event admins: under Vendors only "Discover vendors" (and vendor profiles
   from it). No vendor list, no Create Vendor, no management screens, no
   calls to the refused routes. Direct links to management screens land on
   Discover or the shared "no access" page. The event's Nearby as before.
2. Vendor admins: the Calendar in their menu when
   `planSettings.eventCalendarEnabled` is true (the upgrade prompt when it
   isn't); a friendly empty state ("Your calendar is ready. Activities
   you're part of will show here."); never Events, no event screens or
   event calls.
3. No 403s on load for any role (each role's first screen and menu, with
   the network tab).

**Rules:** existing components and shared wording; 44px tap targets,
visible focus; 360, 390 and 1280px with no sideways scrolling and no
console errors.

**Tests:** revert-and-fail for each item and each role; the full suite
with 0 failures on mains power, kept awake; the build and spec typecheck
clean; a real run against a local backend on dev's code with a test `.env`
(no real keys), signed in as a tenant admin, an event admin and a vendor
admin, recording each menu and any refused calls (none expected). Then the
backend docs sync (worktree, cmp and SHA-256). Don't commit.

## Audit summary

Nothing conflicted with the brief, so the build went ahead. Confirmed by
the real run on dev's frontend (the "before" phase, see Tests).

**Sidebar, per role (dev):**
- Tenant admin: Dashboard; Workspaces ▸ Events, Vendors (`/vendor-space`,
  the organisation's list); Team ▸ Users, Calendar; Subscriptions &
  Billing; Settings (flag).
- Event admin: Dashboard; Workspaces ▸ Events, **Vendors (`/vendor-space`,
  the list, whose `GET /api/vendors` is now a 403 for them)**; Team ▸
  Calendar.
- Vendor admin: "My Vendors" and their vendors only (`buildVendorNavItems`
  from `GET /api/vendors/mine`). **No Calendar.** No Events (they never read
  `TENANT_NAV_CONFIG`).

**Vendors workspace (dev):** `vendor-space` (list, `new`, `:id`,
`:id/edit`, products) allowed `TENANT_ADMIN` and `EVENT_ADMIN`
(`roleRedirectTo: '/vendor-portal'` for anyone else). Discover
(`vendor-space/discover`: Browse, `event/:id/nearby`, `:id` profile) had no
role check. **Browse and Nearby both called `loadOwnTenantSpaces()` on load
(`GET /api/vendors`, for the "Yours" badge): a 403 for an event admin now.**
Browse also showed "← Back to Vendors" (the list). The profile, the
category list and the searches only use discovery routes.

**Calendar (dev):** route roles `TENANT_ADMIN`, `EVENT_ADMIN`
(`roleRedirectTo: '/vendor-portal'`), then `tierGuard` on
`eventCalendarEnabled`. The page says "No events in <month>." and shows
the events' status key.

**Calls on load that hit refused routes:**
- **`GET /api/subscriptions` from `TenantShell` for every role**, on every
  page load. The backend's route is `requireTenantAdmin`, so event admins
  and vendor admins got a 403 each time, already on dev before ticket 23
  (seen in the before run: "403 GET /api/subscriptions" on both roles'
  first screens). Item 3 covers it.
- Event admins: `GET /api/vendors` from the menu's Vendors (the list page),
  and from Browse and Nearby (the badge).
- Vendor admins: no event call on their screens. `/vendor-space/discover/
  event/:id/nearby` had no role check, so a typed or old link would have
  run `eventTierGuard` (`GET /api/events/:id`) and the page (`GET
  /api/events/:id`, nearby by event): 403s. `/events`, `/dashboard` and
  the check-in screen already sent them to their portal before any call.
- `/api/vendors/mine` is only called for vendor admins (the shell, the
  chooser, the detail switcher): allowed.

**No shared "no access" page exists.** The brief allows Discover, so
management addresses send an event admin there.

## Decisions

- 2026-12-24 (Levy, the brief): event admins only discover vendors; vendor
  admins get the Calendar under `eventCalendarEnabled` with a friendly empty
  state and no event screens or calls; no refused call on load.
- 2026-12-24 (Claude): **the event admin's menu entry keeps its name and
  place**, Workspaces ▸ "Vendors", and opens Discover vendors
  (`/vendor-space/discover`). Two config entries split by role (tenant
  admins `/vendor-space`, event admins Discover), the same plan rule (locked
  with the badge when the plan lacks the marketplace).
- 2026-12-24 (Claude): **management addresses send an event admin to
  Discover vendors**: `vendor-space` allows `TENANT_ADMIN` only, and
  `roleGuard` gained an optional per-role landing spot (`roleRedirects`),
  so an event admin lands on Discover while a vendor admin still lands on
  their portal (`roleRedirectTo`). No new page.
- 2026-12-24 (Claude): **who may manage vendors is written once**,
  `core/models/vendor-access.ts` (`VENDOR_MANAGEMENT_ROLES`, the backend's
  `requireVendorManagement`: super admins, tenant admins, vendor admins).
  `VendorsService.loadOwnTenantSpaces(role)` now takes the role and asks
  nothing for anyone else, so any future caller has to say who is asking.
- 2026-12-24 (Claude): **event admins lose the "Yours" badge on Discover and
  Nearby** (they can't read the organisation's list, the only source of
  it); the results show unbadged, as the page already did when that list
  failed. A server-side "yours" flag on discovery results would bring it
  back (open item). Discover hides "← Back to Vendors" for them (it would
  lead back to the same page).
- 2026-12-24 (Claude): **the vendor admin's menu is their vendors, then the
  same Team ▸ Calendar entry as everyone** (`TEAM_NAV_ITEM`, shared with
  `TENANT_NAV_CONFIG`; Calendar's roles now include `EVENT_VENDOR`), built by
  `buildVendorAdminNavItems` through the same filter (feature, role, plan):
  hidden when the `eventCalendar` feature is off or the setting isn't
  offered, locked with the badge when it is off (a click opens the shared
  upgrade prompt). "My Vendors" shows only over a list of vendors, not over
  Team alone. The Calendar no longer depends on the `vendors` feature.
- 2026-12-24 (Claude): **the Calendar route lets vendor admins in**
  (`EVENT_VENDOR` added, the backend's `CALENDAR_ROLES`); off the plan,
  `tierGuard` opens the prompt and sends them to `/dashboard`, which their
  role sends on to their portal (the prompt stays open over it).
- 2026-12-24 (Claude): **the Calendar page for a vendor admin**: the intro
  "What you're part of, month by month.", no events' status key, and in
  every month with nothing "Your calendar is ready. Activities you're part
  of will show here." (the brief's wording). The month navigation stays.
  Tenant and event admins unchanged.
- 2026-12-24 (Claude): **Nearby by event is for tenant and event admins
  only**, checked on a parent route (`event/:id/nearby`, an empty-path child
  holding the page and `eventTierGuard`). The router finishes a parent's
  guards before it starts a child's, so the event request is never made for
  a vendor admin whatever the order or timing of guards in one list (M11
  and M11b below show why: in one list, a guard listed before the refusal
  still runs). Browse and profiles keep no role check (every role the
  backend lets discover).
- 2026-12-24 (Claude): **`GET /api/subscriptions` only for tenant admins**
  (`TenantShell`). Nobody else ever got an answer (the backend's
  `requireTenantAdmin`), so their banner had nothing to show either way;
  now they don't get a 403 on each load.
- 2026-12-24 (Claude, confirmed by Levy): **the laptop rail's compact rows
  are kept** (33 to 39px from 1024px up, a Ticket 16 decision written in
  `tenant-sidebar.css`; 44px below 1024px only). The new entries follow it.
  The real run checks 44px everywhere else, and in the drawer at 390 and
  360.
- 2026-12-24 (Levy, at review): **the shared upgrade prompt offers "Go to
  Subscription" only to tenant admins**, the one role that can open it
  (`TENANT_ADMIN_ONLY`). For event admins and vendor admins it says "Ask
  your organisation's admin to upgrade your plan." with no Subscription
  button, just Close (and the ✕). Done in the shell's shared prompt, so
  every locked feature gets it.
- 2026-12-24 (Claude): **the prompt still names the feature for them**:
  "<Feature> isn't included in your current plan. Ask your organisation's
  admin to upgrade your plan." The title stays "Upgrade your plan?", the
  shared one, and doesn't say what is locked; the first sentence is the
  tenant admin's wording. The sentence is `ASK_ORG_ADMIN_TO_UPGRADE`
  (`tier-gate.service.ts`).
- 2026-12-24 (Claude): **`ConfirmModal` gained `showConfirm`** (default
  true): when false there is no confirm button and Cancel, labelled by
  `cancelLabel` ("Close" here), closes it. The existing dialog, rather than
  a new one.
- 2026-12-24 (Claude): **left as they were**: with payments off every role
  already gets the launch contact ("Contact us", never Subscription);
  `SeePlans` (under the organisation-wide limits) and the Calendar page's
  own card already offer "See plans" to tenant admins only, `SeePlans`
  with its own "Ask your account admin to upgrade." (Levy, 11 Dec).

## Changes

- `core/models/vendor-access.ts` (new): `VENDOR_MANAGEMENT_ROLES`,
  `canManageVendors`.
- `core/auth/role.guard.ts`: optional `roleRedirects` (a landing spot per
  role) before `roleRedirectTo`.
- `core/services/vendor.service.ts`: `loadOwnTenantSpaces(role)`, nothing
  asked (an empty list) for a role that can't manage vendors.
- `features/tenant-shell/tenant-nav.config.ts`: `TEAM_NAV_ITEM` (shared;
  Calendar for `EVENT_VENDOR` too); Workspaces ▸ Vendors split by role
  (tenant admins the list, event admins Discover);
  `buildVendorAdminNavItems`.
- `features/tenant-shell/tenant-shell/tenant-shell.ts`: the vendor admin's
  menu from `buildVendorAdminNavItems`; `subscription.load()` for tenant
  admins only.
- `features/tenant-shell/tenant-sidebar/tenant-sidebar.{ts,html}`:
  `hasVendors`; "My Vendors" only over vendors.
- `features/tenant-shell/tenant-shell.routes.ts`: `vendor-space` for tenant
  admins (`roleRedirects`: event admins to Discover); `calendar` for vendor
  admins too; comments.
- `features/vendor-discovery/vendor-discovery.routes.ts`: Nearby's role
  check on a parent route.
- `features/vendor-discovery/browse/browse.{ts,html}`: the role passed to
  `loadOwnTenantSpaces`; "← Back to Vendors" only for those who manage.
- `features/vendor-discovery/nearby/nearby.ts`: the role passed to
  `loadOwnTenantSpaces`.
- `features/events-calendar/calendar-page/calendar-page.{ts,html}`:
  `isVendorAdmin`; the intro, status key and empty state for vendor admins.
- Specs: `features/tenant-shell/ticket-23-roles.spec.ts` (new, 36 tests),
  `features/vendor-discovery/vendor-discovery.ticket-23.spec.ts` (new, 5),
  `features/events-calendar/calendar-page/calendar-page.ticket-23.spec.ts`
  (new, 5); updated to the new rules: `tenant-shell.routes.spec.ts`
  (`vendor-space` roles and landing spots; Nearby's page under its parent)
  and `tenant-nav.calendar.spec.ts` (the Calendar route's roles).
- Follow-up (Levy's review): `shared/components/confirm-modal/
  confirm-modal.{ts,html}` (`showConfirm`);
  `core/services/tier-gate.service.ts` (`ASK_ORG_ADMIN_TO_UPGRADE`);
  `features/tenant-shell/tenant-shell/tenant-shell.{ts,html}`
  (`canOpenSubscription`, the message, the buttons by role); spec
  `tenant-shell.upgrade-prompt.ticket-23.spec.ts` (new, 3 tests).
- No new route (no `firebase.json` change), no new wording outside the
  brief's and Levy's, no new component.

## Tests

**New specs (46 tests)**, per item and role:
- Menus: the rule itself; a tenant admin's Vendors still the list; an event
  admin's Vendors opens Discover and nothing links to management; locked
  off the plan, gone with vendors off; a vendor admin's vendors then Team ▸
  Calendar (never Events, Dashboard or Users), locked off the plan, hidden
  when not offered or with the feature off, Calendar alone with vendors off.
- The shell's calls on load: a tenant admin asks `/api/subscriptions`; an
  event admin no subscriptions and no vendor call; a vendor admin exactly
  `/api/vendors/mine`. The rendered sidebar: "My Vendors" over the vendors,
  then Team ▸ Calendar, no Events; no heading over Calendar alone; locked
  Calendar opens the prompt.
- Routes, with the real `TENANT_ROUTES` and real guards: an event admin on
  `/vendor-space` (also `?state=ALL`), `new`, `:id`, `:id/edit` and products
  lands on Discover; a tenant admin still opens each; a vendor admin still
  lands on their portal; an event admin opens Discover and a profile, and
  Nearby (its event's plan read); a vendor admin on Nearby lands on their
  portal and the event is never asked for; on `/events`, an event's page and
  `/dashboard` the same; the Calendar opens for a vendor admin, and off the
  plan gives the prompt over their portal; tenant and event admins still
  open it.
- Discover and Nearby pages: an event admin's page asks only discovery
  routes (and the event's name on Nearby), never `GET /api/vendors`, and has
  no "Back to Vendors"; a tenant admin keeps both.
- The Calendar page: a vendor admin's ready message (this month and the
  next), no status key, the intro; off the plan the upgrade message with no
  "See plans"; tenant and event admins as before.

**Revert-and-fail**, each mutation run against the three new spec files,
the file restored after (every file's SHA-256 equal to before the run):

| Mutation | Role | Result |
|---|---|---|
| M1 the event admin's Vendors opens the list again | event admin | 2 of 46 fail |
| M2 management routes let event admins in again | event admin | 6 fail |
| M3 `roleRedirects` ignored (portal, not Discover) | event admin | 6 fail |
| M4 Discover and Nearby ask `GET /api/vendors` again | event admin | 3 fail |
| M5 "Back to Vendors" shown again | event admin | 1 fails |
| M6 the shell asks `/api/subscriptions` for every role | event and vendor admins | 2 fail |
| M7 the vendor admin's menu without Team ▸ Calendar | vendor admin | 6 fail |
| M8 the Calendar entry not for their role | vendor admin | 6 fail |
| M9 the Calendar route refuses them | vendor admin | 2 fail |
| M10 the Calendar page's wording as for everyone | vendor admin | 2 fail |
| M11 Nearby's role check beside `eventTierGuard`, listed first | vendor admin | **survives** (0 fail) |
| M11b Nearby's role check beside `eventTierGuard`, listed after | vendor admin | 1 fails |
| M12 Nearby with no role check | vendor admin | 1 fails |
| M13 "My Vendors" over Team ▸ Calendar alone | vendor admin | 1 fails |
| M14 the shell stops asking `/api/subscriptions` | tenant admin | 1 fails |
| M15 tenant admins refused vendor management | tenant admin | 4 fail |
| M16 the tenant admin's Vendors opens Discover | tenant admin | 1 fails |
| M17 event admins refused Nearby | event admin | 1 fails |
| M18 event admins refused the Calendar | event admin | 1 fails |

M11 survives, and is equivalent today: in one guard list, a refusal that
answers at once and is listed first ends the check before the guards after
it are started (the router's `prioritizedGuardValue`). M11b, the same list
in the other order, makes the event request and is caught. The parent route
holds in both cases. A whole-source revert was not run: the new specs import
`buildVendorAdminNavItems`, `TEAM_NAV_ITEM` and `vendor-access.ts`, so they
can't compile against dev; the mutations cover each change instead.

The related suites after the changes (`tenant-shell`, `vendor-discovery`,
`events-calendar`, `core/auth`, `vendor-space`, `vendor-portal`): 73 files,
876 tests, 3 failures, each a spec pinning the old rule (`vendor-space`'s
roles, Nearby's route shape, the Calendar's roles). Those were updated; then
the five touched files, 87 tests, all pass.

**Build and typecheck:** `tsc -p tsconfig.app.json` and
`tsc -p tsconfig.spec.json`, both clean; `ng build eventgenie-front`
complete with no warnings.

**Full suite** (`ng test --watch=false`, first run): 374 of 374 files,
3,856 tests passed, 0 failures (48 s, 20:25 to 20:27 SAST), on mains power
(100% at start and end) with the PC and screen kept awake
(`SetThreadExecutionState`). The mutation runs were kept awake the same way.

**Real run** against a local backend on dev's code (f5364ea, ticket 23
Round 1 merged), in a detached backend worktree with a test `.env` holding
no real keys (random JWT secret, throwaway RSA key, dummy Paystack, Resend
and Cloudinary values; only the local test database URL and the Firebase
project id read from the real `.env`), a scratch database (migrated, seeded,
dropped after), and a local stand-in for the Firebase Auth emulator. The
seed: an Elevate organisation (a tier row with the marketplace and the
Calendar on), a tenant admin, an event admin, a vendor admin linked to its
vendor, a published event this month, terms accepted. The frontend: the
app's real route table (shell, guards, pages) in a scratch harness, every
API call sent to the local backend with the signed-in role's real session;
any other host refused. Headless Chrome over CDP, every API response and
its status recorded.

*Before (dev's frontend), first screen and menu:*
- Tenant admin (`/dashboard`): no refused call.
- Event admin (`/dashboard`): **403 `GET /api/subscriptions`** at 1280 and
  390. Menu: Workspaces ▸ Vendors → `/vendor-space`.
- Vendor admin (`/vendor-portal/<their vendor>`): **403 `GET
  /api/subscriptions`** at 1280 and 390. Menu: "My Vendors", their vendor;
  no Calendar.

*After (this branch), 107 checks passed, 0 failed:*
- Tenant admin, first screen `/dashboard`. Menu: Dashboard; Workspaces ▸
  Events, Vendors → `/vendor-space`; Team ▸ Users, Calendar;
  Subscriptions & Billing ▸ Subscription, Billing History, Payouts,
  Ticketing Terms. Calls: features, tenants/me, terms/status,
  subscriptions, events: all 200.
- Event admin, first screen `/dashboard`. Menu: Dashboard; Workspaces ▸
  Events, Vendors → `/vendor-space/discover`; Team ▸ Calendar. Calls:
  features, tenants/me, terms/status, events: all 200, no subscriptions.
  The menu's Vendors opens Discover; `/vendor-space`, `new`, the vendor,
  its edit page and products all land on Discover with no management call;
  Discover asks browse and categories only; Nearby opens as before (nearby
  by event 200), also from the event's "Find Vendors Near You"; the
  Calendar opens.
- Vendor admin, first screen `/vendor-portal/<their vendor>`. Menu: "My
  Vendors", their vendor; Team ▸ Calendar. Calls: features, tenants/me,
  terms/status, vendors/mine, their vendor, its services, page and slug
  check: all 200, no subscriptions, no event call. The Calendar (menu or
  address) answers `GET /api/events/calendar` 200 with nothing and shows
  "Your calendar is ready. Activities you're part of will show here." at
  1280, 390 and 360. `/events`, an event's page, its check-in screen, its
  Nearby and `/dashboard` all land on their portal with no event call.
- Plan off (`eventCalendarEnabled` false on the tier row): the vendor
  admin's Team ▸ Calendar shows locked with the badge (1280 and 390); a
  click opens "Upgrade your plan? Calendar isn't included in your current
  plan…" and nothing navigates; `/calendar` typed opens the same prompt over
  their portal. No refused call.
- **Refused calls on load, every role, after: none.** No console errors.
  No sideways scroll at 1280, 390 and 360 (Discover, Calendar, each first
  screen, the drawer). Tap targets 44px everywhere checked except the
  laptop rail's rows (by design, see Decisions). Focus reached with Tab on
  each role's Calendar link shows the ring.

## Follow-up: the role-aware upgrade prompt (tests)

**New spec** `tenant-shell.upgrade-prompt.ticket-23.spec.ts` (3 tests,
payments on, the real shell and prompt): a tenant admin gets the
Subscription wording with "Not now" and "Go to Subscription", which opens
Subscription; an event admin and a vendor admin each get "Upgrade your
plan?", "Calendar isn't included in your current plan. Ask your
organisation's admin to upgrade your plan.", no "Subscription" anywhere,
Close as the only button, and Close shuts it with no navigation.

**Revert-and-fail**, each run against the four ticket 23 spec files plus
`confirm-modal.spec.ts` and `tenant-shell.round-8.spec.ts` (69 tests),
every file's SHA-256 equal to before after the runs (0 differences):

| Mutation | Role | Result |
|---|---|---|
| P1 "Go to Subscription" always shown | event and vendor admins | 2 fail |
| P2 everyone may open Subscription | event and vendor admins | 2 fail |
| P3 nobody may open Subscription | tenant admin | 2 fail (also Round 8's) |
| P4 vendor admins treated as able to | vendor admin | 1 fails |
| P5 event admins treated as able to | event admin | 1 fails |
| P6 the old "Open Subscription" wording for them | event and vendor admins | 2 fail |
| P7 their button says "Not now" | event and vendor admins | 2 fail |
| P8 `ConfirmModal` ignores `showConfirm` | event and vendor admins | 2 fail |

**Related specs** (every spec that renders the shell, the prompt, the
`ConfirmModal`, `SeePlans` or the tier gate, plus the ticket 23 ones): 48
files, 514 tests, all pass.

**Build and typecheck:** `tsc -p tsconfig.app.json` and
`tsc -p tsconfig.spec.json` clean; `ng build eventgenie-front` complete,
no warnings.

**Full suite** (first run): 375 of 375 files, 3,859 tests passed, 0
failures (49 s, 20:42 to 20:44 SAST), on mains power (100% at start and
end) with the PC and screen kept awake. The mutation runs were kept awake
the same way.

## Open items / next

- The "Yours" badge for event admins: a flag on discovery results from the
  server (the vendor belongs to the viewer's organisation) would bring it
  back without the organisation's list.
- Two wordings for the same ask: the prompt's "Ask your organisation's admin
  to upgrade your plan." (Levy, 24 Dec) and `SeePlans`' "Ask your account
  admin to upgrade." (Levy, 11 Dec). One could follow the other later.
- Ticket 24: the vendor admin's Calendar shows activities from
  `resolveCalendarScope`; the ready message stays for months with none.
