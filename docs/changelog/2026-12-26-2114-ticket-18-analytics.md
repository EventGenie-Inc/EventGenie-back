# Ticket 18, upcoming events and vendors on the public website: Round 5 (backend), analytics

## Ticket and round

Ticket 18: e-velope's public website shows upcoming events and vendors.
Round 5, backend: per event and per vendor, per day, how often it appeared
in results, was viewed and was clicked through from. Counts only.

## Branch

`feat/ticket-18-analytics`, from `dev` (4efa811, Round 4's docs merged, up to
date with `origin/dev`), in the worktree
`.claude/worktrees/ticket-18-analytics`: the main checkout was behind and had
an unrelated uncommitted edit (`terms.repository.ts`), left alone.

## Status

Done. Approved by Levy with two changes (below), then committed and merged
into `dev` from the worktree.

## Brief

As given (2026-12-26), in short.

**Decided by Levy:** show organisers and vendors the value of being listed,
per event and per vendor, per day: appearances in website results; views of
the event page, the vendor's /v/ page or its profile; clicks on its website,
registration or ticket link. Counts only, never who the visitor was: no
personal data, no cookies, no visitor IDs. Organisers see their own numbers,
the super admin everything. Ticket 26 and Round 6 read these.

**Build:** a daily counter table (subject, SAST date, metric, source;
additive); increments in memory, flushed in batched upserts every few seconds
and on shutdown (a crash may lose a few seconds); appearances counted on the
server, cached answers included; a beacon `POST /public/v1/track` (the key or
e-velope's own pages, rate-limited, bots ignored, the subject public), share
previews counted on the server, repeats optionally dropped by an in-memory
hash for at most 30 minutes; reads `GET /api/analytics/events/:id`,
`/vendors/:id` and `/summary` by role, `GET /api/admin/analytics`; SAST days,
ranges capped and validated; `docs/public-api.md`.

**Rules:** additive migrations only; never production; a test `.env` with no
real keys. **Tests:** revert-and-fail, a concurrency test, the full suite on
mains power and kept awake, `npm run db:check-drift`. Not committed.

**On approval (2026-12-26), two changes before committing:**

1. In-app discovery counts only what the app shows: at most the frontend's
   page size (the default page size when a request isn't paged), never every
   vendor returned.
2. Each source follows its own feature: `WEBSITE`, `VENDOR_PAGE`,
   `EVENT_PAGE`, `SHARE_LINK` and the beacon follow `publicWebsite`; the
   app's own (`APP_DISCOVERY`, its profile views) follow `vendors`, so they
   count while `publicWebsite` is off.

## Audit summary

1. **Where each count can be taken**

   | What | Where | How |
   |---|---|---|
   | Appearances, website | `GET /public/v1/events`, `/vendors` | Server, after the 60-second cache, so a cached answer counts |
   | Appearances, app | `GET /api/vendors/browse`, `/nearby` | Server |
   | A vendor's profile in the app | `GET /api/vendors/discover/:id` | Server |
   | A share link opened | `/e/<token>`, `/v/<name>` on the share host | Server; the apps fetching a preview are bots |
   | The event page (registration and tickets are the same page, `/register?token=`) | the browser | Beacon |
   | A vendor's `/v/` page, its profile on the website | the browser | Beacon |
   | Every click | the browser | Beacon |

2. **What existed.** No metrics or counter table. The audit log is for super
   admin writes. Background work is timers started by `server.ts` (no job
   runner); shutdown only disconnected the database. Events are scoped by
   `resolveEventScope`, vendor admins by `vendorAdminSpaceWhere`.

**It fits, with four things settled below rather than stopped on:**

- The event page doesn't know its event's id: its answer deliberately
  carries none.
- "Same-origin" doesn't exist here: the app and the API are on different
  hosts.
- An answer reused from the browser's own cache (`max-age=60`) never reaches
  the server, so it can't be counted.
- A share link leads on to a page that sends its own beacon: one person
  would be two views.

## Decisions

- 2026-12-26 · Levy · The brief's decisions above, and that a crash may lose
  a few seconds of counts.
- 2026-12-26 · Levy · On approval: the two changes above. Confirmed: the
  10-minute repeats; a public event that isn't on the website still counts
  its page's views; an event admin with no assignments sees the
  organisation's events; not theirs is 404.
- 2026-12-26 · Claude, from the two changes:
  - **The cap is 25** (`DEFAULT_PAGE_SIZE`, the same as the frontend's
    `VENDOR_SEARCH_PAGE_SIZE`), the first 25 of the answer, for every
    search, one asking for a bigger page (up to 100) included. If the
    frontend's number changes, this one must too.
  - **The beacon is all `publicWebsite`**, as asked, so the app's "Visit
    website" click (`CLICK_WEBSITE`, `APP_DISCOVERY`), which only the beacon
    reports, isn't counted while it is off.
  - **The reads stay behind `publicWebsite`:** what the app counts while it
    is off is saved, and seen by organisations once it is on (the super
    admin's read isn't behind it).
- 2026-12-26 · Claude:
  - **An event may be named by its share token** in the beacon, as well as
    its id. Only the id is counted; the public answers are unchanged.
  - **"Our own pages"** are the origins the API already allows
    (`FRONTEND_BASE_URL`, `ALLOWED_ORIGINS`). A wrong key is refused even
    from them.
  - **"Publicly listed" depends on where it was seen.** Source `WEBSITE`
    needs the website's own listing rule. `EVENT_PAGE` needs only a
    published event whose public page opens, so an event that is Public but
    not on the website still gets its page's views.
  - **Repeats are dropped for 10 minutes**, not 30: the same address doing
    the same thing to the same subject, whatever the source. So a share link
    and the page it leads to are one view, shown under `SHARE_LINK`. People
    behind one address (an office, a mobile network) count once in that
    time, so the numbers err low; a longer window would lose more.
  - **Appearances aren't deduplicated:** every time a page of results is
    sent, each item counts. Known bots are left out here too.
  - **The app's vendor discovery is included** (`APP_DISCOVERY`): it was one
    line per route.
  - **A personal invitation's link (`/r/<code>`) isn't counted.**
  - **The beacon refuses what the server counts** (`APPEARANCE`,
    `SHARE_LINK`) and clicks that make no sense (an event's website, a
    vendor's tickets).
  - **The reads are behind `publicWebsite`**: off, they are 404.
  - **An event admin with no assignments** sees the organisation's events,
    as on every event screen (`resolveEventScope`); with any, only those.
  - **Not theirs is 404**, not 403, as everywhere; 403 is for the wrong
    role. The super admin's route is the global 404 for others.
  - **An archived event or vendor keeps its numbers.**
  - **No foreign keys** on the table: the subject is an event or a vendor.
  - Beacon limit: 120 a minute per address, apart from the 60 for reads.

## Changes

- **Migration `20261226213000_ticket_18_analytics`** (additive): the table
  `AnalyticsDailyCount` (`subjectType`, `subjectId`, `date`, `metric`,
  `source`, `tenantId`, `count`), its three enums, the primary key on the
  first five, indexes on `(tenantId, date)` and `(date)`. Applied only to
  local scratch databases, not to `evelope_test`.
- **`src/modules/analytics/`** (new):
  - `analytics-buffer.ts`: the counts in memory; every 5 seconds one
    statement per 500 rows, in key order so two servers can't deadlock; a
    failed batch is kept for the next try; at most 50,000 rows waiting;
  - `analytics-visitor.util.ts`: known bots, and the repeat memory (an HMAC
    under a key made at start-up, forgotten after 10 minutes, at most
    100,000);
  - `analytics-recorder.ts`: what the routes call, and the feature each
    source follows (`FEATURE_OF`);
  - `analytics-track.middleware.ts`, `analytics-track.service.ts`: the
    beacon's gate and rules (each subject's answer kept for a minute);
  - `analytics-range.util.ts`, `analytics.repository.ts`,
    `analytics-read.service.ts`, `analytics.router.ts`: the reads.
- **`src/shutdown.ts`** (new), called by `server.ts` on SIGINT and SIGTERM:
  the last flush (5 seconds at most), then the database is disconnected.
- **Counting added to** `public-api.router.ts` (with the `/track` route),
  `vendor.router.ts` (the three discovery reads; the searches through
  `countShown`, at most 25 each) and
  `share-preview.router.ts` (`SharePreview.counts` names the subject).
- **One rule each, for one subject:** `findListedEvent` and
  `findEventWithPublicPage` (`public-events.service.ts`),
  `vendorPageService.isPageLive`; `sastDay` (`sast-date.util.ts`).
- **`docs/public-api.md`**: the beacon. **`STEERING.md`**: a project rule and
  the index line.

**What can be lost:** a crash loses at most about 5 seconds of counts, or
everything gathered since the database stopped answering. A normal deploy or
restart loses none.

## Tests

New, in `tests/analytics/` (46 tests):

- `analytics-counting.test.ts`: appearances per item of the page sent, a
  cached answer included; refused requests, HEADs and bots not counted; share
  links (an earlier name too) but not the apps' previews or a dead link; a
  link and its page one view; the app's discovery, only its first 25 counted
  of 27 (each search, unpaged and with a page of 100; pages 1 and 2 as sent);
  `publicWebsite` off (the app counts; the website, share links and beacon
  don't) and `vendors` off (the other way round).
- `analytics-track.test.ts`: every accepted combination; without a key; by
  share token; refusals (keys, origins, bodies, unknown and unlisted events
  and vendors, a lapsed plan, the flag, both limits); bots, repeats and
  their memory; one lookup for many beacons.
- `analytics-buffer.test.ts`: batches, the timer, shutdown (also during a
  flush), a failing database, the South African midnight; 300 parallel
  beacons for one event while it flushes end at exactly 300 with no error,
  and one answers while the table is locked; two servers saving the same 360
  rows at once, exact and no deadlock; the table's exact columns, and no
  address, browser or hash in rows, logs, error reports or answers.
- `analytics-reads.test.ts`: series and sums, each role on each route,
  another organisation refused, the super admin's filters and paging, ranges.

**Revert-and-fail:** 65 mutations, each alone, in copies of the tree: 64
caught the first time. The 65th (the timer never flushing) survived, because
the test flushed by hand straight after; the test was tightened and it is
caught. For the two changes on approval, 18 new ones, and the 7 earlier ones
in code that moved again: 25, all caught.

**The real server** (`src/server.ts`, a scratch database): two beacons in
memory, saved by the timer; a third saved by SIGTERM before it exited.

**Checks.** Typechecks clean (source and tests). `npm run db:check-drift`: no
drift. Full suite (2026-12-26, 22:03 to 22:14 SAST, after the two changes,
mains power, kept awake, no sleep event, a test `.env` with no real keys):
245 files, 2,703 tests: 2,691 passed, 10 skipped, 2 failed, the known
`tests/auth/db-guard.test.ts` pair. Run as six shards at once, each on its
own database, with `tests/public-api/api-keys.test.ts` (its load test) alone
after them.

## Notes for the frontend

**The beacon.** `POST {publicApiUrl}/track`, JSON:
`{ subjectType, subjectId, metric, source }`. `204` always means "nothing to
do"; ignore every failure, never show it, never retry. Use
`fetch(…, { keepalive: true })`, not `sendBeacon` (it can't send the key).
Send no session headers.

| Where | Body |
|---|---|
| The event page, once its event has loaded | `EVENT`, the token in the address, `VIEW`, `EVENT_PAGE` |
| Its Register / Get tickets button | the same with `CLICK_REGISTER` / `CLICK_TICKETS` |
| `/v/:name`, once the vendor has loaded (not on `redirectTo`) | `VENDOR`, `vendor.id`, `VIEW`, `VENDOR_PAGE` |
| Its Visit website | the same with `CLICK_WEBSITE` |
| `/vendors/:id` on the website, once loaded | `VENDOR`, the id, `VIEW`, `WEBSITE` |
| "Visit their website" there or in the card's choice | `VENDOR`, the id, `CLICK_WEBSITE`, `WEBSITE` |
| Visit website on a vendor's profile in the app | `VENDOR`, the id, `CLICK_WEBSITE`, `APP_DISCOVERY` |

- Never send an appearance, a share link's opening, or a view of the app's
  own vendor profile: the server counts them.
- A headless browser is a known bot: a Playwright run needs an ordinary user
  agent to see its counts.

**The reads** (signed in). All take `from` and `to` (`YYYY-MM-DD`, South
African days, both included; the last 30 days by default; at most 366).

```
Counts  = { APPEARANCE, VIEW, CLICK_WEBSITE, CLICK_REGISTER, CLICK_TICKETS }     every one, 0 when none
Sources = { WEBSITE, VENDOR_PAGE, EVENT_PAGE, SHARE_LINK, APP_DISCOVERY }        each a Counts
Both    = { events, vendors }

GET /api/analytics/events/:id        tenant admins, event admins
GET /api/analytics/vendors/:id       tenant admins, vendor admins
  → { subject: { type, id, name }, from, to, totals: Counts, bySource: Sources,
      days: [{ date, totals: Counts, bySource: only the day's sources }] }        every day, oldest first

GET /api/analytics/summary[?top=5]   every role in an organisation (top: 1 to 20)
  → { from, to, totals: Both of Counts, bySource: Both of Sources,
      topEvents: [{ id, name, totals }], topVendors: [the same] }                 most views, then clicks, then appearances

GET /api/admin/analytics[?tenantId&subjectType&source&top&page&pageSize]          super admin
  → the summary, each top item with organisation: { id, name } | null, plus
    organisations: { items: [{ organisation, totals: Both of Counts }], page, pageSize, total }
```

- The summary holds what the role sees: an event admin's `vendors` are 0 and
  `topVendors` empty; a vendor admin's `events` likewise.
- `organisation` is `null` for a vendor space with no organisation.
- Errors: 400 `ANALYTICS_RANGE_INVALID`, 422 `ANALYTICS_RANGE_TOO_LONG`, 403
  (the wrong role), 403 `ANALYTICS_NO_ORGANISATION` (a super admin on
  `/summary`), 404 (not theirs).
- Numbers are up to about 5 seconds behind.

## Open items / next

- **The numbers can be inflated on purpose.** An `Origin` can be forged
  outside a browser, and someone with many addresses can send many beacons.
  The limits bound it; they don't stop it. Don't bill on these numbers.
- An organiser opening their own page counts as a view: the beacon doesn't
  know who is signed in, by design.
- Outside this table, unchanged: Render's own access logs, and an unexpected
  server error's report to Sentry, which carries the browser's user agent as
  on every route.
- **Deploy:** the migration goes in with or before this code. Until the table
  exists, counts wait in memory and the reads fail.
- Round 6: the screens. Ticket 26: the organisation dashboard.
- **Sync:** the frontend's `STEERING.md` copy gets this changelog's index
  line and the new project rule.
