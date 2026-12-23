# Ticket 16 UI polish, Round 9 frontend: the service hours picker, hours shown everywhere, and the Vendors column on Users

## Ticket and round

Ticket 16, UI polish, Round 9 (frontend), on top of the backend's Round 8
(`2026-12-23-2238-ticket-16-service-hours.md`, merged into backend dev at
07da277): a picker for a service's operating hours in place of the
free-text days and hours, the hours shown wherever a service is, and a
vendor admin's vendors on the Users table.

## Branch

`feat/ticket-16-service-hours-frontend` (evelope-front), from `dev` at
79908ef (up to date with `origin/dev`, Round 7 merged), worked in the
worktree `eventgenie-front/tmp/hours`. Run against a local backend on
backend dev (07da277). Started 23 Dec, 23:00 SAST.

## Status

Done, not committed. Every item built and checked: the specs, 50 revert-and-fail
mutations (all caught), the build, the spec typecheck, the full suite (0
failures), the browser at 360, 390 and 1280px, and a real run against a
local backend on backend dev. Docs synced to backend
`docs/ticket-16-service-hours-frontend` (worktree, from backend dev at
b86a2ba).

## Brief

As given (2026-12-23). Work in `evelope-front` only, apart from the backend
sync at the end. Read the Round 8 backend changelog on backend dev first,
especially its frontend notes; audit the service create and edit dialog
(its "Availability" section with free-text Operating days and Operating
hours), every place that shows a service's days or hours (tenant vendor
detail, Discover profile, the event's Nearby, super admin services), and
the Users table and how it shows event assignments; stop and report if
anything doesn't fit.

1. Hours picker (designed by Levy), replacing the two free-text fields.
   Seven day pills, Monday to Sunday: selected is open, unselected closed.
   Each selected pill has a small clock button opening a modal with a
   two-handle slider from 00:00 to 23:59, the full day by default ("Open 24
   hours"), with dots along the track; dragging the handles in sets the
   hours. 15-minute steps; arrow keys for keyboard users; the open and
   close times beside the slider. "Same hours for all open days" copies one
   day's hours to every selected day. Saving sends `operatingSchedule`: one
   entry per selected day (MONDAY to SUNDAY, open and close in HH:MM); no
   pills selected sends `[]`; "Hours not set" (a clear action) sends null;
   untouched keeps it. The server's 422 message shown as it comes. Times
   shown as "08h00"; the backend always gets "08:00".
2. Hours shown everywhere services are shown: a compact summary grouping
   days with the same hours ("Mon–Fri 08h00–17h00 · Sat 08h00–13h00 · Sun
   closed"); "Open 24 hours" for 00:00–23:59; nothing (or "Hours not set")
   for null. One shared component.
3. Users table: a Vendors column for vendor admins showing their assigned
   vendors (`vendorSpaces`), styled like the Events column for event
   admins; archived ones marked as archived events are; other roles show
   nothing in it.
4. Every use of the old `operatingDays` and `operatingHours` removed from
   the frontend.

Rules: existing components and the shared wording; 44px tap targets (the
pills and the clock button), visible focus; the slider works by touch,
mouse and keyboard with accessible labels ("Opens at", "Closes at"); 360,
390 and 1280px with no sideways scrolling and no console errors. Tests:
revert-and-fail for each item; the full suite with 0 failures on mains
power with the PC and screen kept awake; the build and spec typecheck
clean; a run against a local backend on dev's code with a test `.env` (no
real keys). Backend sync as usual. Report with before and after
screenshots at 390px (the hours modal included). Don't commit.

## Audit summary

Nothing that didn't fit, so the build went ahead.

**The service dialog** (`vendor-space-detail`): "Availability" held two
text inputs bound to `serviceForm().operatingDays` / `operatingHours`,
sent trimmed or left out (`undefined`), so a field could never be cleared.
The dialog is a `ConfirmModal` (size lg) on the shared modal shell; the
shell already stacks (only the top modal answers Escape and traps Tab), so
a second modal can open over it.

**Where a service's days or hours were shown:** only the tenant vendor
page (`vendor-space-detail.html`, "days, hours" as one muted line). The
Discover profile, the super admin's services page and the event's Nearby
showed no hours. Nearby's results are vendor cards without services
(Round 5: picture, name, location, description); a card opens the
profile, which now shows the hours. The models carried the old fields in
three places (`VendorService`, `CreateVendorServiceDto`, the public
listing's services), normalised in `vendor.service.ts`'s public profile
mapping; five spec fixtures named them.

**The Users table** (Team ▸ Users, `TeamPage` → shared `MemberList`): one
assignments column, "Events", filled for event admins (each event, an
archived one with a muted "(archived)"), "All events" for tenant admins,
"—" for everyone else. Rows come from `GET /api/users`; the backend's
Round 8 adds `vendorSpaces: [{ id, name, isArchived }]` on the same rows.
The 422 for bad hours (`VENDOR_SCHEDULE_INVALID`) already fell through
`vendorErrorMessage` to the server's message.

## Decisions

Taken here, within the brief; for Levy to confirm.

1. **Picker layout.** Each day is a pill; an open day's pill is filled and
   joined to its clock button (44×44). The pills wrap: one or two rows at
   1280, three or four at 360. Under them, the week's summary (the same
   words every screen shows) and "Clear hours".
2. **Not set vs closed every day.** Both have no pill selected, so the line
   under the pills says which: "Hours not set" (null) or "Closed every
   day" (`[]`). "Clear hours" goes back to not set; it is offered only
   while hours are set. Selecting a pill from not set opens that day all
   day.
3. **"Untouched" is compared, not tracked.** The dialog keeps the hours it
   opened with and sends `operatingSchedule` only when the picker's value
   differs (the same days and times in any order count as unchanged). A
   change put back sends nothing, which the server treats the same.
4. **The hours modal.** Title "Monday's hours"; "Opens at" and "Closes at"
   with their times above the slider's two ends; a scale (00h00, 06h00,
   12h00, 18h00, 23h59) and a dot each hour along the track, the dots
   inside the range in white; "Open 24 hours" under the slider, or "08h00
   to 17h00". Two text actions: "Open 24 hours" (puts the handles back at
   the ends, shown when they aren't) and "Same hours for all open days"
   (shown with two or more open days; applies and closes). Done applies;
   Cancel, ✕ and Escape leave the day as it was, asking "Discard your
   changes?" once a handle has moved (the shared modal rule).
5. **The slider** is two native range inputs over one track: native
   keyboard (arrows 15 minutes, Home/End, Page Up/Down), touch and mouse,
   and screen readers get a slider each with its label and the time as
   `aria-valuetext` ("08:00", read as a time; the screens show "08h00").
   Steps 0–95 are 00:00–23:45, step 96 is 23:59. A handle stops one step
   short of the other, so open is always before close. A time off the
   15-minute grid from the server (08:10) is kept until its handle moves.
   Handles are 28px (the inputs are 44px tall).
6. **The summary.** Days with the same hours share a group even when apart
   ("Mon, Wed, Fri 08h00–17h00"); runs of days read as ranges ("Mon–Fri",
   "Sat–Sun"); groups in the order of their first day; closed days
   together ("Thu, Sat–Sun closed"). One phrase when the whole week
   agrees: "Open 24 hours", "Every day 08h00–17h00", "Closed every day".
   Within a group, all day reads "open 24 hours". Each group stays on one
   line; a narrow screen wraps between groups. Screen readers hear the
   days and times in words ("Monday to Friday, 08:00 to 17:00; Saturday,
   08:00 to 13:00; Sunday, closed"). A small "HOURS" label sits before it.
7. **Not set, per screen:** "Hours not set" on the organisation's own
   vendor page and the super admin's services (the people who can fix
   it); nothing on the Discover profile (a searcher can't).
8. **The Vendors column** is a second column after Events, on the shared
   `MemberList` (a `vendorsHeading` input, so other uses are unchanged).
   A vendor admin's cell lists their vendors as the Events column lists
   events (same list, same muted "(archived)"); a vendor admin with none
   reads "None assigned"; every other role's cell is empty, and on the
   phone card that line is left out. The column shows while vendor admins
   can be added (vendors on and the plan has the marketplace) or anyone
   is one; otherwise it isn't there. The role decides, not the list: an
   event admin with old vendor links shows nothing (the backend sends `[]`
   for them anyway). The Events column is unchanged ("—" for vendor
   admins).
9. **The table's action links wrap when short of room.** With six columns,
   1280px squeezed Email until addresses broke mid-word; the action links
   no longer hold one line together (each link still never breaks), so at
   1280 they stack and the other columns keep their width. Where the table
   fits, nothing changes.
10. **The 422** is listed with the codes whose message is shown as it is
    (`VENDOR_SCHEDULE_INVALID` beside the plan limit's code), so it can't
    be given other words by accident; the dialog stays open.
11. **Reading the server.** `operatingSchedule` is read in one place
    (`readSchedule`): a list keeps only well-formed days (known day, once,
    HH:MM, open before close), sorted Monday first; anything else is not
    set. An older server's `operatingDays`/`operatingHours` are never
    read or shown.

## Changes

### 1. The hours picker

- New `core/models/service-hours.util.ts`: the week (`SCHEDULE_DAYS`),
  "08:00" ↔ minutes, `screenTime` ("08h00"), `readSchedule`,
  `sameSchedule`, `scheduleGroups` and `scheduleSummary`, and the shared
  words ("Open 24 hours", "Hours not set", "Closed every day").
- New `features/vendor-space/service-hours/service-hours-picker.ts`
  (`.html`, `.css`): the pills, clock buttons, summary line, "Clear
  hours", and the hours modal on the shared `ModalShell` with
  `ModalCloseButton` and `Button`.
- `vendor.model.ts`: `ScheduleDay`, `OperatingScheduleEntry`,
  `OperatingSchedule`; `VendorService`, `CreateVendorServiceDto` and the
  public listing's services carry `operatingSchedule` in place of the two
  old fields.
- `vendor-space-detail.ts` / `.html`: the picker in "Availability" ("the
  days and hours this service is open"), `serviceSchedule` and the hours it
  opened with; the save sends `operatingSchedule` only when changed.
- `vendor-errors.ts`: `VENDOR_SCHEDULE_INVALID`, shown as the server words
  it.

### 2. Hours shown everywhere

- New `features/vendor-space/service-hours/service-hours.ts`
  (`app-service-hours`): the summary line, with `unsetLabel`.
- The organisation's vendor page (each service, "Hours not set" for null),
  the Discover profile (each service; nothing for null), the super admin's
  services (each service, "Hours not set" for null).
- `vendor.service.ts` (service rows and the public listing) and
  `vendor-admin.service.ts` (the super admin's services) read the field
  with `readSchedule`.

### 3. The Users table's Vendors column

- `user.model.ts`: `MemberVendorSpace`, `TeamMember.vendorSpaces`
  (optional: an older server sends none).
- `member-list.ts`: `vendorsHeading` and `noVendorsLabel` inputs, the
  column, the row's `vendors`; the action links wrap when short of room.
- `team-page.ts` / `.html`: each row's vendors for `EVENT_VENDOR`, the
  column's heading while it applies.

### 4. The old fields gone

No source file names `operatingDays` or `operatingHours` (a spec checks).
The five spec fixtures that carried them now carry `operatingSchedule`.

## Tests

- **New specs.** `service-hours.util.spec.ts` (reading, sorting,
  comparing, the grouping and the words); `service-hours-picker.spec.ts`
  (pills, clock buttons, the modal, the slider's steps and clamping, "Open
  24 hours", "Same hours for all open days", Cancel and Discard, Clear
  hours, the summary component); `vendor-space-detail.round-9.spec.ts`
  (what the save sends: the list, `[]`, null, nothing when unchanged; the
  422 shown as the server words it; the list's summaries; a scan that no
  source file names `operatingDays` or `operatingHours`);
  `team-page.round-9.spec.ts` (the Vendors column, archived marked, "None
  assigned", other roles empty, when the column shows, the action links
  wrapping). Fixtures and an hours test each in `admin-vendors.spec.ts` and
  `public-profile.spec.ts`; fixtures in `vendor-discovery.listing.spec.ts`
  and `vendor-space-detail.round-5.spec.ts`.
- **Focused run** of the touched areas: 39 files, 428 tests, all pass.
- **Revert-and-fail:** 50 mutations, each undoing one piece of the four
  items (the payload rules, the clamping, the 15-minute steps, the labels,
  the grouping, each screen's summary, the column, the archived mark, the
  wrap, the 422 words, the reading of the server); all 50 caught, and the
  sources checked identical afterwards. Run on mains power with the PC and
  screen kept awake.
- **Build:** `ng build` (production) clean, no warnings. **Spec
  typecheck:** `tsc -p tsconfig.spec.json --noEmit` clean.
- **Full suite** (mains power, kept awake): 360 files, 3678 tests, 0
  failures.
- **Browser** (mocked responses, headless Chrome) at 360, 390 and 1280px:
  the vendor page, the service dialog, the hours modal, the Discover
  profile, the super admin's services and Users: no sideways scrolling, no
  overflow, no tap target under 44px, no console errors. The slider moved
  by touch (phone) and by mouse (1280) from 08h00–17h00 to 05h00–21h00, and
  by the arrow keys to 05h45–21h30; Tab stays in the modal.
- **Real run** against a local backend on backend dev (07da277, with
  Round 8), a scratch database and a test `.env` (no real keys), 13 of 13
  passed: create saves Mon–Fri 08:00–17:00 and Sat 08:00–13:00 (the old
  fields neither sent nor written) and the list shows it; an edit leaving
  the hours alone sends no `operatingSchedule` and keeps them; Clear hours
  saves null (NULL in the database) and shows "Hours not set"; no pills
  saves `[]` and shows "Closed every day"; a bad time shows the server's
  422 ("Wednesday's opening time must be before its closing time."); all
  day on seven days shows "Open 24 hours" on the profile; Users shows a
  vendor admin's two vendors, one "(archived)", "None assigned" for one
  with none and nothing for other roles; the super admin's services show
  the hours. Only localhost was called; no console errors. The scratch
  database and backend worktree were removed afterwards.

## Before and after (390px)

In `eventgenie-front/tmp/r9-screenshots/` (not in the repo):

- `before/` and `after/`: `detail-390` (the vendor page's services),
  `dialog-390` (the service dialog's Availability), `profile-390` (the
  Discover profile), `admin-services-390` (the super admin's services),
  `users-390` and `users-1280` (Team ▸ Users).
- `after/` only: `hours-modal-default-390` (a new day, "Open 24 hours")
  and `hours-modal-set-390` (08h00 to 17h00).
- `real-backend/`: the same screens against the local backend, with the
  422 toast (`real-422-390`).

## Open items / next

- **The Users table at 1024px** (1280 at 125% zoom) was already broken on
  dev: emails break a few letters a line and the table runs past the right
  edge. With this round it no longer runs past the edge (the action links
  wrap), but emails still break mid-word. A fix (the card layout up to a
  wider breakpoint, or a narrower Actions column) is a separate change;
  not done here.
- The later clean-up drops `operatingDays` and `operatingHours` from the
  database (backend).
