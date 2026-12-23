# Ticket 18, upcoming events and vendors on the public website: Round 2 (backend), public reads

## Ticket and round

Ticket 18: e-velope's public website shows upcoming events and vendors.
Round 2, backend: the public reads under `/public/v1`, behind Round 1's key
guard and the `publicWebsite` flag, read only: upcoming events, vendors, a
vendor's profile and the category list. Also, from the audit (Levy): an
event switched onto the website gets a share token, so it has a public page
to link to.

## Branch

`feat/ticket-18-public-reads`, from `dev` (62d964b, up to date with
`origin/dev`, Round 1 merged and migrated). Ticket 16 Round 8 (service
hours) is being built in its own worktree and isn't merged.

## Status

Done. Approved by Levy (2026-12-23), every decision confirmed; committed
on `feat/ticket-18-public-reads` and merged into `dev`. The full suite passes except the 2 known `db-guard`
failures; no drift; 57 of 58 mutations caught (one survives by design);
the migration is applied to the local `evelope_test` only.

## Brief

As given (2026-12-23), in short.

**Decided by Levy:** upcoming events are nearest first by default only; a
text search replaces that order. Vendors: the in-app discovery engine
unchanged ("so within, so without"), plus the website listing rule. Every
read checks every rule each time; nothing relies on what was true when
something was switched on.

**Audit first** (report, then stop if anything doesn't fit): (1) what an
event's public page shows and its URL; the public data an event and its days
carry; (2) whether the discovery engine's core can take "website" visibility
without changing its in-app behaviour.

**Build** (behind the key guard and `publicWebsite`): (3) `GET
/public/v1/events`: listed only while Public with `showOnWebsite` on,
published, upcoming, not finished or cancelled, its organisation active and
its own plan with `publicEventsOnWebsite`; q (name, description, venue,
area; accent- and case-insensitive; every word), latitude and longitude or
region, paging (data plus page); nearest first in the vendors' rings then
soonest with a location and no q, soonest with q (distance still shown) or
no location; online-only events after located ones; public-safe items (name,
card image, dates with day labels, venue name and area, online or in person,
free, registration or tickets, the page URL). (4) `GET /public/v1/vendors`:
the engine with the in-app parameters, only organisations with
`publicVendorListing`, never platform-level vendors, off with the vendors
flag. (5) `GET /public/v1/vendors/:id`: the profile under the same rules
(404 when not visible), with services, products, images, the website only
when shown, contact only when opted in, `operatingSchedule` if Round 8 has
merged (else noted). (6) `GET /public/v1/categories`. (7) Cache-Control:
public, max-age=60; a server cache of up to 60 seconds keyed by the
parameters with coordinates to 2 decimal places; the staleness limit
written down. (8) `docs/public-api.md` for a future integrator.

**Tests** (revert-and-fail): each events rule excluded alone (private,
switch off, plan off, draft, finished, cancelled, organisation suspended or
archived); q replacing the distance order; rings and soonest; online last;
no address or coordinates; vendors: `publicVendorListing`, platform vendors
out, the in-app results less the ineligible; the profile's 404s; categories;
key, origin and flag guards on every route; Cache-Control. Full suite on
mains power, kept awake (only the 2 known db-guard failures),
`npm run db:check-drift`, a test `.env` with no real keys.

## Audit summary

1. **An event's public page.** `GET /api/public-events/:shareToken`
   (behind `publicEvents`) finds a live event by its share token and needs
   only that it is Public (no organisation state or plan check). It shows the
   name, host name, description, cover, each live day (label, date, start
   and end, venue or online, the venue name and the full address, open to
   registration), the questions, the registration state, and ticket sales
   for a paid event. Its URL is `publicEventLinkFor(shareToken)`:
   `<FRONTEND_BASE_URL>/register?token=<token>`, or
   `<SHARE_BASE_URL>/e/<token>` with a share host. An event carries `name`,
   `description`, `coverImageUrl`, `ticketing` (FREE or PAID), `status`
   (DRAFT, PUBLISHED, CANCELLED; finished is derived: every live day ended);
   the app's cards' picture is `event-card-image.util.ts` (the cover, else
   the invitation design's card). Each day carries `label`, `date`,
   `startTime`, `endTime`, `locationType` (VENUE or ONLINE), `location` (the
   venue name), `address`, exact coordinates, `onlineUrl` and
   `openForRegistration`. **There is no area**: vendors derive theirs from
   the address (`deriveVendorArea`). Templates are the internal
   organisation's events.
2. **The discovery engine.** Fits unchanged: Round 1 added the `WEBSITE`
   audience (`publicVendorListing`, `publicWebsite`, no platform-level
   spaces) without changing the app's results. `parseDiscoveryQuery`,
   `ringOf`, `haversineDistanceKm`, `vendorCategoryList` and
   `discoverVendor` are importable as they are.

**Didn't fit, stopped on:** the share token is made only when an organiser
first asks for the share link (`GET /api/events/:id/share-link`), so a
Public event switched onto the website could have no page URL; making one
inside the read would break "read only", leaving such events out would break
the listing rule.

## Decisions

- 2026-12-23 · Levy · The brief's decisions above.
- 2026-12-23 · Levy · The share token is made when the website switch is
  turned on (`PUT /api/events/:id/website`, only if the event has none; a
  re-send too), and an additive data migration gives one to every event
  already switched on without, in exactly the app's generator's format and
  strength. Regenerating keeps a token. An event still without one is left
  out of the list, never an error.
- 2026-12-23 · Levy · Every other proposal confirmed:
  - the listing rule: Public, `showOnWebsite`, published, a live day not yet
    ended, not cancelled or archived, the organisation not suspended,
    archived or internal, its own plan (`resolveTenantPlan`) with
    `publicEventsOnWebsite`, checked on every read;
  - the events route also behind `publicEvents` (the page it links to is);
  - q and region matched like vendors (unaccent, case aside, every word):
    q over the name, description, a live day's venue name or area, region
    over a day's area only; the area matched as the address without its
    first part (the street), shown by the vendors' rule;
  - with coordinates and no q: by the nearest day not yet ended, in the
    vendors' rings, soonest within a ring; events with no distance (online
    only, or no venue coordinates) after the located ones, soonest first;
    region orders by soonest;
  - a multi-day event listed until its last day ends; soonest is its next
    day not yet ended;
  - the item: `id`, `name`, `cardImageUrl`, `url`, `format` (IN_PERSON,
    ONLINE, MIXED), `admission` (TICKETS for a paid event; REGISTRATION when
    free and a day not yet ended is open to registration; FREE otherwise),
    `days`, and `distanceKm` and `ringKm` with coordinates; never the
    address, coordinates, online link or any other id;
  - always paged on the public routes (25 by default, at most 100);
  - coordinates rounded to 2 decimal places before the search, so a cached
    answer is exactly that search's;
  - a 60-second server cache and `max-age=60`: **a change can take up to
    about 2 minutes to reach the website**; `Vary: X-Api-Key`;
  - the vendor routes and categories behind the `vendors` flag too;
  - `operatingSchedule` later (Round 8 not merged); vendor coordinates as
    the engine gives them (2 decimal places).
- 2026-12-23 · Claude (for Levy to confirm), details:
  - **The backfill's tokens.** The app's are `crypto.randomBytes(32)` as
    hex: 64 lowercase hex digits, 256 random bits. Two `gen_random_uuid()`
    joined would be 64 digits but only 244 random bits (each UUID fixes its
    version digit and half its variant digit), so the migration drops those
    two digits from each of three UUIDs (30 random digits each) and keeps 64:
    256 random bits, the same format, core Postgres, no extension. The
    subquery names the row so each event gets its own.
  - **Switching off keeps the token** (the organiser may have shared the
    link), and switching on again keeps it.
  - **Days in an item:** every live day, earliest first, with `ended`, so a
    multi-day event in progress shows its whole programme; `venueName` and
    `area` are null for an online day. `admission` and the distance look
    only at days not yet ended; `format` at all of them.
  - **Ties:** soonest, then the name, then the id; within a ring, soonest,
    then the exact distance.
  - **`category` or `radius` on the events search is a 400** (not an
    events parameter), so a typo isn't silently ignored. Region with
    coordinates, half a location and bad paging are the vendors' 400s.
  - **What the server caches:** each successful search's answer, and a
    profile found not visible (so a hidden vendor's 404 can also lag by the
    same limit). Never a refusal: the key, origin, rate limits, flags and
    parameter checks run before it. At most 1,000 answers, oldest dropped
    first, per instance; `PUBLIC_API_CACHE_TTL_MS` (default 60,000, capped
    at 60,000, 0 off).
  - **Not-visible profile:** 404 `PUBLIC_VENDOR_NOT_FOUND`, the same for an
    unknown id.
  - **Categories** carry the same cache headers (the list changes only with
    a deploy).
- 2026-12-23 · Levy · Round 2 approved; every decision above marked Claude
  confirmed.

## Changes

- **Migration** `20261223230000_ticket_18_share_token_backfill` (data only,
  additive): a share token for every event with `showOnWebsite` on and none.
  Applied to the local `evelope_test` on 2026-12-23. Dev and production need
  `prisma migrate deploy` before or with this code.
- **`src/modules/event/`**: `event-switches.service.ts` (switching on makes
  the token if none), `event.repository.ts` (`newShareToken`, the one
  generator; `ensureShareToken`, only when none), `event-state-where.util.ts`
  (`unfinishedDay` and `utcMidnight` exported, unchanged).
- **`src/modules/public-website/`** (new): `public-events.service.ts` (the
  events listing), `public-query.util.ts` (the public parameters: always
  paged, coordinates rounded), `public-cache.util.ts` (the server cache and
  the headers).
- **`src/modules/api-key/public-api.router.ts`**: `GET /events`,
  `/vendors`, `/vendors/:id`, `/categories` beside `/ping`.
- **`src/modules/vendor/vendor-discovery-query.util.ts`**: its text
  parameter helper exported (`parseQueryText`), unchanged. The engine
  (`vendor-discovery.ts`) is unchanged.
- **`docs/public-api.md`** (new): the public API for an integrator.

## Tests

New files (36 tests), with `tests/public-api/helpers.ts` (a publishable
key made in the database, a GET from the website's origin, dates and
distances):

- `tests/public-api/public-events.test.ts` (16):
  - the listing rule: an event with every rule holding is listed; each
    broken alone leaves it out (private, switch off, plan off, draft,
    finished, cancelled, archived, organisation suspended, archived or
    internal, no share token, no days, only archived days); the plan read
    live and the organisation's own (a custom tier gives it to Free and the
    Celebrate tier losing it takes its events off); a switch, visibility,
    cancellation or suspension after listing is gone on the next read; a
    multi-day event listed until its last day ends, a day ending later
    today counting; behind `publicEvents`;
  - the order: with coordinates and no q, rings outwards and soonest within
    (8 km in 10 days before 5 km in 30), then beyond 100 km, then online and
    unlocated events soonest first, with `distanceKm` and `ringKm` only on
    located ones; q replacing it with soonest, the distance still shown; no
    location or a region: soonest, no distance; the distance to the nearest
    day not yet ended (not an ended one 1 km away); the next day not yet
    ended decides soonest; the start time breaks a same-date tie;
  - the search: name, description, venue and area; case and accents aside
    ("creme" finds "Crème", "CAFE" finds "Café"); every word; `%` literal;
    the street never searched; region over the area only; bad parameters
    400 with no public caching;
  - paging: 25 by default, pages in order with the total;
  - the item: its exact keys and values (picture, URL, format, admission,
    days with labels, venue name, derived area, `ended`), and none of the
    street, postcode, online link, coordinates, organisation id, day ids or
    description; format and admission for paid, closed and open events;
    `SHARE_BASE_URL` followed; no picture is null.
- `tests/public-api/public-vendors.test.ts` (8): only organisations with
  `publicVendorListing` (Elevate, and a custom tier on Free) and never
  platform-level or marketplace-only vendors, though the app finds all
  four; read live; **the same results as in-app** (`/api/vendors/browse`)
  for seven inputs (q, coordinates, radius, category, two categories with
  coordinates, region, a second page), once the website-ineligible vendors
  are removed: the same items, order, distances, rings and totals; hidden
  and archived vendors in neither; coordinates rounded before the search
  (the app's answer for the rounded point); always paged; the app's 400s;
  off with `vendors` (404 on the three vendor routes); the profile equal to
  the app's, with services and products, the website and contact only when
  shown, never the address; its distance; the 404s (off the listing plan,
  platform-level, hidden, archived, unknown), the app still finding the
  first two; the categories equal to the app's list.
- `tests/public-api/public-guards-cache.test.ts` (8): every read refuses no
  key, a wrong key and a revoked key (401) and another origin or none
  (403), and passes a valid key from its origin; `publicWebsite` off: 404
  on every route; the per-visitor limit applies to the reads, a 429 with no
  public caching; writes to the public routes aren't routes (404); every
  answer's `Cache-Control: public, max-age=60` and `Vary: X-Api-Key`, ping
  still `no-store`; the server cache reused while fresh at the same rounded
  point, read afresh at another point, other parameters or after expiry;
  capped at 60 seconds whatever is configured, 0 off; refusals never cached.
- `tests/event/ticket-18-share-token.test.ts` (4): switching on makes a
  64-hex token when none, the event then listed with its page URL and the
  organiser's share link the same; switching off and on keeps it; a shared
  token kept; a re-send while on with none makes one; a refused switch
  (private, off the plan) or switching off makes none; the backfill
  migration's SQL run on 40 events: each a distinct 64-hex token, an
  existing token and an event not switched on untouched, and every digit
  random (the 13th and 17th, where a UUID's fixed digits sit, vary).

Round 1's `ticket-18-event-switches.test.ts` passes unchanged.

**Revert-and-fail.** 58 mutations of the source and the migration, each
applied alone and its test file run (`r2-mutations.json`); `src` and the
migration checked identical to snapshots afterwards, and no rows left over.
57 failed tests:

- V1–V36 (events): each listing rule dropped (private, the switch, status,
  finished, archived, the token with both layers removed, suspended,
  archived and internal organisations, the plan, the plan's public events
  in place of `publicEventsOnWebsite`, `publicEvents`); the order (q not
  replacing distance, no rings, no-distance events first, ended days'
  distance, the first day for soonest, date only); the search (no
  description, venue or area, accents significant, the street searched,
  region matching the name, any word enough); the item (the address,
  coordinates or online link in it, the raw address as the area, admission
  and format wrong, no card picture, the exact distance); not paged;
  coordinates not rounded; category or radius ignored.
- W1–W8 (vendors): the app's audience for the search or the profile; the
  vendor routes or categories without the `vendors` flag; coordinates not
  rounded; not paged; the 404 without its code.
- G1–G7 (guards and cache): no Cache-Control; no Vary; the 60-second cap
  removed; TTL 0 not off; the cache key ignoring the parameters; the reads
  without the key gate or without `publicWebsite`.
- S1–S7 (share token): no token on switching on; a shared token replaced;
  only on a change; the backfill as two UUIDs joined (fixed digits); one
  token for every row; events not switched on touched; existing tokens
  replaced.

One survives by design: **V6a**, the share-token condition removed from
the query only, because the code still leaves such an event out (the
safety net is the second layer; V6, both removed, is caught).

**Checks.** `npx tsc --noEmit` clean. `npm run db:check-drift`: no drift (the
migration is data only). Full suite (2026-12-23, 23:17 to 23:40 SAST, in a
copy of the tree with a test `.env` holding no real keys, on mains power,
kept awake, no sleep events in that window): 227 files, 2,419 tests:
2,407 passed, 10 skipped, 2 failed, the known `tests/auth/db-guard.test.ts`
pair.

## Notes for the frontend (the website rounds)

- **Calls** go to `<API>/public/v1/...` from the browser with the
  environment's publishable key in `X-Api-Key` (made by a super admin at
  `/api/admin/api-keys` for that site's origin). `docs/public-api.md` has
  every route, parameter, field and error.
- **Events** (`GET /public/v1/events`): `q`, `latitude` and `longitude` (or
  `region`), `page`, `pageSize`. Without `q` and with a location, show the
  rings as headings ("Within 10 km", …, then "Further away", then events
  with no distance, e.g. "Online and other events"); with `q`, a plain list
  by date with each distance. Link each card to `url` as it is (it opens
  the event's public page, the registration or ticket page). Show
  `cardImageUrl` or the app's default card. `admission` decides the label
  ("Tickets", "Register", "Free"); the page shows whether registration or
  sales are open right now. `days[].ended` lets a multi-day event in
  progress show its remaining days. Times are wall-clock UTC values: show
  them as they are (STEERING "Dates").
- **Vendors** (`GET /public/v1/vendors`, `/vendors/:id`,
  `/public/v1/categories`): exactly the app's search parameters and
  listing shapes, so the app's vendor cards and profile can be reused.
  `email`, `phoneNumber` and `website` appear only when the vendor chose to
  show them. `operatingSchedule` isn't there yet (ticket 16 Round 8).
- **Paging:** always `page` plus `pageSize` (25 by default, at most 100);
  read `page.total`.
- **Freshness:** answers may be up to about 2 minutes old. A super admin or
  organiser checking a change on the website should expect that.
- **Off states:** each route answers 404 `Route not found` while its
  feature is off (`publicWebsite`; `publicEvents` for events; `vendors` for
  vendors and categories): show the section as unavailable, not an error.
- **Control centre:** switching "Show on e-velope's website" on now also
  makes the event's share link if it had none; nothing to change on screen.

## Open items / next

- **Deploy:** `prisma migrate deploy` (via Render) on dev, staging and
  production for `20261223230000_ticket_18_share_token_backfill`, before or
  with this code. Production keeps `publicWebsite` in `FEATURES_DISABLED`
  until ticket 18 launches (Round 1).
- **Backlog (Levy):** `GET /api/public-events/:shareToken` doesn't check
  the organisation's state or plan, so a suspended organisation's event page
  still loads by its link. Not this round.
- **Later:** `operatingSchedule` on the vendor profile once ticket 16 Round
  8 (service hours) merges (the engine's listing is where it goes, so the
  app and the website get it together).
- **Scale:** the events listing reads every listed upcoming event (with its
  days and card design) and resolves each organisation's plan per search;
  the server cache makes that at most once a minute per distinct search.
  Fine at today's numbers; with thousands of listed events, order and page
  in SQL. The cache is per instance, in memory, like the rate limits.
- **Sync:** the frontend's `STEERING.md` copy gets this changelog's index
  line and the new project rule.
