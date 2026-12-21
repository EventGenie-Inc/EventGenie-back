# Events calendar (backend)

## Ticket and round

Events calendar, backend. Requested by Amada (Network in your City).

## Branch

`feat/events-calendar`, from `dev` (c1cb31a); merged into `dev` as PR #101
(84d4751). Follow-up: `feat/events-calendar-day-span`, from `dev` (84d4751).

## Status

Done (merged, PR #101). Follow-up "day span" (below): Done, not committed.

## Brief

As given (2026-12-07):

An organisation sees all its events on a month calendar, its own item in
the Team tab right after Users. Each event appears on its day or days,
multi-day events span their days, and the status (draft, live, finished,
cancelled) shows. Clicking an event opens it. Team members see only the
events they're allowed to see. Phones get an agenda (list by day). It's a
feature with its own plan setting, `eventCalendarEnabled`, which the super
admin switches on or off per plan and custom tier. It starts on for
Celebrate and above. Event Passes don't unlock it (it's organisation-wide).

0. Audit first: how events, their days and times are stored (single and
   multi-day, online and venue, timezone handling), the events list API and
   its visibility rules for locked team members, how event status is
   derived, and how other plan settings (for example
   `invitationDesignsEnabled`) are stored, resolved for a tenant (custom
   tier, grant) and edited by the super admin with audit entries. If any of
   this doesn't fit the plan below, stop and report.
1. Plan setting: `eventCalendarEnabled` on the subscription tier settings
   and custom tiers, exactly like the other plan settings (blank on a custom
   tier means the base plan's value, if that's the existing pattern).
   Migration additive only. Starting values: on for CELEBRATE and ELEVATE,
   off for SPARK. Event Passes don't grant it. The super admin edits it where
   the other settings are edited, with the same audit entry pattern.
   Resolved for a tenant the same way as the other settings, reusing that
   code.
2. Calendar endpoint: `GET /api/events/calendar?from=YYYY-MM-DD&to=YYYY-MM-DD`
   returns every event of the tenant with at least one day in the range: id,
   name, status, each day's date with start and end time, online or venue,
   and the venue name. Dates follow the app's timezone rules (SAST); a
   multi-day event returns all its days in the range. At most 62 days, a
   larger range refused with a clear code. Visibility exactly the events
   list's (a locked team member sees only assigned events). Without the
   setting, refused with a code the frontend can turn into an upgrade
   message. Bounded queries (test with 10 and 100 events).
3. Tests, revert-and-fail each: starting values, custom tier override, super
   admin edit and audit entry; single-day, multi-day across the range edge,
   online and venue, each status; the late-night SAST edge; a locked team
   member; refused without the setting and over 62 days; the same query
   count for 10 and 100 events. Then the full suite on local Postgres with
   the PC kept awake (expected: only the 2 known db-guard failures).
4. Report; update this changelog as I go; don't commit.

## Audit summary

- **Days and times.** An event has no dates of its own: each live
  `EventDay` (`isArchived: false`) has `date` (`@db.Date`), optional
  `startTime`/`endTime` (timestamps), `locationType` (`VENUE`, `ONLINE`,
  null reads as VENUE), `location` (the venue's name), `address`,
  `onlineUrl`. A multi-day event is simply several days. **Times are the
  organiser's wall clock stored as a literal UTC clock** (STEERING "Dates":
  an offset-less `2026-12-10T22:30` is stored as `22:30Z`, and the frontend
  reads the UTC parts back). So an evening event in South Africa at 22:30 is
  `22:30Z` on its own date, never shifted. The calendar's "SAST" is that
  rule: no conversion; the day's `date` is the date the organiser picked.
  Converting the stored times with Africa/Johannesburg would move a 22:30
  start to the next day (the edge test).
- **Events list** (`GET /api/events`, `eventService.getAll`): scope from
  `resolveEventScope` (tenant, then the assignment lock: an `EVENT_ADMIN`
  with any `EventAssignment` sees only those events), `eventRepository.findAll`
  with live days ordered by date, then `withEffectiveStatus`. Archived events
  are left out (`?archived=true` lists them instead). Roles: event admins and
  vendors.
- **Status**: stored `DRAFT`, `PUBLISHED`, `CANCELLED`; `COMPLETED` derived
  at read time from the last day (`resolveEffectiveStatus`,
  `event-status.util.ts`). Every path returns the effective status.
- **Plan settings**: a switch is a non-null boolean column on both
  `SubscriptionTierConfig` and `CustomTier`, listed in `PLAN_SWITCH_KEYS`
  (`effective-plan.util.ts`), which `planValuesFromConfig`,
  `planValuesFromCustomTier`, `mostGenerousPlanValues` and the custom tier
  service's validation all loop over. A setting with a per-tier starting
  value has a no-row fallback in `tier-capabilities.util.ts`
  (`DEFAULT_WITHOUT_CONFIG`; `qrCheckInEnabled` is the latest), which the
  standard tier create also uses for an omitted value. `/me`'s
  `planSettings` come from `planSettingsFromValues`, a switched-off
  feature's setting left out. The super admin edits standard tiers through
  `PUT /api/subscription-tiers/:tier` (`TIER_CONFIG_UPDATED`, before and
  after) and custom tiers through `PUT /api/admin/custom-tiers/:id`
  (`CUSTOM_TIER_UPDATED`, `changed`, before and after).
- **Blank means the base plan's** is NOT the pattern for switches: only
  `ticketCommissionBps` is nullable on a custom tier. Every switch is a
  stored boolean. So `eventCalendarEnabled` follows the switches.
- **Tenant-scoped check**: `resolveTenantPlan` (custom tier while current,
  else the billing state's standard tier); an Event Pass and a grant only
  ever enter through `resolveEventPlan`, so a tenant-scoped gate can't be
  unlocked by a pass. Tier refusals are 403 with the wording from
  `tierRefusalMessage`, and a code where the client needs one
  (`INVITATION_DESIGNS_NOT_ON_PLAN`).
- **Feature flags**: STEERING says every new optional feature registers a
  flag. The brief doesn't mention one.

Nothing found that stops the plan.

## Decisions

- 2026-12-07 (Claude, within the brief) D1: `eventCalendarEnabled` is a
  plain switch on both tables, not nullable on a custom tier (the switches'
  pattern; see the audit). It is a tier capability with a no-row fallback
  of "not Spark" (`tier-capabilities.util.ts`), so a standard tier with no
  config row, and a standard tier created by the super admin without the
  field, start on for Celebrate and Elevate and off for Spark.
- 2026-12-07 (Claude, needs Levy's confirmation) D2: existing custom tiers
  (the Free trial included) start **on**: the Free trial was made with
  Celebrate's settings, and the setting starts on for Celebrate and above. A
  new custom tier made without the field starts off (the column default,
  like every switch but QR check-in). Say if existing custom tiers should
  start off instead.
- 2026-12-07 (Claude, within the brief) D3: a new feature flag,
  `eventCalendar` (STEERING "Feature flags": every new optional feature
  registers one). Off: the route is the global 404 and `planSettings` has no
  `eventCalendarEnabled`.
- 2026-12-07 (Claude, within the brief) D4: the setting is the tenant's
  (`resolveTenantPlan`), never an event's: an Event Pass or a grant never
  unlocks it, and an event's `plan.settings` leaves it out (like
  `maxEvents`).
- 2026-12-07 (Claude, within the brief) D5: the response's status is the
  effective `EventStatus` the events list returns (`DRAFT`, `PUBLISHED`,
  `COMPLETED`, `CANCELLED`); the frontend shows them as draft, live,
  finished, cancelled. Days come as `date: 'YYYY-MM-DD'` and
  `startTime`/`endTime: 'HH:mm' | null`, the wall clock as entered (the UTC
  parts of the stored values), so no client has to know the storage rule.
- 2026-12-07 (Claude, within the brief) D6: who may call it: the events
  list's organiser roles (`TENANT_ADMIN`, `EVENT_ADMIN`; not vendors).
  A `SUPER_ADMIN` with no tenant gets 403 `EVENT_CALENDAR_NO_ORGANISATION`
  (the calendar is one organisation's; the super admin has the console's
  events list).
- 2026-12-07 (Levy) D2 confirmed: existing custom tiers, the Free trial
  included, start with the calendar on (as built in
  `20261207090000_event_calendar_setting`).
- 2026-12-08 (Claude, within the follow-up brief) D7: `dayNumber` counts the
  event's live days in the order the repository already loads them: date,
  then start time (a day with none after those with one, Postgres's order),
  then id, so two days on one date always number the same. `firstDate` and
  `lastDate` are the first and last of those days.

## Changes

Migration (additive only): `prisma/migrations/20261207090000_event_calendar_setting/migration.sql`:
`eventCalendarEnabled BOOLEAN NOT NULL DEFAULT false` on `SubscriptionTierConfig`
and `CustomTier`; per-tier `UPDATE`s (SPARK false, CELEBRATE true, ELEVATE
true); every existing custom tier true. Applied to the local test database
only (`NODE_ENV=test npx prisma migrate deploy`); dev, staging and
production are for Levy at deploy.

The plan setting:

- `prisma/schema.prisma`: the two columns.
- `prisma/seed.ts`: `TIER_CONFIGS` (Spark false, Celebrate and Elevate true).
- `src/modules/subscription-tier-config/tier-capabilities.util.ts`: a
  capability, no-row fallback `tier !== 'SPARK'`.
- `effective-plan.util.ts`: in `PLAN_SWITCH_KEYS` and `CAPABILITIES`, so
  `planValuesFromConfig`, `planValuesFromCustomTier` and the rest pick it up.
- `plan-settings.util.ts`: `/me`'s `planSettings.eventCalendarEnabled`,
  left out while the `eventCalendar` flag is off.
- `event-plan-view.util.ts`: left out of an event's `plan.settings`.
- `subscription-tier-config.type.ts`, `.repository.ts`, `.service.ts`: the
  super admin's create and update (validated as a boolean, 422 otherwise; an
  omitted one on create gets the tier's starting value); the existing
  `TIER_CONFIG_UPDATED` entry carries it in `before`/`after`.
- `src/modules/custom-tier/custom-tier.types.ts`, `.service.ts`: accepted on
  create and update like every switch; the existing `CUSTOM_TIER_UPDATED`
  entry lists it in `changed`.
- `src/shared/features/feature-flags.ts`: `eventCalendar`.

The calendar (new module `src/modules/event-calendar/`):

- `event-calendar.types.ts`: the response shape and codes.
- `event-calendar.repository.ts`: one `findMany` with the days selected
  (two queries whatever the number of events).
- `event-calendar.service.ts`: the plan check (`resolveTenantPlan`), the
  range, the scope (`resolveEventScope`), the effective status, the days in
  range.
- `event-calendar.router.ts`, mounted in `src/app.ts` before the event
  router.

```
GET /api/events/calendar?from=YYYY-MM-DD&to=YYYY-MM-DD
  roles: TENANT_ADMIN, EVENT_ADMIN (and a SUPER_ADMIN with an organisation)
  → 200 [{ id, name, status: 'DRAFT'|'PUBLISHED'|'COMPLETED'|'CANCELLED',
           days: [{ id, date: 'YYYY-MM-DD', startTime: 'HH:mm'|null, endTime: 'HH:mm'|null,
                    locationType: 'VENUE'|'ONLINE', venueName: string|null }] }]
     ordered by the first day in range, then its start, name, id;
     only the days in the range; archived events and days left out
  403 EVENT_CALENDAR_NOT_ON_PLAN       the organisation's plan doesn't have it
  403 EVENT_CALENDAR_NO_ORGANISATION   a caller with no organisation (a super admin)
  400 EVENT_CALENDAR_RANGE_INVALID     from/to missing, not a real date, or from after to
  422 EVENT_CALENDAR_RANGE_TOO_LONG    more than 62 days (both ends counted)
  404 (global body)                    eventCalendar off (not for a super admin)
```

The plan check comes before the range check, so any request from an
organisation without the setting gets the upgrade code.

STEERING: the index line, one project rule, and `eventCalendar` in the
"Feature flags" list.

Tests touched: `tests/tenant/tenant-me-plan-settings.test.ts` (pins `/me`'s
exact keys: the new key added, and its no-row values);
`tests/custom-tiers/custom-tier-fixtures.ts` (`TRIAL_VALUES` gets
`eventCalendarEnabled: true`).

## Tests

New: `tests/event-calendar/event-calendar.test.ts` (9) and
`tests/event-calendar/calendar-setting.test.ts` (9), helpers in
`tests/event-calendar/helpers.ts`. All 18 pass. Both `tsc --noEmit` and
`tsc -p tsconfig.test.json` are clean.

Revert-and-fail, each run alone against its test (`-t`), files restored
from a backup after each and checked byte-identical at the end:

| # | Revert | Test | Result |
|---|---|---|---|
| R1 | migration: Celebrate false | the migration's starting values | failed |
| R2 | no-row fallback always off | no config row: on except Spark | failed |
| R3 | seed: Celebrate false | the seed | failed |
| R4 | gate reads the billing tier (`resolveStandardPlan(subscriptionTier)`) instead of the tenant's plan | a custom tier overrides, both ways | failed (403, expected 200) |
| R5 | an event's `plan.settings` keeps it | Event Pass never unlocks it | failed |
| R6 | the standard tier update drops it | super admin, standard tier, audit | failed |
| R7 | the custom tier update ignores it | super admin, custom tier, audit | failed (false, expected true) |
| R8 | not tied to the flag in `planSettings` | /me, and left out while off | failed |
| R9 | every day returned, not just those in range | single, multi-day across the edge | failed |
| R10 | every day reported as VENUE | online and venue days | failed |
| R11 | stored status, not effective | each status | failed (COMPLETED) |
| R12 | times converted to SAST (+2 h) | 22:30 lands on its own date at 22:30 | failed |
| R13 | the assignment lock dropped | a locked team member | failed |
| R14 | the plan check skipped | refused without the setting | failed |
| R15 | limit 400 days | 62 fine, 63 refused | failed |
| R16 | days loaded one event at a time | same queries for 10 and 100 | failed (105, expected 15) |
| R17 | no `requireFeature` | flag off: 404 | failed |

Each run: 1 failed, 8 skipped (the other tests in the file filtered out).

Query count: 15 queries for 10 events and for 100 (authentication, terms,
the tenant, its plan, the scope, and the events with their days).

Nearby suites run before the full suite: `tests/tenant`,
`tests/custom-tiers`, `tests/subscription`, `tests/config`,
`tests/invitation-design`, `tests/event`, `tests/event-pass`, `tests/team`:
all pass after the `/me` keys test was updated (it failed 3 tests before,
as expected: it pins the exact key list).

Full suite, local Postgres, kept awake (`SetThreadExecutionState`
0x80000003), System log checked for 506/507/42 after each run:

- Run 1, 21:12 SAST, 676 s, no standby: 186 files passed, 2 skipped, 3
  failed; 1866 tests passed, 10 skipped, 4 failed: the 2 known
  `tests/auth/db-guard` failures; `tests/feature-flags/feature-registry.test.ts`
  (it pins the exact flag list: `eventCalendar` added to it, then 8/8
  pass); `tests/payments/subscription-state.test.ts` "an unclaimed charge
  for the tenant's own checkout (by our reference) counts" (latestPayment
  FAILED, not PAID). That file is payments code this branch doesn't touch;
  it passed alone twice (25/25) and in run 3.
- Run 2, 21:24: doesn't count. The laptop went to sleep on low battery
  (event 42 "Sleep Reason: Battery" at 21:26, Modern Standby until 22:23),
  and it ran 190 files, not 191. Its result was only the 2 db-guard failures.
- **Run 3, 22:32 SAST, 560 s, on AC power, no standby events: 188 files
  passed, 2 skipped, 1 failed (191); 1868 tests passed, 10 skipped, 2
  failed (1880): only the 2 known `tests/auth/db-guard` failures.**

Further tests touched: `tests/feature-flags/feature-registry.test.ts`
(`eventCalendar: true` in the expected flags).

## Open items / next

- ~~**D2 needs Levy's word**~~ Confirmed by Levy, 2026-12-07 (see
  Decisions): existing custom tiers (the Free trial included) start on. If
  Network in your City is on a custom tier, it gets the calendar as soon as
  this deploys.
- The `eventCalendar` flag is on unless `FEATURES_DISABLED` names it. Add
  it to production's list if the frontend isn't ready when `dev` reaches
  `main`.
- A day that ends after midnight shows its end as `HH:mm` only (e.g.
  `02:00`); its date is the day's own. The frontend can read an end earlier
  than the start as "next day".
- The calendar's statuses carry the app's known gap: "finished" is judged
  against the literal UTC clock, so an event shows finished about two hours
  late (STEERING Known gaps, "Events have no timezone").

Frontend items (for the frontend round):

1. A Calendar item in the Team tab, right after Users, shown or locked
   from `planSettings.eventCalendarEnabled` (absent: the feature is off,
   hide it); locked shows the upgrade path, never a 404.
2. Month view from `GET /api/events/calendar?from&to` with the month's
   visible grid (up to 6 weeks, 42 days, inside the 62-day limit); each
   event on each of its days, multi-day events spanning them; status
   labels: DRAFT draft, PUBLISHED live, COMPLETED finished, CANCELLED
   cancelled; ONLINE or the venue name.
3. Clicking an event opens `/events/:id` (its existing detail).
4. Phones: an agenda, the same response grouped by `days[].date`.
5. Errors: 403 `EVENT_CALENDAR_NOT_ON_PLAN` → the upgrade message (the
   body's `message` is already worded for payments off and custom tiers);
   400/422 range codes shouldn't happen from the UI.
6. Times are wall-clock strings: show them as they are, never through a
   timezone conversion.
7. Super admin tier screens: an "Events calendar" switch on the standard
   tier and custom tier forms (`eventCalendarEnabled`).

## Follow-ups: multi-day events across the range's edge (2026-12-08)

### Brief

As given (2026-12-08), on `feat/events-calendar-day-span` from an
up-to-date `dev` (PR #101 merged):

1. Record: D2 confirmed by Levy (2026-12-07): existing custom tiers start
   with the calendar on.
2. `GET /api/events/calendar`: for each event, also return `firstDate`,
   `lastDate` and `totalDays` (counting the event's non-archived days), and
   give each returned day its `dayNumber` (its position among all those
   days). The returned days are still only those in the range.
3. Bounded queries: the same query count for 10 and 100 events.
4. Tests, revert-and-fail: an event starting before the range has the right
   `firstDate`, `totalDays` and `dayNumber` on its first in-range day; the
   same for one ending after the range; an archived day isn't counted; the
   query count unchanged.
5. Full suite on local Postgres, on mains power and kept awake (expected:
   only the 2 known db-guard failures). Report the response change for the
   frontend; don't commit.

This answers the frontend changelog's open item
(`2026-12-07-2257-events-calendar-frontend.md`: a span starting before the
grid can't be joined, and "Day N of M" counted only the days in range).

### Audit

The repository already loaded every live day of each event, in date order,
in the same batched query (the effective status needs the last day), and
the service cut them to the range afterwards. So the span and the numbers
need no new query: number the days first, then cut.

### Changes

- `src/modules/event-calendar/event-calendar.service.ts`: `firstDate`,
  `lastDate`, `totalDays` from all the event's live days; each day numbered
  before the range filter.
- `src/modules/event-calendar/event-calendar.repository.ts`: the days'
  order gains `id` last (D7), so numbering is stable.
- `src/modules/event-calendar/event-calendar.types.ts`: the new fields.
- D2 recorded (Decisions), D7 added.

The response, additions only (every existing field unchanged):

```
GET /api/events/calendar?from&to
  → [{ id, name, status,
       firstDate: 'YYYY-MM-DD',   // the event's first live day, even before `from`
       lastDate:  'YYYY-MM-DD',   // its last live day, even after `to`
       totalDays: number,         // its live days; archived days never count
       days: [{ id, date, startTime, endTime, locationType, venueName,
                dayNumber: number }] }]   // 1..totalDays among ALL its live days
```

`days` is still only the days in the range, so `days[0].dayNumber > 1`
means the event started before the range, and the last returned day's
`dayNumber < totalDays` means it goes on after it.

Frontend items:

1. Join a multi-day span across the grid's edges: started before the grid
   when `firstDate < from` (or `days[0].dayNumber > 1`), continues after it
   when `lastDate > to`.
2. "Day N of M" from `dayNumber` and `totalDays`, not from positions in
   `days`.
3. The phone agenda can say "Day 3 of 4" the same way.
4. Dates the event has but which aren't in `days` (outside the range) are
   simply not shown; `firstDate`/`lastDate` are for the label and joins.

### Tests

`tests/event-calendar/event-calendar.test.ts`, a new block "the whole
event, whatever the range", 3 tests, and the query-count test extended:

- starting before the range: days 25 Feb (archived), 26 Feb, 27 Feb
  (archived), 28 Feb, 1 and 2 Mar, asked for March → `firstDate`
  2027-02-26, `lastDate` 2027-03-02, `totalDays` 4, days 1 Mar #3 and 2 Mar
  #4;
- ending after the range: 30 and 31 Mar, 1 Apr (archived), 2 and 3 Apr, 5
  Apr (archived), asked for March → 30 Mar #1, 31 Mar #2, `lastDate`
  2027-04-03, `totalDays` 4; asked for April → 2 Apr #3, 3 Apr #4;
- a single-day event is day 1 of 1;
- the query count (10 and 100 events, the same 15 queries) now also checks
  every event's `totalDays` and `dayNumber`s (half have a day before the
  range).

All 21 calendar tests pass; `tsc --noEmit` and `tsc -p tsconfig.test.json`
clean.

Revert-and-fail, each against the whole calendar test file (12 tests),
files restored from a backup and checked identical after:

| # | Revert | Result |
|---|---|---|
| R1 | the repository loads only the days in the range | 3 failed: starting before, ending after, each status (finished is judged on the last day) |
| R2 | archived days counted (the days' `isArchived` filter dropped) | 2 failed: starting before, ending after |
| R3 | days numbered after the range filter, not before | 3 failed: starting before, ending after, query count |
| R4 | `firstDate` from the first day in the range | 3 failed: starting before, ending after (April), query count |
| R5 | days loaded one event at a time (N+1) | 1 failed: query count |

Found and fixed: the query-count test's bulk fixture from the first round
didn't typecheck under the test config (`status` from an indexed `as const`
tuple can be `undefined` under `noUncheckedIndexedAccess`). The first round's
"test typecheck clean" was run before the calendar test files were written,
so the error shipped in PR #101 (vitest doesn't typecheck, so it never
failed a run). One `!` added.

Full suite, 2026-12-08 06:23 SAST, 560 s, on mains power (battery 100%,
charging), kept awake (`SetThreadExecutionState` 0x80000003), no 506, 507
or 42 events in the System log: 188 files passed, 2 skipped, 1 failed
(191); 1871 tests passed, 10 skipped, 2 failed (1883): only the 2 known
`tests/auth/db-guard` failures.
