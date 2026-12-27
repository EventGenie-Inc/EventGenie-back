# Ticket 18, upcoming events and vendors on the public website: Round 4b (backend), place search

## Ticket and round

Ticket 18: e-velope's public website shows upcoming events and vendors.
Round 4b, backend: visitors can pick any place in South Africa and search
events and vendors by distance from it.

## Branch

`feat/ticket-18-public-places`, from `dev` (6ff7431, up to date with
`origin/dev`), in its own worktree.

## Status

Done. Committed and merged into `dev` from the worktree, as the brief asks.

## Brief

As given (2026-12-27), in short.

1. Audit first: how the signed-in app uses HERE, and whether the public
   events and vendors already take a location.
2. `GET /public/v1/places/suggest?q=` (minimum 2 characters): HERE
   autocomplete limited to South Africa, up to 8 `{ id, label, lat, lng }`,
   coordinates resolved on the server (by lookup if autocomplete doesn't
   give them). Publishable key, the same origin rules, a tighter limit per
   visitor (for example 30 a minute), answers cached for a day by normalised
   query. The HERE key never reaches the browser.
3. HERE errors or timeouts (for example 3 seconds): a calm 503 with a code,
   never HERE's own message.
4. If `/public/v1/events` or `/vendors` don't take a location with the
   rings, add it (the in-app ranking code).
5. Analytics unaffected. `docs/public-api.md` updated.

**Tests** (revert-and-fail), HERE mocked: the shape, South Africa only, the
cache, the rate limit, key and origin refusals, a timeout, the HERE key in no
answer. The full suite (only the 2 known db-guard failures) and `npm run
db:check-drift`.

## Audit summary

- **The app's HERE use** goes through the backend: `GET
  /api/geocoding/autosuggest` and `/lookup` (signed in, any role), with
  `HERE_API_KEY`, server only. It uses HERE's Autosuggest endpoint, hard
  filtered to `countryCode:ZAF`. Suggestions: at least 3 characters, kept 5
  minutes in memory, 20 a minute per user. Lookup: neither a cache nor a
  limit. A HERE failure is a 502 with our own message.
- **HERE's Autocomplete endpoint gives no coordinates**; Autosuggest does, on
  its places (HERE's API reference, read 2026-12-27).
- **`/public/v1/events` and `/vendors` already take a location**, as
  `latitude` and `longitude` (not `lat` and `lng`), rounded to 2 decimal
  places, with `distanceKm` and `ringKm` (10, 30, 50, 100 km, then null) from
  the in-app engine's `ringOf`. Nothing to add.
- No migration needed.

## Decisions

- 2026-12-27 · Levy · The brief's decisions above.
- 2026-12-27 · Claude (for Levy to confirm), details:
  - **Autosuggest, not Autocomplete:** what the app uses, and one HERE call
    for most searches instead of up to 9. A place without coordinates is
    looked up.
  - **30 a minute per visitor, apart from the 60 for reads**, like the
    beacon's: typing a place never blocks the listings. It still counts
    towards the key's own limit.
  - **3 seconds in all**, the lookups included.
  - **A place whose lookup fails** is left out, and that shorter answer isn't
    kept for the day. Only when nothing is left is it a 503.
  - **No `lat` / `lng` on the search routes:** `latitude` and `longitude`
    stay the only names; the docs say how to pass a place on.
  - The app's own geocoding routes keep their behaviour.

## Changes

- **`src/modules/public-website/public-places.service.ts`** (new): the
  route's guard and limit, the query's normalising (letter case, spacing), the
  day's cache (in memory, one instance, at most 5,000 queries, the least
  recently used dropped first; visitors asking the same at once share one
  call), and the 503 `PLACES_UNAVAILABLE`.
- **`src/shared/geocoding/here.client.ts`**, `here.types.ts`:
  `hereSuggestPlaces`, sharing the app's Autosuggest request and lookup, under
  one deadline.
- **`src/modules/api-key/public-api.router.ts`**: the route.
- **`docs/public-api.md`**: the route, its limit, the 503, the cache.
- **`STEERING.md`**: a project rule, the index line.
- No migration, no new setting: it uses the existing `HERE_API_KEY`.

## Tests

New: `tests/public-api/public-places.test.ts` (16), with HERE mocked at
`fetch`: the exact shape and at most 8, lookup for a place without
coordinates, a failed lookup, South Africa only, nothing found, under 2
characters, no analytics; the cache (case and spacing, a day, two at once);
key, origin and feature refusals with no HERE call, the visitor's limit apart
from their reads, the key's limit; every kind of HERE failure, a hanging HERE
and a hanging lookup; the HERE key in no answer's body or headers.

**Revert-and-fail.** 32 mutations of the source, each alone, in copies of the
tree: all caught.

**Checks.** `npx tsc --noEmit` and `npm run typecheck:tests` clean. `npm run
db:check-drift`: no drift. Full suite: (2026-12-27, 08:48 to 08:58
SAST, mains power, kept awake, no sleep event, a test `.env` with no real
keys): 246 files, 2,719 tests: 2,707 passed, 10 skipped, 2 failed, the known
`tests/auth/db-guard.test.ts` pair. Run as four shards at once, each on its
own freshly migrated database, with `tests/public-api/api-keys.test.ts` (its
load test) alone after them.

HERE itself was never called: the tests use no real keys.

## Notes for the frontend

- `GET /public/v1/places/suggest?q=` → `{ status: 'ok', data: [{ id, label,
  lat, lng }] }`. Send `lat` as `latitude` and `lng` as `longitude` to
  `/events` or `/vendors`; `lat` and `lng` are ignored there.
- Wait about 300 ms after typing stops, and don't ask under 2 characters (400).
- 503 `PLACES_UNAVAILABLE` or 429 `API_KEY_RATE_LIMITED`: say so quietly and
  leave the rest of the page working.

## Open items / next

- Check it once against the real HERE on dev after deploying.
- The website's round: the place picker.
- **Sync:** the frontend's `STEERING.md` copy gets this changelog's index
  line and the new project rule.
