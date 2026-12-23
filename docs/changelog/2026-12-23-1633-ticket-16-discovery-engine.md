# Ticket 16, UI polish: Round 6 (backend), one vendor discovery engine

## Ticket and round

Ticket 16, UI polish. Round 6, backend: one vendor discovery engine behind
Browse, Nearby and one profile ("so within, so without": discovery right
inside the app first; ticket 18's public vendor pages reuse it unchanged).
Also in this round, at Levy's request: service categories checked on save,
a category list endpoint, and the super admin dashboard's new counts.

## Branch

`feat/ticket-16-discovery-engine`, from `dev` (856b716, up to date with
`origin/dev`, Rounds 4 and 5 merged and migrated).

## Status

Done, not committed. Full suite: 2,307 passed, 10 skipped, only the 2 known
db-guard failures (219 files), on mains power and kept awake, with a test
`.env` holding no real keys. 39 revert-and-fail mutations all caught.
`npm run db:check-drift` passes. Approved by Levy (2026-12-23), every
decision confirmed; committed, pushed and merged into dev.

## Brief

As given (2026-12-23), in short.

**Decided by Levy (23 Dec):** a vendor space has no category; category
lives on services (a category search finds spaces with at least one
active, non-archived service in it). One engine serves Browse, Nearby and
Discover.

**Audit first** (report, then stop if anything doesn't fit): (1) any
category on VendorSpace, or accepted and dropped on create or edit; where
the service category list comes from. (2) Every discovery path (browse,
nearby, discover/:id, the Event Pass "Nearby" exception): filters, order,
paging, a vendor's location data. (3) The visibility rules: listed or
hidden, archived, the vendors feature flag, the marketplace plan setting,
the organisation's state.

**Build.** (4) One discovery service, one function and query, inputs all
optional: q (name, description, active services' names; case and
accent-insensitive), category (one or more), location (coordinates or a
region), paging. (5) With a location: nearest first in rings (10, 30, 50,
100 km, then everything), each result's distance in whole km; without: by
name; q and category filter, never reorder; the public-safe rules kept.
(6) Visibility: only listed, non-archived spaces of organisations whose
plan allows the marketplace, with the vendors feature on, in one place.
(7) Browse, Nearby and Discover on it, routes and response shapes kept,
the new parameters added, the Event Pass exception working. (8) A
vendor-level category accepted anywhere: stop accepting it, report it,
drop no column. (9) The core importable by the public API (pure inputs and
outputs, no req or res).

**Tests** (revert-and-fail): category through services (archived services
and hidden vendors excluded); text; ring order and distance; no location
by name; region; visibility; paging; Browse, Nearby and Discover agree; the
Event Pass exception. Full suite on mains power, kept awake (only the 2
known db-guard failures), `npm run db:check-drift`, a test `.env` with no
real keys.

**Added after the audit (Levy, 23 Dec):** service create and edit refuse a
bad category with 422 (not a 500), with a test; a small signed-in endpoint
listing the categories with labels; on `GET /api/admin/stats`, guests by
their event's state (active, completed, cancelled, archived, and the
total) by the events list's rule, saying whether plus-ones and archived
guests count; a vendors block (listed, hidden, archived, total) by
`GET /api/admin/vendors`'s rule, with room for "on the public website"
(ticket 18); the existing fields kept; each count tested against its list
filter on the same data.

## Audit summary

1. **Category.** `VendorSpace` has no category column. No path accepts one:
   create and edit write only the fields the repository names, so a
   `category` in a space's body is ignored like any unknown key (never
   refused). The service category is the Prisma enum `VendorCategory`
   (CATERING, DECOR, FURNITURE, PHOTOGRAPHY, ENTERTAINMENT, FLORISTRY,
   OTHER); no endpoint returned it. Service create and edit never checked
   the value: a bad one reached Prisma (a 500). `VendorService` has only
   `isArchived` (no `isActive`): "active" means not archived.
2. **Discovery paths** (`/api/vendors`, behind `authenticate` and
   `requireFeature('vendors')`; SUPER_ADMIN, TENANT_ADMIN, EVENT_ADMIN,
   EVENT_VENDOR): `GET /browse` (listed spaces, by name, no paging);
   `GET /nearby?latitude&longitude&radius` (bounding box then exact
   distance at most the radius: 50 km default, 200 km cap; distance then
   name; `distanceKm` in whole km; no paging); `GET /nearby?eventId`
   (the same from the event's first day's venue; 422 if online or not
   located); `GET /discover/:id` (one listed space). Three separate
   repository queries. Location data: exact `latitude` and `longitude`
   (required), the street `address`, and `area` (free text, "Suburb,
   City", derived from the address, editable); no city, province or region
   column. The Event Pass exception: `nearby?eventId` checks the event's
   plan (an Event Pass or a grant can switch the marketplace on); the
   others the searcher's organisation's plan.
3. **Visibility.** The space: `isArchived = false` and `isActive = true`.
   The searcher: the vendors feature (404 unless SUPER_ADMIN); the
   searcher's plan has `vendorMarketplace` (403; a super admin or no
   organisation passes); an archived searcher organisation fails the plan
   lookup (404); a suspended one's users can't sign in. Never checked: the
   vendor's own organisation (plan, suspension, archived state).
   Platform-level spaces (no organisation) are listed.

Misfits reported and stopped on: A (owner-side plan and state not checked
today), B (no `unaccent`), C (paging without breaking the array), D (the
old radius default against "then everything"), E (item 8 had nothing to
stop accepting).

## Decisions

- 2026-12-23 · Levy · A: hide spaces whose own organisation's plan lacks
  the marketplace, or whose organisation is suspended or archived; spaces
  with no organisation stay visible. **A behaviour change**: until now a
  vendor stayed in search after its organisation lost the marketplace or
  was suspended. Ticket 18's public search inherits it.
- 2026-12-23 · Levy · B: an additive migration
  (`CREATE EXTENSION IF NOT EXISTS unaccent`), matching in SQL.
- 2026-12-23 · Levy · C: `data` stays the array, with a sibling
  `page: { page, pageSize, total }`; no paging parameters returns
  everything.
- 2026-12-23 · Levy · D: no radius means every ring; a radius sent is still
  a hard cap; `ringKm` (10, 30, 50, 100, or null beyond 100 km) beside
  `distanceKm`.
- 2026-12-23 · Levy · E: a space-level `category` stays ignored like any
  unknown key; noted here only; Round 7 removes the field from the form.
- 2026-12-23 · Levy · Service categories checked on create and edit (422);
  a category list endpoint; the dashboard's guests-by-event-state and
  vendors counts.
- 2026-12-23 · Claude (for Levy to confirm) · Details:
  - q and region are split into words (spaces and commas), up to 10, each
    word matching (all must); text cut to 200 characters; LIKE's `%`, `_`
    and `\` are literal.
  - Region matches the area's words only (a province only when the vendor
    typed it into the area). Region with coordinates is a 400; a radius
    without coordinates (or an event) is a 400.
  - `ringKm` comes from the whole-km distance shown (10.4 km is 10 km, ring
    10), so the two never disagree and the ring reveals nothing finer.
  - The radius is still clamped to 200 km, as before.
  - Without coordinates, the order is by name (`localeCompare`, as before),
    the id breaking a tie; with them, the exact distance, then name.
  - `pageSize` defaults to 25 when only `page` is sent, at most 100;
    unpaged answers say `pageSize: null`.
  - `GET /discover/:id` takes optional `latitude` and `longitude` (then it
    carries `distanceKm` and `ringKm`), so a profile matches its search
    result; it takes no q or category.
  - `latitude` and `longitude` are range-checked, and a bad `radius`
    (`abc`, 0) is now a 400 (before, `abc` quietly found nothing).
  - The vendors feature is checked inside the engine too (off: nothing
    found), with `ignoreFeatureFlag` for a super admin, as the routes allow.
  - Service category: exact enum values only (`catering` is a 422).
  - Dashboard: the brief's "active, completed" are the console's `live`
    and `finished`; `draft` is included so the split adds up to the total.
    Guests are counted as the console's guest list counts them: live
    guests, plus-ones included (each is a guest row), archived guests left
    out, registrations awaiting approval included; never a template's.
  - The categories endpoint has the discovery routes' roles (SUPER_ADMIN,
    TENANT_ADMIN, EVENT_ADMIN, EVENT_VENDOR) and the vendors feature flag.
- 2026-12-23 · Levy · Round 6 approved; every detail decision above
  (marked Claude) confirmed.

## Changes

- **Migration** `20261223120000_ticket_16_discovery_unaccent`: `CREATE
  EXTENSION IF NOT EXISTS unaccent` only (additive, trusted extension; not
  in `schema.prisma`, so `db:check-drift` is unaffected). Applied to the
  local `evelope_test` on 2026-12-23. **Dev and production need
  `prisma migrate deploy` before this branch's code runs there**: without
  the extension every search is a 500.
- **`src/modules/vendor/vendor-discovery.ts`** (new): the engine.
  `discoverVendors(query, options)` and `discoverVendor(id, location,
  options)`, plain inputs and outputs (no request, response or user), for
  ticket 18 to import unchanged. One raw SQL query finds the candidates (the
  visibility rule `discoveryVisibility`, q, categories, region, one space,
  the radius's bounding box), with light rows (id, organisation, name,
  coordinates). Then each candidate organisation's plan is resolved
  (`resolveTenantPlan`'s `vendorMarketplace`, so custom tiers, once-offs
  and lapsed billing count as everywhere else). Then the order (exact
  distance and name, or name), the radius as a circle, the total and the
  page; then the page's public listings (the allowlist moved here from the
  repository, unchanged) with `distanceKm` and `ringKm`. Spaces hidden or
  archived between the two reads are left out.
- **`src/modules/vendor/vendor-discovery-query.util.ts`** (new):
  `parseDiscoveryQuery` from a plain query object (q, category, latitude
  and longitude, region, radius, page, pageSize), 400 on anything
  unreadable; also importable by ticket 18.
- **`src/modules/vendor/vendor-categories.ts`** (new): the category list
  and labels (`vendorCategoryList`, a `Record` so a new enum value can't
  lack a label) and `parseServiceCategory` (422).
- **`vendor.service.ts`**: `findNearbyVendors` and `getBrowseVendors`
  replaced by `searchVendors(query, searcher)` (the searcher's plan, then
  the engine); `getPublicVendor(id, searcher, location?)` and
  `getNearbyVendorsForEvent(eventId, role, tenantId, query)` use the
  engine; the Event Pass exception (the event's plan) is unchanged. Service
  create and edit check the category.
- **`vendor.repository.ts`**: `findSpacesNearLocation`,
  `findSpacesForBrowse`, `findPublicSpaceById`, the listing allowlist,
  Haversine and the radius constants removed (moved to the engine).
- **`vendor.router.ts`**: `/browse`, `/nearby` and `/discover/:id` parse
  the new parameters and answer with the `page` sibling (not on
  `/discover/:id`); `GET /api/vendors/categories` added.
- **Admin stats**: `adminConsoleRepository.countGuests(status?, now)` (the
  events list's `consoleStatusWhere`), `vendorAdminRepository.countSpaces(state)`
  (the vendors list's own `spacesWhere`); `ConsoleStats` gains
  `guests.byEventState` and `vendors`.
- **Tests changed for the decided behaviour**: `vendor-admins.test.ts`
  (a nearby result's keys gain `ringKm`); `ticket-16-vendors.test.ts` (the
  Celebrate vendor's tier now needs the marketplace to be found, decision
  A); `tier-capability-settings.test.ts` (`searchVendors`; FREE given the
  marketplace for its space to be found).
- No column dropped. A space-level `category` stays ignored (decision E).

## Tests

**New: `tests/vendor/ticket-16-discovery-engine.test.ts`** (15 tests).
Each test's spaces carry their own word, searched as `q`, so no other
file's spaces mix in.
- Category through services: a non-archived service in the category finds
  the space; an archived service, a hidden space or an archived space
  doesn't; several categories (comma-separated or repeated); unknown is a
  400.
- Text: the name, the description and a live service's name, ignoring case
  and accents ("creme BRULEE" finds "Crème Brûlée"); an archived
  service's name isn't searched; every word must match; `%` and `_` are
  literal.
- Rings and distance: seven spaces 5 to 400 km away come back nearest
  first, `distanceKm` [5, 10, 20, 40, 80, 150, 400], `ringKm` [10, 10, 30,
  50, 100, null, null]; q filters without reordering; `radius=100` caps;
  `radius=99999` is clamped to 200; a space in the search box's corner but
  128 km away is outside a 100 km radius; a tie is broken by name.
- No location: by name, case aside, with no `distanceKm` or `ringKm`.
- Region: the area's words, ignoring case and accents; region with
  coordinates, or a radius without them, is a 400.
- Visibility: a space whose own organisation is on a plan without the
  marketplace, suspended or archived isn't found, and neither is a hidden
  or archived space; a platform-level space is found; `page.total` counts
  by the same rule; the plan is read live (FREE given the marketplace shows
  its space); the profile is the same 404. The vendors feature off: the
  engine finds nothing (unless `ignoreFeatureFlag`), the route 404s except
  for a super admin.
- Paging: pages in order with the total; past the end is empty; unpaged
  is everything with `pageSize: null`; `page` alone means size 25; a
  location search pages too; `page=0`, `pageSize=101`, `1.5` and `abc` are
  400s.
- One engine: `/browse` and `/nearby` give identical bodies for the same
  inputs; each `/discover/:id` equals its search result, with the location
  and without; `discoverVendors` called directly gives the same.
- The Event Pass exception: a FREE organisation's event is refused (403)
  without a pass and searches from its venue with a Large pass (6 km ring
  10, 500 km ring null), matching a coordinate search from the venue;
  the radius caps it; a location of its own is a 400; that organisation's
  `/browse` stays a 403.
- `GET /api/vendors/categories`: every value with its label.
- Service category: missing, unknown, lowercase, a number or null is a 422
  on create, and unknown, null or a number on edit; a known value saves;
  an edit without a category keeps it. A space's `category` is ignored.

**New: `tests/admin-console/stats-by-state.test.ts`.** One organisation's
events in every state, with guests (a plus-one, archived guests,
registrations awaiting approval, a no-day live event, a template's guests),
and six vendor spaces (listed, hidden, archived, archived and hidden). Each
new dashboard count's difference around those rows equals what the lists
give on the same data: `GET /api/admin/events?tenantId&status` with each
event's `GET /api/admin/events/:id/guests` total, and
`GET /api/admin/vendors?tenantId&state` total. The expected numbers are
also asserted (draft 1, live 7, finished 4, cancelled 6, archived 8;
vendors 6, 2, 1, 3), the old fields keep their meaning, and the splits add
up to the totals across the whole database.

**Changed:** `vendor-admins.test.ts`, `ticket-16-vendors.test.ts` and
`tier-capability-settings.test.ts`, for decisions A and D (see Changes).

**Revert-and-fail (39 mutations, each applied alone and its test file
run): all caught.**
- Engine: category filter dropped; archived services counted; description
  or service names not searched; accents significant; LIKE wildcards live;
  hidden spaces found; suspended or archived organisations found; the
  owner's plan ignored; platform spaces hidden; the feature flag ignored;
  no 100 km ring; the radius not a circle; the radius not clamped; no name
  order; distance ties not by name; not paged; a wrong total; the exact
  distance sent; region ignored; the one-space filter dropped.
- Parser: `pageSize` unbounded; region with coordinates allowed; an
  unknown category accepted.
- Service and router: the Event Pass exception lost (the tenant's plan
  instead of the event's); the event's location ignored; a radius with
  `eventId` refused; browse not paged; the profile ignoring the location;
  the searcher's plan not checked.
- Categories: create unchecked; edit unchecked; a wrong label.
- Stats: guests not split by state; archived guests counted; templates'
  guests counted; hidden vendors miscounted; event states mismatched.

The first run had M14 (the radius not a circle) **surviving**: the SQL
bounding box already caps along the axes, so the exact-distance filter
only matters at the box's corners. The corner test above was added and
M14 is caught. M37 first matched twice (the same expression in
`countEvents`); with a unique anchor it is caught.

**Full suite** (2026-12-23, 16:20 to 16:33 SAST, on mains power, kept
awake, previous state returned non-zero; no System events 42, 506 or 507
in that window): 219 files (216 passed, 1 failed, 2 skipped), 2,319 tests:
2,307 passed, 10 skipped, 2 failed, the known `tests/auth/db-guard.test.ts`
pair. It ran in a copy of the working tree (`node_modules` linked) whose
`.env` had the local test database's URL, the non-secret settings
(origins, frontend URL, sender addresses, SMS provider and test mode,
storage env, commission, JWT expiry), and a dummy for every secret (API
keys, Paystack, Cloudinary, Resend, SMSPortal, JWT secret, a throwaway
Firebase RSA key made for the run); no other database URL; Sentry empty.
Two earlier attempts don't count: one stopped after 5 minutes (PowerShell
5.1 turned vitest's stderr into an error), and one had every secret *and
setting* dummied, so 178 files failed to load (an unparseable Firebase key,
a dummy SMS provider).

**`npm run db:check-drift`:** no drift.

## Notes for the frontend

- **New query parameters** on `GET /api/vendors/browse` and
  `GET /api/vendors/nearby` (all optional; a bad value is a 400 with a
  message):
  - `q`: text, matched against the name, description and service names,
    ignoring case and accents; every word must match.
  - `category`: `CATERING`, `DECOR`, … (any case), repeated or
    comma-separated; a space matches when one of its services is in any of
    them.
  - `latitude` and `longitude` (together): nearest first. On `/browse` too:
    `/browse` with a location gives exactly what `/nearby` gives.
  - `region`: text matched against the area ("Gardens, Cape Town"); not
    with `latitude`/`longitude`; ordered by name.
  - `radius`: km, a hard cap (at most 200); only with a location or
    `eventId`. **Without it `/nearby` no longer stops at 50 km**: it
    returns every ring, farthest last. Send `radius=50` to keep the old
    behaviour.
  - `page` (from 1) and `pageSize` (1 to 100, default 25).
- **Response**: `data` is still the array. Every search adds a sibling
  `page: { page, pageSize, total }`; `pageSize` is `null` when no paging
  was asked for (every result is in `data`).
- **Each result with a location** gains `ringKm` (10, 30, 50 or 100, or
  `null` beyond 100 km) beside `distanceKm` (whole km), for headings like
  "Within 10 km". Results without a location have neither.
- `GET /api/vendors/nearby?eventId=…` takes the same parameters except a
  location (that's a 400); it is still the Event Pass exception.
- `GET /api/vendors/discover/:id` optionally takes `latitude` and
  `longitude` (then `distanceKm` and `ringKm`), so a profile opened from a
  search can show the same distance.
- **Category list**: `GET /api/vendors/categories` gives
  `[{ value: 'CATERING', label: 'Catering' }, …]` in enum order (Catering,
  Decor, Furniture, Photography, Entertainment, Floristry, Other). Use it
  for the filter and the service form.
- **Service form**: a missing or unknown `category` is now a 422 with the
  list of values (exact values, e.g. `CATERING`).
- **Fewer vendors may appear** (decision A): a space whose own
  organisation is suspended, archived or on a plan without the marketplace
  is no longer found, nor its profile (404).
- **Super admin dashboard** (`GET /api/admin/stats`), new fields beside the
  old ones (all unchanged):
  - `guests.byEventState: { draft, live, finished, cancelled, archived }`:
    live guests by their event's state, the events list's rule; adds up to
    `guests.total`. Plus-ones are included (each is a guest), archived
    guests are not, registrations awaiting approval are.
  - `vendors: { total, listed, hidden, archived }`: vendor spaces by the
    vendors list's state; `listed + hidden + archived = total`. Ticket 18
    adds the count on the public website here.

## Open items / next

- **Deploy order:** `prisma migrate deploy` on dev, then production
  (`20261223120000_ticket_16_discovery_unaccent`), before or with this
  code. Without `unaccent` every vendor search fails.
- **Frontend (Round 7):** the new filters (q, category from
  `/api/vendors/categories`, region), paging, the rings as headings,
  `radius` on Nearby if the old 50 km limit is still wanted, the dashboard's
  new fields, and the space form's category field removed (decision E).
- **Ticket 18:** import `discoverVendors` / `discoverVendor` and
  `parseDiscoveryQuery` unchanged. The public route needs its own guard
  (`requireFeature('vendors')`) and no searcher plan check; the engine
  already applies the vendors flag and every findability rule. The stats'
  `vendors` block gets the "on the public website" count there.
- **Scale:** each search reads every matching listed space's id, name and
  coordinates, and resolves each candidate organisation's plan in code.
  That's fine at today's numbers. With thousands of spaces, move the
  distance into SQL (or PostGIS) and cache plans per request.
