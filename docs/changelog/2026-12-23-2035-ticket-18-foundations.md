# Ticket 18, upcoming events and vendors on the public website: Round 1 (backend), foundations

## Ticket and round

Ticket 18: e-velope's public website shows upcoming events and vendors.
Round 1, backend: the foundations. A public API with keys (a publishable
key for the website), two plan settings, the event's two switches in the
control centre, and the dashboard's vendors on the website. No public data
routes yet (Round 2).

## Branch

`feat/ticket-18-foundations`, from `dev` (f773b55, up to date with
`origin/dev`, ticket 16 merged).

## Status

Done. Approved by Levy with one change (the per-key rate limit a field on
the key, below), committed on `feat/ticket-18-foundations` and merged into
`dev`. The full suite passes except the 2 known `db-guard` failures; the
related suites pass after the change; no drift; both migrations are
applied to the local `evelope_test` only.

## Brief

As given (2026-12-23), in short.

**Decided by Levy:** the website reads e-velope data through a public API
with keys, never by bypassing sign-in. It uses a publishable key: public
data only, rate-limited, working only from e-velope's own domains; secret
keys for real integrations come later on the same design. Events appear on
the website only when the event is Public, its own "Show on e-velope's
website" switch is on, and its organisation's plan allows it (on from
Celebrate up by default, configurable per tier and custom tier). Vendors
appear only when their organisation's plan has the public vendor listing
(on for Elevate by default, configurable per tier and custom tier, so a
custom plan can have it without Elevate); Round 6's visibility rules still
apply. Both switches live in the control centre.

**Audit first** (report, then stop if anything doesn't fit): (1) how an
event's Public/Private is set today (Edit event), its rules and checks, and
what changes on the public page and registration link; (2) how plan
settings are added and resolved (`effective-plan.util.ts`,
`PLAN_LIMIT_KEYS`, tier and custom-tier editing, `/api/config/plans`); (3)
anything like API keys, how CORS and rate limiting are set up, and which
domains the website runs on; (4) where the dashboard's vendor counts are
built (Round 6).

**Build.** (5) API keys: an additive table (name, kind PUBLISHABLE now and
SECRET reserved, a hashed key with a short visible prefix, allowed origins,
created by, created at, last used at, revoked at); super admin routes to
create (the full key shown once), list (prefix only) and revoke, all
audited; a middleware for public routes accepting a valid unrevoked key
from a header, checking a publishable key's Origin against its allowed
origins, rate-limiting per key and recording last use; one harmless
`GET /public/v1/ping`. (6) Two plan settings added like the others,
audited, resolved through `effective-plan.util.ts`: `publicEventsOnWebsite`
(Celebrate and Elevate) and `publicVendorListing` (Elevate), on
`/api/config/plans`. (7) A control-centre endpoint for Public/Private in
place with exactly Edit event's rules (shared code), and an additive
`showOnWebsite` on the event (default false), settable only while Public
and allowed by the plan, cleared on going Private; both audited the way
event edits are. (8) The dashboard's vendors block gains `onWebsite`.

**Tests** (revert-and-fail): keys (shown once, stored hashed, revoked and
wrong keys refused, the origin check, the rate limit, last used, super
admin only); both plan settings with custom tiers; visibility in place
matching Edit event; `showOnWebsite` refused when Private or not on the
plan and cleared on going Private; the `onWebsite` count. Full suite on
mains power, kept awake (only the 2 known db-guard failures),
`npm run db:check-drift`, a test `.env` with no real keys.

## Audit summary

1. **Public or private today.** `Event.visibility` (`PUBLIC` | `PRIVATE`,
   default `PRIVATE`). Set at create (`POST /api/events`, the wizard's
   materialize, duplicate) and changed only by an event edit:
   `PUT /api/events/:id` and the wizard's edit mode, `PUT /api/events/:id/full`
   (the frontend's "Edit event"). Both run the same checks, written once in
   `event.service.ts`: `assertEventFieldsValid`, then
   `assertEventUpdateAllowed` (`publicEvents` off: a change to public is 422
   before any plan check; ticket sales: a paid event stays public, 422
   `TICKET_SALES_PUBLIC_ONLY`; the plan: only a CHANGE to public is held to
   `publicEventsEnabled`, resolved by `resolveEventPlan`, so a pass or grant
   counts; 403 with the tier wording), then the host name every edit asks
   for (`assertHostNamePresentAfterEdit`), all scoped and locked like every
   event write (`eventService.getById`). No status rule: drafts, published,
   cancelled and finished events can all change. Public events have no
   organiser-built list (import, add and send are refused); a public event
   gets a share link (`GET /:id/share-link`, published and public only) to
   the registration page (`/api/public-events/:shareToken`, 404 unless
   public). Making an event private kills its link at once (the page and
   registration 404 on a non-public event; the token is kept, so making it
   public again revives the same link), the RSVP domain check stops
   applying, and its link preview falls back. An existing guest list is
   untouched either way.
2. **Plan settings.** One list each in `effective-plan.util.ts`:
   `PLAN_LIMIT_KEYS` (numbers) and `PLAN_SWITCH_KEYS` (booleans). Every
   resolution reads through those lists: a standard tier's
   `SubscriptionTierConfig` row (`planValuesFromConfig`, with a no-row
   fallback: limits unlimited, switches off, and the capability settings in
   `tier-capabilities.util.ts` their own rule), a custom tier's row, and
   "more generous wins" for passes and grants. A new switch needs: columns
   on both tables (a migration that sets each tier, existing custom tiers
   too), the two lists, the standard tier's DTOs, repository and type check
   (`subscription-tier-config.service.ts`, audited `TIER_CONFIG_UPDATED`),
   the custom tier's input and label (audited `CUSTOM_TIER_UPDATED`), `/me`'s
   `planSettings` (`plan-settings.util.ts`, left out while its feature is
   off), the event plan view (organisation-wide settings left out), and the
   seed. `eventCalendarEnabled` (7 Dec) was the template.
   `GET /api/config/plans` (`subscription-plans-public.ts`) gives each
   standard plan's prices and a chosen list of limits
   (`PUBLIC_PLAN_LIMIT_KEYS`), no switches yet, cached 5 minutes.
3. **Keys, CORS, rate limits, domains.** Nothing like an API key exists
   (Cloudinary's and other providers' keys only). CORS is app-wide in
   `app.ts`: a browser origin must be `FRONTEND_BASE_URL`'s or in
   `ALLOWED_ORIGINS`, else 403; requests with no Origin pass; no
   credentials. Rate limiting is `express-rate-limit`, in memory, one
   limiter per purpose (`rate-limit.middleware.ts`), behind
   `trust proxy = 1` (Render). The website is the same Angular app, built
   client-side only (Firebase hosting, `index.csr.html`), so its calls come
   from the browser with an Origin: `https://www.e-velope.co.za` on
   production (`www` is canonical; the apex and `evelope` domains redirect
   to it), `https://staging.e-velope.co.za`, `https://dev.e-velope.co.za`
   (dev's `FRONTEND_BASE_URL`), and `http://localhost:4200`. Its APIs:
   `prod.api.e-velope.co.za`, `e-velope-staging.onrender.com`,
   `dev.api.e-velope.co.za`.
4. **The dashboard's vendor counts.** `GET /api/admin/stats`
   (`admin-console.service.ts`'s `stats`): `vendors: { total, listed,
   hidden, archived }`, each `vendorAdminRepository.countSpaces(state)`, the
   super admin's vendors list's own rule. Round 6 left room for "on the
   website" there. The visibility rules are the discovery engine's
   (`vendor-discovery.ts`): listed, not archived, organisation neither
   archived nor suspended and its plan with the marketplace,
   platform-level spaces found, the vendors feature on.

Nothing didn't fit, so the build went ahead; the points below are my
calls, for Levy to confirm.

## Decisions

- 2026-12-23 · Levy · The brief's decisions above (public API with keys; a
  publishable key for the website; the three conditions for an event; the
  plan setting for vendors, Round 6's rules kept; both switches in the
  control centre).
- 2026-12-23 · Levy · Round 1 approved, with one change: a website shares
  one publishable key across all its visitors, so a fixed per-key limit of
  600 a minute would throttle the whole site. The per-key limit is a field
  on the key, `rateLimitPerMinute`, default 10,000 requests a minute, set
  by the super admin when making or changing a key, audited. The
  per-visitor limit stays 60 a minute. Production lists `publicWebsite` in
  `FEATURES_DISABLED` until ticket 18 launches.
- 2026-12-23 · Claude, on Levy's change: a whole number from 1 to
  1,000,000 (422 `API_KEY_RATE_LIMIT_INVALID`); changed by
  `PATCH /api/admin/api-keys/:id` with `name` and/or
  `rateLimitPerMinute` (the origins and kind stay fixed for a key's life:
  make a new key to change them); a revoked key can't be changed (409);
  sending the values it already has records nothing; audited
  `API_KEY_UPDATED` with `{ apiKeyId, keyPrefix, changes: { field: { from,
  to } } }`. The key is read on every request, so a change applies at
  once. A separate additive migration
  (`20261223221000_ticket_18_api_key_rate_limit`), so the first one stays
  as it was applied.
- 2026-12-23 · Claude (for Levy to confirm):
  - **A feature flag, `publicWebsite`** (STEERING: every new optional
    feature registers one). Off: `/public/v1` is 404 for everyone, the
    event's website switch is 404, the two settings are left out of `/me`
    and `/api/config/plans`, and the dashboard counts 0 vendors on the
    website. The key routes are behind it too (a super admin passes, as
    everywhere). Nothing is deleted while it's off.
  - **The key.** `evl_pk_` and 43 random base64url characters (32 bytes);
    stored as its SHA-256 (as device tokens are: unguessable, so a slow
    hash buys nothing), with its first 14 characters as the visible prefix.
    The header is `X-Api-Key`. Only PUBLISHABLE keys can be made (SECRET is
    a 422, and a SECRET key that somehow existed is refused as invalid).
    Never deleted; revoking twice is a 409.
  - **Allowed origins** are exact origins (no path, no trailing slash, 1 to
    10, duplicates dropped) and must each be one this server's CORS check
    already allows (`FRONTEND_BASE_URL`'s or `ALLOWED_ORIGINS`), since no
    other origin could ever reach the API. That rule moved from `app.ts` to
    `shared/utils/allowed-origins.util.ts`, unchanged. `/public/v1` sits
    behind the same app-wide CORS check; letting other organisations'
    websites call it (with secret keys or not) would need its own CORS,
    later.
  - **A request with no Origin is refused** for a publishable key (the
    website calls from a browser). The Origin proves nothing outside a
    browser: a publishable key is public by design and reads only public
    data; the rate limits are what bound it.
  - **Two limits, both per key**, per minute, in memory like every limiter
    here: one caller (an IP) on a key, 60 (`PUBLIC_API_RATE_LIMIT_PER_IP`),
    so one visitor can't spend the whole website's budget, then the key as
    a whole, its own `rateLimitPerMinute` (Levy's change above; at first a
    fixed 600). Refused requests (a bad key or origin) don't count. 429
    `API_KEY_RATE_LIMITED`.
  - **Last used** is written at most once a minute per key, on a request
    that passed every check; failing to write it never fails the request.
  - **Audit:** `API_KEY_CREATED` (id, name, kind, prefix, origins) and
    `API_KEY_REVOKED` (id, name, prefix), platform-wide, in the same
    transaction as the change; never the key or its hash. The catch-all
    adds nothing on top.
  - **Plan settings:** `publicEventsOnWebsite` is a capability like the
    calendar: with no row, on except Free and Spark. `publicVendorListing`
    is off with no row, like invitation designs (no tier named in code).
    Existing custom tiers: `publicEventsOnWebsite` on where public events
    are on (as the calendar's migration switched existing tiers on),
    `publicVendorListing` off (it lists vendors by itself, with no
    per-vendor switch, so it waits for the super admin). New custom tiers
    start with both off. Both are the **organisation's**: read from the
    tenant's plan (`resolveTenantPlan`), so an Event Pass or a grant never
    gives them, and they are left out of an event's `plan.settings`.
  - **`/api/config/plans`** carries both switches per plan beside the
    limits (the brief's "like the other plan numbers"; they are booleans).
  - **Visibility in place** (`PUT /api/events/:id/visibility`) calls
    `eventService.update` with only `{ visibility }`, so it runs Edit
    event's code itself, the host-name rule included, and gives the same
    answer as `PUT /api/events/:id`. A value other than `PUBLIC` or
    `PRIVATE` is a 422 `EVENT_VISIBILITY_INVALID` (an edit sending one
    reaches the database).
  - **`showOnWebsite` off on going private, by every path**: the event
    repository's update clears it whenever it writes `PRIVATE`, so
    `PUT /:id`, the full update and the switch all do. Going public again
    leaves it off.
  - **The website switch** (`PUT /api/events/:id/website`): on only while
    PUBLIC (422 `EVENT_WEBSITE_PUBLIC_ONLY`), `publicEvents` on (422), and
    the organisation's plan has `publicEventsOnWebsite` (403
    `EVENT_WEBSITE_NOT_ON_PLAN`, the tier wording). Off is always allowed.
    Only a change is checked: re-sending on after the plan lapsed saves
    (Round 2's reads must check the plan, the visibility and the switch
    each time). No status rule: a draft can be switched on ahead of
    publishing; Round 2 decides which events are "upcoming". The write is
    conditional on the event still being public and live, so a change to
    private racing it can't leave a private event switched on.
  - **"Audited the way event edits are":** an organiser's event edit isn't
    in the audit log (only `updatedBy`); a super admin's is, by the
    catch-all (`API_WRITE`, against the event's organisation). Both
    switches do exactly that, nothing more.
  - **`onWebsite`** comes from the discovery engine's new `WEBSITE`
    audience, so it is exactly what Round 2's listing will hold: Round 6's
    rules, plus the organisation's plan with `publicVendorListing`, with
    `publicWebsite` on. A platform-level space (no organisation) has no
    plan to give it, so it isn't on the website (it stays in the app's
    discovery). It is a part of `listed`, not a fifth state; 0 while
    `vendors` or `publicWebsite` is off.
  - The migration is dated `20261223203500` (this round's start).

## Changes

- **Migration** `20261223203500_ticket_18_foundations` (additive):
  `publicEventsOnWebsite` and `publicVendorListing` on
  `SubscriptionTierConfig` and `CustomTier` (default false; set per tier as
  above); `Event.showOnWebsite` (default false, no event switched on); the
  `ApiKeyKind` enum and the `ApiKey` table (unique `keyHash`, index on
  `createdAt`, `createdByUserId` to `User`). Applied to the local
  `evelope_test` on 2026-12-23. Dev and production need
  `prisma migrate deploy` before this code runs there.
- **Migration** `20261223221000_ticket_18_api_key_rate_limit` (additive,
  Levy's change): `ApiKey.rateLimitPerMinute`, `INTEGER NOT NULL DEFAULT
  10000`. Applied to the local `evelope_test` on 2026-12-23.
- **`src/shared/features/feature-flags.ts`**: `publicWebsite`.
- **Plan settings**: `effective-plan.util.ts` (both in `PLAN_SWITCH_KEYS`;
  `publicEventsOnWebsite` a capability), `tier-capabilities.util.ts` (its
  no-row rule), `plan-settings.util.ts` (on `/me`, under `publicWebsite`),
  `event-plan-view.util.ts` (left out of an event's settings),
  `subscription-tier-config.{service,repository,type}.ts` (create, edit,
  type check, labels), `custom-tier.{service,types}.ts` (labels, input),
  `subscription-plans-public.ts` and `feature-config.router.ts`
  (`/api/config/plans`), `prisma/seed-steps.ts`.
- **`src/modules/api-key/`** (new): `api-key.types.ts` (codes, views,
  `req.apiKey`), `api-key.repository.ts`, `api-key.service.ts` (create,
  list, change, revoke, audited), `api-key.router.ts`
  (`/api/admin/api-keys`), `api-key.middleware.ts` (`publicApiGuard`:
  key, origin, the caller's limit and the key's own, last use), `public-api.router.ts` (`/public/v1`, `GET /ping`).
- **`src/shared/utils/allowed-origins.util.ts`** (new): CORS's origin rule,
  moved from `app.ts` unchanged. `app.ts` mounts the two routers.
- **`src/modules/admin-audit/admin-audit.types.ts`**: `API_KEY_CREATED`,
  `API_KEY_UPDATED`, `API_KEY_REVOKED`.
- **Events**: `event-switches.service.ts` (new; the two switches),
  `event.router.ts` (`PUT /:id/visibility`, `PUT /:id/website`),
  `event.repository.ts` (`showOnWebsite` cleared on `PRIVATE`;
  `setShowOnWebsite`, conditional).
- **Vendors and the dashboard**: `vendor-discovery.ts` (the `audience`
  option, `WEBSITE`; `countDiscoverableVendors`; the visible-candidates
  step shared), `admin-console.{service,types}.ts` (`vendors.onWebsite`).
- **Existing tests changed for the new settings and flag**:
  `feature-registry.test.ts` (the new flag), `tenant-me-plan-settings.test.ts`
  (`/me`'s two new settings), `ticket-14-public-plans.test.ts` and
  `ticket-14-round-7c-reads.test.ts` (`/api/config/plans`'s keys),
  `ticket-14-free-plan.test.ts` (the Round 2 migration's column list
  compared without the two columns added after it).

## Tests

New files (63 tests):

- `tests/public-api/api-keys.test.ts` (23): the key is shown once (in the
  201 only; the list and the revoke show the prefix), stored as its
  SHA-256 and never raw; name, kind and origin checks (SECRET 422, an
  origin with a path or trailing slash, one CORS doesn't allow); revoke,
  a second revoke 409, an unknown id 404; both audited, never with the
  key; super admin only (a tenant admin gets 404); `/public/v1/ping` with
  no key, a wrong key, a revoked key, a SECRET key, no Origin, another
  origin; the per-caller and per-key limits (each key its own budget,
  refused requests spend nothing); last use recorded, at most once a
  minute, never on a refused request; the `publicWebsite` flag. After
  Levy's change: the default 10,000 in the answer, the row, the list and
  the audit; a key made with its own limit; bad limits refused (0,
  negative, fractions, strings, null, booleans, over 1,000,000); changing
  the limit and name (audited with what changed, the same values
  recording nothing, bad values, an empty change, a revoked key 409, an
  unknown key 404, super admin only); the per-key limit from the key
  (each key its own); the per-visitor default of 60; 605 requests from 11
  visitors on a default key all pass (a fixed 600 would throttle them); a
  change to a key's limit applying at once.
- `tests/plans/ticket-18-plan-settings.test.ts` (12): the migration is
  additive and sets each tier and existing custom tiers; the seed; the
  no-row fallback; `/me` per plan (left out with `publicWebsite` off); a
  custom tier overriding its billing tier both ways, until it ends; both
  settings on a standard tier's create and edit and a custom tier's
  (type-checked, audited); `/api/config/plans` (both switches, left out
  with the flag off); an event's `plan.settings` leaves both out and an
  Event Pass doesn't give them.
- `tests/event/ticket-18-event-switches.test.ts` (25): visibility in place
  gives the same status, code and stored result as `PUT /:id` and the
  full update for every case (public events off, the plan, a pass
  raising it, paid tickets, the host name, another organisation's event,
  an archived one, a bad value); the website switch refused while
  Private, with `publicEvents` off, and off the plan (the organisation's
  plan, not a pass); off always allowed; a re-send after the plan lapsed
  saves; the plan read live; the conditional write holds against a race;
  going Private clears it by all three paths, an edit that stays Public
  or a refused change to Private keeps it; `updatedBy` recorded; scope
  (another organisation, archived, a vendor); the flag; a super admin's
  switch audited by the catch-all. The key tests also cover a browser's
  preflight sending `X-Api-Key` from an allowed site.
- `tests/admin-console/ticket-18-on-website.test.ts` (3): `onWebsite`
  counts the listed, findable spaces whose organisation's plan has
  `publicVendorListing`, and nothing else (Round 6's exclusions); follows
  the plan live; 0 with `vendors` or `publicWebsite` off while the other
  counts stay.

Existing tests changed: see Changes.

**Revert-and-fail.** 56 mutations of the source, each run against the new
files (`mutations.json`, run by a script that restored `src` after each
one; `src` checked identical to a snapshot afterwards). 55 failed tests:
K1–K23 (keys: hashing, the prefix, revoked, SECRET, the origin, no
Origin, origins CORS doesn't allow, exact origins, both limits and their
order, last use, super admin only, the audit and what's in it, a second
revoke, the flag, the list), P1–P11 (settings resolved, the no-row rule,
custom tiers, type checks, the flag on `/me` and on
`/api/config/plans`, the event plan view, standard tier create and
edit), E1–E13 (the visibility switch going round Edit event's code or its
plan check, clearing on Private, the website's Public-only rule with both
layers removed or the write's condition alone (E4, E4b), the plan, the
organisation's plan rather than the event's, `publicEvents`, re-sends,
the flag, the value check, roles, `updatedBy`, archived events), D1–D7
(`onWebsite` without the listing setting, the marketplace, the flag or
Round 6's rules, with platform-level spaces, the app's audience used, the
app's discovery changed). One survives by design: **E4a**, the service's
Public-only check removed, because the conditional write still refuses
it (it is the second layer). E13 survived the first run (the final read
404s even when the write had happened): the test now checks the stored
value, and the mutation fails it. K16's run left the key a tenant admin
could then make (and so that admin and their organisation) in
`evelope_test`, which failed "only the super admin manages keys" in the
first full run: the leftovers were removed, the test's cleanup now
removes keys the tenant admin made, and its check counts only this run's
keys.

After Levy's change, 13 more mutations (`rl-mutations.json`), all
caught: R1 the per-key limit a fixed 600 again, R2 a key's own limit
ignored on create, R3 a default of 600, R4 a change not audited, R5 and
R5b the limit unchecked or its upper bound unchecked, R6 a revoked key
changeable, R7 the key's limit not carried on the request, R8 the same
values recorded as a change, R9 the created entry without the limit, R10
a name change ignored, R11 the per-visitor default no longer 60, R12 the
list without the limit. `src` checked identical to a snapshot afterwards,
and no rows left in `evelope_test`.

**Checks.** `npx tsc --noEmit` clean. `npx prisma validate` OK.
`npm run db:check-drift`: no drift. Full suite (a copy of the tree with
a test `.env` holding no real keys, on mains power, kept awake, no sleep
during the run): 223 files, 2364 passed, 10 skipped, only the 2 known
`db-guard` failures (13.7 minutes). The first full run also failed the
key test above (leftovers, now fixed). After Levy's change: `tsc` clean,
no drift, and the related suites (public API, plans, tenant, admin
console, custom tiers, feature flags, config, errors, events, the full
update, public events, vendors, the calendar, subscriptions, share
previews) in the same no-real-keys copy: 97 files, 1023 tests, all
passed.

## Notes for the frontend

- **The flag.** Everything here is behind `publicWebsite` (on in dev and
  in tests). `/me` leaves `planSettings.publicEventsOnWebsite` and
  `planSettings.publicVendorListing` out while it's off; hide the website
  switch when the key is missing.
- **Control centre, visibility.** `PUT /api/events/:id/visibility`
  `{ visibility: 'PUBLIC' | 'PRIVATE' }`: the same rules, codes and answer
  (the event) as `PUT /api/events/:id`, so Edit event's handling of 422s
  and the 403 tier wording can be reused. A bad value: 422
  `EVENT_VISIBILITY_INVALID`. Going Private switches the website off in
  the answer.
- **Control centre, website.** `PUT /api/events/:id/website`
  `{ showOnWebsite: boolean }` answers the event. The event detail carries
  `showOnWebsite`. Refusals: 422 `EVENT_WEBSITE_PUBLIC_ONLY` (the event is
  Private), 422 with the public-events message while `publicEvents` is
  off, 403 `EVENT_WEBSITE_NOT_ON_PLAN` (the tier wording, as other plan
  refusals; read `planSettings.publicEventsOnWebsite` from `/me`, the
  organisation's plan, not an event's `plan.settings`, which leaves it
  out), 422 `EVENT_WEBSITE_INVALID` (not a boolean). Off is always allowed.
  Suggested: the switch disabled while Private, with a line saying why.
- **Super admin, plans.** The standard tier editor and the custom tier
  editor each gain two switches, `publicEventsOnWebsite` ("Events on
  e-velope's website") and `publicVendorListing` ("Vendors on e-velope's
  website"). `GET /api/config/plans` gives both per plan beside the
  limits, while the flag is on.
- **Super admin, API keys.** `GET /api/admin/api-keys` (newest first),
  `POST /api/admin/api-keys` `{ name, allowedOrigins: string[], kind?,
  rateLimitPerMinute? }` (201; `data.key` is the full key, **shown this
  once**: a copy box and a "you won't see it again" line),
  `PATCH /api/admin/api-keys/:id` `{ name?, rateLimitPerMinute? }` (200,
  the key; 409 `API_KEY_ALREADY_REVOKED` for a revoked key, 422
  `API_KEY_NOTHING_TO_UPDATE` with neither),
  `POST /api/admin/api-keys/:id/revoke` (409 `API_KEY_ALREADY_REVOKED`).
  Each key: `id, name, kind, keyPrefix, allowedOrigins, rateLimitPerMinute,
  createdBy { id, email }, createdAt, lastUsedAt, revokedAt, status
  ('ACTIVE' | 'REVOKED')`. The rate limit field: "Requests a minute (the
  whole website)", default 10,000, a whole number from 1 to 1,000,000 (422
  `API_KEY_RATE_LIMIT_INVALID`); each visitor is held to 60 a minute
  regardless. 422 codes:
  `API_KEY_NAME_REQUIRED` (1 to 60 characters), `API_KEY_ORIGINS_INVALID`
  (1 to 10 exact origins such as `https://www.e-velope.co.za`, each one
  this API's CORS allows), `API_KEY_KIND_INVALID`,
  `API_KEY_KIND_NOT_AVAILABLE` (SECRET).
- **The website.** Calls go to `/public/v1/...` with the key in the
  `X-Api-Key` header, from the browser (CORS reflects the header in the
  preflight; no cookies or sign-in). Only `GET /public/v1/ping` exists
  (`{ status: 'ok', data: { ok: true } }`). Refusals: 401
  `API_KEY_REQUIRED`, 401 `API_KEY_INVALID`, 403
  `API_KEY_ORIGIN_NOT_ALLOWED`, 429 `API_KEY_RATE_LIMITED` (standard
  `RateLimit-*` headers). A publishable key is public by design: it can
  sit in the website's environment file, one per environment (the
  allowed origins differ).
- **Dashboard.** `GET /api/admin/stats` `vendors.onWebsite`: a part of
  `listed`, not another state.

## Open items / next

- **Production: `publicWebsite` in `FEATURES_DISABLED` until ticket 18
  launches** (Levy). While it's listed, `/public/v1`, the event's website
  switch, the two settings on `/me` and `/api/config/plans` and the
  dashboard's count are all off for everyone but the super admin; nothing
  is deleted.
- **Deploy:** dev, staging and production need both migrations
  (`prisma migrate deploy` via Render) before this code runs; then a super
  admin makes one publishable key per environment with its website's
  origin(s), and sets its rate limit if 10,000 a minute doesn't fit.
- **Round 2 (public reads):** every read checks, at read time, the event's
  visibility, its `showOnWebsite` and the organisation's
  `publicEventsOnWebsite` (a lapsed plan or a re-sent switch must not
  show), and lists vendors with the discovery engine's `WEBSITE`
  audience. Which events are "upcoming" (status, dates) is Round 2's call.
- **Levy to confirm:** the decisions marked Claude above, especially
  existing custom tiers' values, platform-level spaces staying off the
  website, and no Origin refused. (The limits were settled by Levy's
  change.)
- **Later:** SECRET keys and CORS for other organisations' sites; the
  limits are in memory, per server (as every limiter here).
- **Sync:** the frontend's `STEERING.md` copy gets this changelog's index
  line, the new project rule and `publicWebsite` in "Feature flags" (not
  touched; this round was backend only).
