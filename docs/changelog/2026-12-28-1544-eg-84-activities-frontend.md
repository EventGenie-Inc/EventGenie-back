# EG-84, activities: Round 2 (frontend), the Calendar of activities, making them, and each activity's page

## Ticket and round

EG-84: activities. Round 2, frontend: the Calendar from the backend's
activity feed, making activities from it, and a page for each activity, on
the backend's Round 1 (`2026-12-28-1055-eg-84-activities.md`) and Round 1b
(`2026-12-28-1251-eg-84-activity-options.md`). To-dos are Round 3 and
budgets Round 4, as the backend's changelog plans them.

## Branch

`feat/eg-84-activities-frontend`, from `dev` (d6ab227, up to date with
`origin/dev`), in the worktree `eventgenie-front/tmp/eg84`. Merged into `dev`.

## Status

Done (merged into `dev`).

## Brief

As given (2026-12-28), in short.

**Decided by Levy:** everything on the calendar is an activity, and
activities belong to dates; events show as their own activities. Custom
activities are made from the calendar for one day or several, owned by the
organisation or one of its vendors. Who sees and manages what follows the
backend exactly (read, never reimplemented). Members are view-only and can
remove themselves. To-do lists and budgets come later: their places on the
activity page are shown as coming next only to people who could use them,
or left out. No dead buttons.

**Build:** (1) The Calendar from `GET /api/calendar`: a month view and a
phone agenda; each activity on every day it covers, with its title, time or
"All day", colour and an event mark; fetched per visible range (93 days at
most); each role sees exactly the feed; the vendor admin's empty state
goes. (2) Make one from a day or a "New activity" button: title,
description, location; one or more days, each all day or with a start and
end; an owner (only the allowed ones); an optional linked event; a colour;
people. The backend's own words for every check. (3) The activity's page at
`/calendar/activities/:id`: details, dates, owner, the linked event (a link
only when it can be opened); status with Done and Cancel; people (add and
remove for managers, Leave for members); edit, and delete after asking, for
managers; restore where the backend allows; an event's activity says
"Managed from the event" and links to it. (4) Money access, tenant admins
only: "Let <name> see this activity's money", with a note that budgets come
soon. (5) Permissions from the answer: no buttons a user can't use, no 403
on load; a null answer after a change goes back to the Calendar with a
short message. (6) The Calendar menu item and the upgrade prompt unchanged.

**Rules:** existing components and wording; 44px tap targets; visible
focus; keyboard throughout, choosing a day included; 360, 390 and 1280px
without sideways scrolling or console errors. **Tests:** revert-and-fail
for each item and role; the full suite with 0 failures on mains power, kept
awake; the build and both typechecks; a real run against a local backend on
dev's code with a test `.env`.

**Then (Levy, after the audit):** Round 1b merged on backend dev at
f3079a9: `GET /api/activities/create-options?q=` (owners, `ownerRequired`,
up to 50 linkable events with a name search, `memberOptions`; 403
`EVENT_CALENDAR_NOT_ON_PLAN` without the plan); `moneyAccessOptions` on the
detail and every change's answer, tenant admins only; `member-options`
unchanged. Both EG-84 changelogs' STEERING lines to be carried into the
frontend's copy so both match byte for byte.

## Audit summary

Before building (first pass, stopped): nothing told the frontend who could
be given money access, the owners a user may pick, or the events they may
link; people could be offered only for an existing activity; restore is
possible only straight after archiving (there is no list of archived
activities). Round 1b answered the first three; restore stays an Undo.
The old `GET /api/events/calendar` and its service were only used by the
Calendar page.

## Decisions

- 2026-12-28 (Claude, per STEERING's terminology): the page says
  **Archive**, not Delete, and **Mark as cancelled** / **Mark as done** /
  **Mark as planned** for the status; the confirmation says "It comes off
  the calendar for everyone on it. You can restore it straight after."
- 2026-12-28 (Claude): **Restore is an Undo** on the Calendar's notice
  after archiving ("<title>" was archived. You can restore it now.), since
  the backend offers no list of archived activities. Restoring opens the
  activity again.
- 2026-12-28 (Claude): **nine activity colours** as new tokens
  (`--eg-act-blue` … `--eg-act-grey`, light and dark), the backend's
  nine names. STEERING allows no new colours
  without a reason: the backend stores these nine, and none of the existing
  tokens give nine distinct hues. Without one: an event's activity blue, a
  vendor's teal, the organisation's purple.
- 2026-12-28 (Claude): **activity chips open the activity's page**, event
  activities included (the page links on to the event when it can be
  opened). A day's empty space, its date button, or "+ Add" opens the form
  on that day; "+ New activity" opens it on today, or the month's first day
  when today is not shown.
- 2026-12-28 (Claude): **To-do list** shows as coming next to everyone who
  can open the activity (members will tick off theirs); **Budget** only to
  those with `canSeeMoney`. Neither has a button.
- 2026-12-28 (Claude): the options are asked for **only after the feed
  loads**, so a plan without the Calendar shows the upgrade prompt and no
  403. "New activity" and the day buttons appear only when
  `create-options` offers an owner. `member-options` is asked only when
  `canManageMembers`.
- 2026-12-28 (Claude): **people chosen in the form are added after the
  activity is made**, one by one; anyone refused is named in the
  Calendar's notice with the backend's words, and the activity stays made.
- 2026-12-28 (Claude): the money switch moves at once and then **takes
  every switch from the answer's `hasAccess`**; a refusal puts them back
  and shows the backend's words.
- 2026-12-28 (Claude): times are shown **as entered (SAST)**, never
  converted, as for events (Ticket 18); an end before the start, or
  `endsNextDay`, reads "(next day)".
- 2026-12-28 (Claude): a save refused with 404 for a vendor goes beside
  "For", for an event beside "Event"; others above the buttons.
- 2026-12-28 (Levy): Round 2 approved; every decision above confirmed,
  the nine `--eg-act-*` colours included, as an agreed exception to
  "no new colours", now written in STEERING §5 beside MashWare's.
- 2026-12-28 (Levy): before committing, every activity colour checked for
  contrast in the dark theme, and the form's part of the real run run again
  on the final code (below).

## Changes

New (`eventgenie-front/src/app/`):

- `core/models/activity.model.ts`: the feed, detail, options and input
  types; colours, limits, status and role labels, error codes;
  `activityTimeLabel`, `activityColor`, `activityDateRangeLabel`,
  `activityEntriesByDate` (one entry per day, joined across days and at
  the range's edges, "day 2 of 3"), `buildActivityMonth` (3 a day, then
  "+N more"), `buildActivityAgenda`, `activityEntryDescription` (each
  chip's accessible name). `activity.testing.ts`: fixtures.
- `features/events-calendar/services/activity.service.ts`: the feed,
  `create-options`, the activity and every change, member options, money
  access (PUT on, DELETE off).
- `features/events-calendar/activity-form/`: the make-and-edit dialog
  (`app-confirm-modal`): title, days ("+ Add a day" with the next date and
  the same hours, at most 62; all day ticked by default; "Ends the next
  day"), "For" (shown when there is a choice or one is required; one
  required owner chosen for them), "Event" ("No event" and the offered
  events with their first date; a name search when 50 come back),
  location, description, colour (Automatic and the nine, radio swatches),
  people (making only). The backend's messages checked before sending, its
  refusals placed beside their field. Editing saves only when something
  changed, and never sends an owner or event the user can't change.
- `features/events-calendar/activity-page/`: the page (loading, not found,
  off the plan, error with Retry); the header with colour, status and
  event mark; "Managed from the event" with "Open the event" when it can be
  opened; Edit, the status buttons and Archive for `canEdit`; When; About
  (For, the event as a link only when `canOpen`, location, made by);
  People (the shared `AssignmentPicker` for managers, a list and Leave for
  members); Money for `moneyAccessOptions`; To-do list and Budget as coming
  next. A null answer or a 404 after a change goes back to the Calendar
  with a notice (`calendar-notice.ts`).
- `features/tenant-shell/eg-84-activity-route.spec.ts`.

Changed:

- `features/events-calendar/calendar-page/`: rewritten on the activity
  feed, per month grid; day buttons with a roving focus (arrows ±1 and ±7
  days, Home and End, moving into the next or previous month); the key
  (event mark, Done, Cancelled) and a hint; chips 44px tall linking to the
  activity; "Nothing on the calendar in <month>." for everyone, the vendor
  admin's old empty state gone; the phone agenda with "+ Add" per day; the
  day list's "+ Add an activity"; the notice banner (Restore, people not
  added). Its two specs rewritten.
- `features/tenant-shell/tenant-shell.routes.ts`: `calendar/activities/:id`
  with the Calendar's guards and data.
- `shared/components/assignment-picker/assignment-picker.ts`: its select at
  least 44px tall (it was 41px; used elsewhere too).
- `src/styles.css`: the nine `--eg-act-*` tokens, light and dark, and their
  `.eg-act-color--*` classes.

Removed: `features/events/services/event-calendar.service.ts` (the old
feed; the backend keeps `GET /api/events/calendar` for now).

## Tests and checks

- Specs: the model 7, the form 16, the page 18, the Calendar 19 and 3, the
  route 6.
- Revert-and-fail: 24 mutations, all caught after three tests were
  strengthened (Leave without `canLeave`, the answer's `hasAccess`, an end
  before the start without the flag): Edit and Archive without `canEdit`;
  the picker or member-options without `canManageMembers`; Leave without
  `canLeave`; money without `moneyAccessOptions`; the answer's `hasAccess`
  ignored; a refused switch not put back; a null answer staying on the
  page; an event linked without `canOpen`; Budget without `canSeeMoney`;
  `ownerRequired` unchecked; one required owner not chosen; a fixed event
  sent; no search at 50 events; vendor and any-404 placement; create
  offered without owners; the feed a day short; options before the feed;
  the empty state gone; arrows up and down; the 3-a-day limit; "(next
  day)"; the route without its guards. The 44px rule is guarded by the real
  run's layout check (it caught the picker's 41px select).
- Full suite: 4,651 tests, 0 failures (mains power, kept awake; one earlier
  run failed the Ticket 16 rename guard on the backend's "Vendor space not
  found" in the form's code, now matched as "Vendor …").
- `tsc -p tsconfig.app.json` and `tsconfig.spec.json` clean; the production
  build clean (initial 1.25 MB, 333.79 kB compressed).
- Real run: a local backend on dev's code (f3079a9) with a test `.env` and
  an auth stand-in, the production build in Chrome, on mains power: 82
  checks passed. A tenant admin, an event admin locked to one event, a
  plain member and a vendor admin each saw exactly the feed, with no
  refused request on load; a one-day activity linked to an event with two
  people, a three-day one for a vendor, a vendor admin's all-day one; each
  role's owners, events and people; Done, Cancelled, Planned, Archive and
  Restore; Leave; adding and removing people on an event's activity; the
  money switch on and off; an event renamed and given a day, its activity
  following on all three days; keyboard and focus; 360, 390 and 1280px
  without sideways scrolling or console errors; a plan without the
  Calendar showing the upgrade prompt. Screenshots in `tmp/eg84b-shots`.
- Contrast (WCAG AA), both themes, computed from the tokens and measured
  again in Chrome with all nine colours on the month (they agree): words on
  their chip at least 11.55:1 (dark) and 14.73:1 (light), the time at least
  4.93:1 (dark teal) and 5.16:1; each bar at least 5.18:1 (dark) and 4.25:1
  (light orange) against its own tint, and 6.14:1 and 5.02:1 against the
  day. All pass (4.5:1 for words, 3:1 for the bar); nothing changed. The
  signed-in app has no dark theme, so the dark check adds `eg-dark` to the
  shell, as the public pages do; screenshots 17 to 20 (month and activity
  page, 1280 and 390) are that preview, 16 the light month.
- The form's part of the real run again, on the final code (44 checks, 0
  failures, mains power): one-day, three-day and all-day activities, people
  added, each role's options; and the vendor 404: Soundworks chosen, then
  archived before Create, shows "Vendor space not found" beside "For",
  the dialog open and nothing made (screenshot 15).

## Open items

- The backend's 404 for a vendor still says "Vendor space not found"
  (`activity.service.ts`'s `assertPlacement`); the screen shows it as is.
  "Vendor not found" would match the rest.
- Archived activities can be restored only from the Undo; a list of them
  would need the backend.
- The signed-in app has no dark theme yet: only the public pages switch
  (`.eg-page.eg-dark`). The activity colours' dark set is ready and
  checked; the shell's own header and wordmark are not dark-ready (seen in
  the dark preview screenshots).
- Round 3 (to-dos) and Round 4 (budgets) fill the two "coming next"
  places.
