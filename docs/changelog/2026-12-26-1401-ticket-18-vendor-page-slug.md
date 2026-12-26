# Ticket 18, upcoming events and vendors on the public website: Round 4a (backend), pageSlug on the public vendors

## Ticket and round

Ticket 18: e-velope's public website shows upcoming events and vendors.
Round 4a, backend: the public vendor listing says whether the vendor's own
public page (`/v/<name>`, Ticket 21) is live, so the website can link to it.

## Branch

`feat/ticket-18-vendor-page-slug`, from `dev` (e36bcd5, up to date with
`origin/dev`), in its own worktree.

## Status

Done. Committed and merged into `dev` from the worktree, as the brief asks.

## Brief

As given (2026-12-26), in short.

1. `GET /public/v1/vendors` (each item) and `GET /public/v1/vendors/:id`
   include `pageSlug`: the vendor page's current name when the page is
   actually live (switched on, the organisation's plan has
   `vendorPublicPage`, the organisation active, the vendor visible),
   otherwise null. The same "is the page live" rule as
   `/public/v1/vendor-pages/:slug`: one shared function, not a copy.
2. No extra query per vendor (loaded with the listing). The public cache
   keeps working; a page switched off or a lapsed plan shows null within the
   cache window.
3. `docs/public-api.md` updated.

**Tests** (revert-and-fail): set when live; null for each reason it isn't
(off, plan, organisation inactive, vendor hidden); the renamed page's new
name; the listing's query count unchanged; the rest of the answer unchanged.
The full suite (only the 2 known db-guard failures) and `npm run
db:check-drift`. No migration expected; stop and report if one is needed.

## Audit summary

- The page's rule was in two halves: the switch and the name, written twice
  in `vendor-page.service.ts`, and the rest (listed, organisation active,
  plan, features) in the discovery engine's `PAGE` audience.
- The website's listing already resolves each organisation's plan once per
  search, and reads each vendor's row: both hold what `pageSlug` needs.
- A hidden vendor, or one whose organisation is suspended or archived, isn't
  in the listing at all, and its profile is 404. That stays so.
- No migration needed: `pageSlug` and `publicPageEnabled` exist.

## Decisions

- 2026-12-26 · Levy · The brief's decisions above.
- 2026-12-26 · Claude (for Levy to confirm), details:
  - **Always there:** `pageSlug` is `null`, never left out, when the page
    isn't live.
  - **The public website only:** the signed-in app's Browse, Nearby and
    vendor profile don't carry it, and `/vendor-pages/:slug` keeps its own
    `slug`, with no `pageSlug` inside `vendor`.
  - **"Organisation inactive" and "vendor hidden"** can't show as null: such
    a vendor isn't in the answer (as today), so its page name is never given.

## Changes

- **`src/modules/vendor/vendor-discovery.ts`**: `livePageSlug`, the one rule
  of whether a page is live and its current name; the plan half of each
  audience is one function too (`planFinds`). The website's listing gives
  `pageSlug` from the row and the plan it already loads. The switch and the
  raw name are never sent.
- **`src/modules/vendor-page/vendor-page.service.ts`**: the public page, the
  share host and the settings screen's `live` go through `livePageSlug`
  (`findLivePage`); their answers are the same.
- **`src/modules/api-key/public-api.router.ts`**: its description only.
- **`docs/public-api.md`**: `pageSlug` on both routes.
- **`STEERING.md`**: a project rule, the index line.
- No migration, no new route, no change to the cache.

## Tests

New: `tests/public-api/public-vendors-page-slug.test.ts` (10). Each case
checks the listing, the profile and `/vendor-pages/:slug` together, so the
two can't disagree:

- live: its name, with a location and without; renamed: the new name only;
- null: off (named or not), on with no name, off the plan, a custom plan
  lapsed (and back once restored); several vendors in one listing, each its
  own;
- hidden, archived, the organisation suspended or archived: not in the
  listing, 404 on the profile, the page name not given;
- the rest: exactly the app's listing plus `pageSlug`, field by field; the
  app's own answers have neither `pageSlug` nor the switch;
- queries: the same for 12 vendors as for 1, and as the app's search;
- the cache: the cached answer within 60 seconds, null after.

`public-vendors.test.ts` compares the website with the app: it now expects
`pageSlug` (null there) on top. Ticket 21's page, settings and share preview
tests pass unchanged.

**Query count, `dev` against this branch**, the same data: 7 queries for a search of
10 vendors and 7 for one profile, on both.

**Revert-and-fail.** 15 mutations of the source, each alone, in copies of the
tree: all caught (the switch, the plan or the audience's plan setting
ignored, the raw column sent, sent to the app too, left out when null, the
switch leaking, a query per vendor, one extra query, lost with a location, a
suspended or archived organisation found, the cache outliving a minute, the
page route skipping the search or the switch).

**Checks.** `npx tsc --noEmit` clean. `npm run db:check-drift`: no drift.
Full suite (2026-12-26, 14:01 to 14:09 SAST, mains power, kept awake, no
sleep event, a test `.env` with no real keys): 241 files, 2,657 tests: 2,645
passed, 10 skipped, 2 failed, the known `tests/auth/db-guard.test.ts` pair.
Run as four shards at once, each on its own freshly migrated database, with
`tests/public-api/api-keys.test.ts` (its load test) run alone after them.

## Notes for the frontend

- **Both routes:** `pageSlug: string | null` on each vendor, always there.
  Not null: link to `/v/<pageSlug>`. Null: no page to link to.
- Up to about 2 minutes old, like every public read: a page just switched
  off may still be linked, and then says it is unavailable.

## Open items / next

- The website's round: link a vendor to its page where `pageSlug` is set.
- **Sync:** the frontend's `STEERING.md` copy gets this changelog's index
  line and the new project rule.
