# Events calendar (frontend)

## Ticket and round

Events calendar, frontend: the screens for the backend round
(`2026-12-07-2030-events-calendar-backend.md`, "Frontend items"). Requested
by Amada (Network in your City).

## Branch

`feat/events-calendar-frontend`, from `dev` (0847d86). Worked in a git
worktree at `eventgenie-front/tmp/calendar` (ignored by the repo,
node_modules junctioned in), because another session opened the main
checkout as this one started; the main checkout was left on `dev`, clean.

## Status

Done, not committed (2026-12-08)

## Brief

As given (2026-12-07), summarised:

- First: copy STEERING.md and docs/changelog/ from the backend
  (`feat/events-calendar`), check every file with cmp and SHA-256, read the
  backend changelog (its "Frontend items" are the brief), start this
  changelog and its index line.
- 1. Navigation: a "Calendar" item in the Team tab, right after Users, shown
  only while the `eventCalendar` flag is on. `planSettings.eventCalendarEnabled`
  false: shown locked, opens the upgrade message; key absent: hidden.
- 2. Month view (laptop and tablet): request the visible grid (up to 42
  days) from `GET /api/events/calendar`; each event on each of its days,
  multi-day events visibly continuing across days; today marked; previous,
  next and today buttons; status by label and colour (not colour alone) with
  a key (draft, live, finished, cancelled); a busy day shows its first few
  events and "+N more", which opens that day's list; clicking an event opens
  its existing page; times exactly as returned, an end earlier than the
  start meaning the day ends after midnight.
- 3. Phones: an agenda (list by day) from the same response.
- 4. Errors in plain words: `EVENT_CALENDAR_NOT_ON_PLAN` shows the upgrade
  message with the response's message; the range codes never reach the user.
- 5. Super admin: an "Events calendar" switch on the standard tier and
  custom tier forms, with the other on/off settings.
- 6. Works at 360px, 390px and laptop width; keyboard reachable; nothing
  else in the Team tab changes.
- 7. Tests: the nav item (on, locked, hidden), month placement of single and
  multi-day events, "+N more", the agenda on phones, the upgrade message,
  the super admin switch; revert-and-fail on the key ones; the full suite.
- Sync to the backend by the STEERING rule for frontend rounds; touch only
  STEERING.md and docs/changelog/ there; commit in neither repo.

## Audit summary

- **Synced docs**: STEERING.md and the 8 changelog files copied from the
  backend's `feat/events-calendar` (b99437d, clean tree); every file `cmp`
  identical and the same SHA-256.
- **"The Team tab"**: the tenant sidebar has no tab or item called Team tab.
  The nearest is the heading **"Users"** (`tenant-nav.config.ts`), which is
  `TENANT_ADMIN`-only at the heading and holds one entry, **"Team"**
  (`/user-management`, flag `teamMembers`). The Team page itself has no tabs.
- **Event admins**: the backend lets `TENANT_ADMIN` and `EVENT_ADMIN` call
  the calendar (backend D6), and the brief's "team members see only the
  events they're allowed to see" is about event admins. With the heading
  `TENANT_ADMIN`-only, an event admin would never see the item.
- **"Opens its existing page" / `/events/:id`**: the backend changelog says
  `/events/:id`, but the frontend has no such route. An event's page is
  `/events/:id/manage` (the events list's "Manage Event" and "View" both go
  there; it redirects to its Guests tab).
- **Plan gates**: `planGate` (`plan-settings.util.ts`) already reads on,
  locked (false) and hidden (key absent); the sidebar's locked click and
  `tierGuard` open the shell's upgrade prompt (`TierGateService`), which
  with payments off shows the launch contact. The calendar is tenant-scoped
  (backend D4), so `/me`'s `planSettings` is the right source, not an
  event's plan.
- **Flags**: `FeatureName` has no `eventCalendar`; the sidebar removes an
  entry whose flag is off (`featureAllowed`).
- **Status colours**: the shared badge gives DRAFT and COMPLETED the same
  colour, so it can't carry four statuses by colour; the labels exist only
  as the raw enum (`{{ event.status }}`).
- **Super admin forms**: `CAPABILITY_SWITCHES` (standard tiers,
  `subscription-tiers.ts`) and `SWITCHES` (custom tiers, `custom-tiers.ts`)
  drive both the forms and the summaries; each entry names its flag for the
  "Hidden from tenants" marker. The standard tier form sends every switch on
  save; the custom tier form sends every switch on create and update.
- **Phone layout**: pages switch by `matchMedia` where markup differs
  (`continue-on-phone.ts`); 640px is the common phone breakpoint.

## Decisions

- 2026-12-07 (Claude, needs Levy's confirmation) F1: "the Team tab" is the
  sidebar heading **Users**; Calendar is its second entry, right after
  **Team**. The `TENANT_ADMIN` restriction moves from the heading onto the
  Team entry (same effect for Team), and Calendar is for `TENANT_ADMIN` and
  `EVENT_ADMIN`, the backend's roles. A tenant admin sees Users ▸ Team,
  Calendar; an event admin sees Users ▸ Calendar (they saw no Users heading
  before). Say if it should instead be a top-level item, or tenant admins
  only.
- 2026-12-07 (Claude, within the brief) F2: clicking an event opens
  `/events/:id/manage`, the page the events list opens (there is no
  `/events/:id`).
- 2026-12-07 (Claude, within the brief) F3: the page is `/calendar`
  (`featureGuard` `eventCalendar`, then `roleGuard`, then `tierGuard`
  `eventCalendarEnabled`), the shown month in `?month=YYYY-MM` so Back from an
  event returns to it.
- 2026-12-07 (Claude, within the brief) F4: weeks start on Monday (South
  Africa's convention); the grid has as many whole weeks as the month needs
  (4 to 6, at most 42 days), and that whole span is requested.
- 2026-12-07 (Claude, within the brief) F5: "today" is today's date in
  South Africa (`Africa/Johannesburg`), the zone event dates are picked in,
  not the viewer's device zone.
- 2026-12-07 (Claude, within the brief) F6: status colours come from
  existing tokens, each with its word: draft grey (`--eg-line-strong`,
  dashed), live green (`--eg-success`), finished blue (`--eg-gold`),
  cancelled coral (`--eg-btn-coral`, name struck through). The key sits
  above the grid.
- 2026-12-07 (Claude, within the brief) F7: a day shows at most 3 events;
  with more it shows the first 2 and "+N more" (so a busy day is no taller
  than a full one), which opens the day's list in a modal.
- 2026-12-07 (Claude, within the brief) F8: phones are widths up to 640px
  (`matchMedia`); they get the agenda for the shown month only (the grid's
  spill-over days from the next and previous months are left out there).
- 2026-12-07 (Claude, within the brief) F9: `EVENT_CALENDAR_NOT_ON_PLAN`
  shows the response's message in the page, with "See plans" for a tenant
  admin while payments are on (event admins can't open Subscription). The
  range codes, and any other failure, show "The calendar couldn't load.
  Try again." with a Retry button.

## Changes

All paths under `eventgenie-front/src/app/`.

The flag and the plan setting:

- `core/services/feature-flags.service.ts`: `eventCalendar` in `FeatureName`.
- `core/models/tenant.model.ts`: `PlanSettings.eventCalendarEnabled?`.
- `core/models/plan-settings.util.ts`: `eventCalendarEnabled` in
  `PlanSettingKey`, so `planGate` reads it (on, locked, hidden).
- `core/models/subscription-tier.model.ts`, `core/models/custom-tier.model.ts`:
  the field on both tier types and the standard tier's update payload
  (required on a custom tier, which the backend always sends).

Navigation and route:

- `features/tenant-shell/tenant-nav.config.ts`: the Users heading loses
  its `roles`; Team keeps `TENANT_ADMIN` on itself; Calendar follows it
  (`/calendar`, flag `eventCalendar`, `TENANT_ADMIN` and `EVENT_ADMIN`,
  plan setting `eventCalendarEnabled`). Locking and hiding come from the
  existing `getVisibleNavItems`; a locked click opens the existing upgrade
  prompt (`TierGateService`).
- `features/tenant-shell/tenant-shell.routes.ts`: `calendar`, lazy,
  `featureGuard` → `roleGuard` → `tierGuard`, `featureLabel: 'Calendar'`.

The calendar:

- `core/models/event-calendar.model.ts` (new): the response types and
  codes, the status words (`DRAFT` Draft, `PUBLISHED` Live, `COMPLETED`
  Finished, `CANCELLED` Cancelled), and pure helpers: `monthGrid` (whole
  Monday-to-Sunday weeks, 28 to 42 days), `entriesByDate` (each event on each
  of its days, joined to the day before and after when it has them, "Day 2
  of 3"), `buildMonthCells` (today, outside-the-month days, at most 3 per
  day, else 2 and "+N more"), `buildAgenda` (the shown month's days with
  events), `dayTimeLabel` (as returned; "22:00 to 02:00 (next day)" when
  the end is earlier), `dayPlaceLabel` (Online or the venue's name),
  `todayInSouthAfrica`.
- `features/events/services/event-calendar.service.ts` (new):
  `getRange(from, to)` → `GET /api/events/calendar`.
- `features/events-calendar/calendar-page/` (new): `CalendarPage` (`.ts`,
  `.html`, `.css`). Previous, Today (disabled on this month) and Next move
  `?month=`; one request per shown month, a newer one cancelling an older
  (`switchMap`). Laptop and tablet: a `<table>` month grid with the status
  key above it; a multi-day event's entries are squared off and run into
  the neighbouring day with ← and → on the sides it continues; each entry
  is a link to `/events/:id/manage` whose label reads the whole entry
  ("Gala dinner, Live, 18:00 to 22:00, Sandton Hall"); "+N more" opens the
  day's full list in an `<app-modal>`. Phones (`max-width: 640px`): the
  agenda, a list of days, each event a card with its status pill, day
  number, time and place. `EVENT_CALENDAR_NOT_ON_PLAN`: the response's
  message under "The events calendar isn't on your plan", with "See plans"
  (tenant admin, payments on). Anything else: "The calendar couldn't load.
  Try again." and Retry. Colours from existing tokens only; grid lines and
  card edges `--eg-line-strong` (the 3:1 boundary rule).

Super admin:

- `features/admin/subscription-tiers/subscription-tiers.ts`: "Events
  calendar" in `CAPABILITY_SWITCHES` (form and summary), opened from and
  saved with the tier.
- `features/admin/custom-tiers/custom-tiers.ts`: "Events calendar" in
  `SWITCHES` (form and "Includes …" summary); off on a new tier.
- Both carry the "Hidden from organisations" marker while `eventCalendar`
  is off.

Test helpers: `core/services/feature-flags.testing.ts` (`ALL_FEATURES_ON`
gets `eventCalendar`, a `Record<FeatureName, boolean>`).

Hosting: `eventgenie-front/firebase.json` (production): `X-Robots-Tag:
noindex` for `/calendar` and `/calendar/**`, after `/user-management/**`.
Found by the full suite (`core/seo/crawl-files.spec.ts` checks every
non-public route of the app is noindexed in production): it failed on
`/calendar` before, and passes with it.

STEERING.md: this file's index line only.

## Tests

New specs (paths under `eventgenie-front/src/app/`):

- `features/tenant-shell/tenant-nav.calendar.spec.ts` (10): on (right after
  Team, open, `/calendar`); `eventCalendarEnabled` false (locked); absent
  (hidden, Team exactly as before); flag off (hidden); plan not loaded
  (locked); event admin (Calendar alone; no Users heading without the
  calendar); `teamMembers` off (Calendar stays); the sidebar's locked click
  (badge, `aria-disabled`, upgrade prompt, never the page) and open click;
  the route's guards and data.
- `core/models/event-calendar.model.spec.ts` (10): grid sizes (December
  2026 35 days, August 2026 42, February 2027 28), single-day and
  multi-day placement, days apart not joined, "+N more", today and outside
  days, time labels, today in South Africa, `?month=` and month roll-over,
  the agenda.
- `features/events-calendar/calendar-page/calendar-page.spec.ts` (12),
  through the real router: the request's range, single-day and multi-day
  placement in the grid, today and the key, "+3 more" opening the day, the
  click to `/events/:id/manage`, Previous/Next/Today, `?month=` with 6
  weeks, the phone agenda, the upgrade message (with and without See plans),
  a range code never shown.
- Added to `features/admin/subscription-tiers/subscription-tiers.spec.ts`
  (2) and `features/admin/custom-tiers/custom-tiers.spec.ts` (2): the
  switch in the form, opened as saved, sent on save and create, the
  "Hidden from organisations" marker. The existing "shows the switches"
  test pins the exact list and gained "Events calendar".

The six affected files together: 66 passed (66). `tsc -p
tsconfig.spec.json --noEmit` clean; `ng build --configuration development`
clean; the production `ng build` clean (30 s, after the firebase.json fix).

Revert-and-fail, each run alone against its spec(s), the file restored
byte for byte after each (checked by SHA-256 and `git diff` against a
backup at the end):

| # | Revert | Result |
|---|---|---|
| R1 | Calendar has no plan setting | 5 failed (locked, absent, not loaded, event admin, locked click) |
| R2 | not tied to the `eventCalendar` flag | 1 failed (flag off) |
| R3 | the heading stays `TENANT_ADMIN`-only | 1 failed (event admin) |
| R4 | multi-day never joined to the day before | 2 failed (model, page) |
| R5 | a busy day shows everything, no "+N more" | 2 failed (model, page) |
| R6 | an earlier end not read as after midnight | 3 failed (labels, agenda, phone) |
| R7 | today is the UTC date | 1 failed |
| R8 | the grid is the month only | 14 failed |
| R9 | phones get the grid | 1 failed (phone agenda) |
| R10 | `EVENT_CALENDAR_NOT_ON_PLAN` treated as any failure | 2 failed (both upgrade tests) |
| R11 | any refusal's message shown | 1 failed (range code) |
| R12 | an event opens `/events/:id` | 1 failed (agenda link) |
| R13 | no switch on standard tiers | 3 failed |
| R14 | no switch on custom tiers | 2 failed |

Layout, in headless Chrome (a temporary harness with the real TenantShell
and page and mocked responses, deleted afterwards), at 360, 390, 768 and
1280 px: no sideways scroll; nothing overflows its day; agenda at 360 and
390, grid at 768 and 1280; cards at least 44 px tall on phones, no target
under 24 px; Tab reaches every calendar link and button at every width;
Enter on "+3 more" opens the day's list, Escape closes it; the upgrade
message at 360 and 1280; the locked item badged; no console errors. Two
fixes came from it: a continuing entry stayed inside the grid's outer
edges, and names wrap to two lines (they cut to three letters at 768).

Full suite (`ng test --watch=false`, PowerShell, in the worktree):

- Run 1 (2026-12-08, about 06:10 SAST): 5 files failed, 12 tests failed,
  2888 passed (2900), 1417 s (the machine stalled: single tests took over
  1350 s). `check-in.spec.ts` (4), `check-in.stats.spec.ts` (4),
  `online-days.organiser.spec.ts` (2): timeouts, all pass run alone (the
  known load failures). `privacy-policy.spec.ts` (1): known, fails on `dev`
  too (the spec expects "Twilio:", the page says "SMSPortal:").
  `core/seo/crawl-files.spec.ts` (1): **real**, `/calendar` not noindexed
  in production's `firebase.json`; fixed (see Changes), then passes.
- **Run 2, after the fix: 271 files passed, 1 failed (272); 2899 tests
  passed, 1 failed (2900), 25 s: only `privacy-policy.spec.ts`, the known
  failure on `dev`.**

## Open items / next

- **F1 needs Levy's word**: Calendar sits under the Users heading, after
  Team, and event admins now see a Users heading holding only Calendar.
  Say if it should be a top-level item instead, or tenant admins only.
- **Backend D2** (from the backend round) still stands: existing custom
  tiers start with the calendar on.
- Found, not fixed (shared sidebar, out of scope): a locked sidebar entry
  doesn't really block the click. Angular's `RouterLink` navigates even
  after the sidebar's `preventDefault()`, so the route's `tierGuard` is
  what stops it, sending the user to the dashboard with the prompt open.
  From the Team page, clicking a locked Calendar moves you to the
  dashboard. Vendor Space and Vendor Discovery behave the same today.
- Backend changelog mismatch: it names `/events/:id` as an event's page;
  the frontend has no such route (F2: `/events/:id/manage`).
- A multi-day event that starts before the shown grid isn't joined on the
  grid's first day: the response only carries days in the range, so there
  is no day before to join to. Its "Day N of M" also counts only the days
  in the range. The backend could send each event's first and last date
  (or its total day count) if this matters.
- The phone agenda lists only days with events; today is marked only if
  it has one.
- `privacy-policy.spec.ts` still fails on `dev` and `main` (expects
  "Twilio:"): a one-line spec fix, out of scope.
- `eventCalendar` is on unless production's `FEATURES_DISABLED` names it.
- Synced to the backend (STEERING "Project rules"): branch
  `docs/events-calendar-frontend-changelog` from `origin/dev` (84d4751, which
  has the backend calendar merge, PR #101), this file and STEERING.md's index
  line; both repos' STEERING.md and all 9 changelog files checked with `cmp` and
  SHA-256. Nothing committed in either repo.
