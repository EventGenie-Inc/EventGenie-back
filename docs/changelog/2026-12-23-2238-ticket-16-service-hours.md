# Ticket 16, UI polish: Round 8 (backend), service hours and vendor admins on the users list

## Ticket and round

Ticket 16, UI polish. Round 8, backend: structured operating hours for
vendor services (one field replacing the free-text days and hours), and a
vendor admin's assigned vendor spaces on the users list.

## Branch

`feat/ticket-16-service-hours`, from `origin/dev` (f773b55, up to date),
in the worktree `.claude/worktrees/ticket-16-service-hours`. Ticket 18 was
being built in the main checkout at the same time, so this round used its
own `node_modules` copy (so `prisma generate` didn't replace ticket 18's
client), its own test database `evelope_test_hours` and its own drift
shadow `evelope_test_hours_shadow`.

## Status

Done. 43 new tests pass; 19 revert-and-fail mutations all caught.
`npm run db:check-drift` passes. Full suite: 2,350 passed, 10 skipped, only
the 2 known db-guard failures (220 files), on mains power and kept awake,
with a test `.env` holding no real keys. Approved by Levy (2026-12-23),
every decision confirmed; committed, pushed and merged into dev.

## Brief

As given (2026-12-23), in short.

**Decided by Levy (23 Dec):** a service's hours are one structured field,
a list of `{ day, open, close }`. A day not in the list is closed; open all
day is 00:00 to 23:59; null means the vendor hasn't set hours. The old
free-text `operatingDays` and `operatingHours` are not converted (dev test
data only; production has no vendors). They stay in the database unused and
are dropped in the later clean-up.

**Audit first:** (1) where `operatingDays` and `operatingHours` are written
and read; (2) how `GET /api/users` returns event admins' events, and how
vendor admins are assigned to vendor spaces.

**Build:** (3) additive migration, `VendorService.operatingSchedule` (jsonb,
nullable). (4) Checked on create and edit: at most 7 entries, each day once,
MONDAY to SUNDAY; HH:MM 24-hour, 00:00 to 23:59, open before close; sorted
Monday to Sunday when saved; a bad value is a 422 with a clear message; null
clears, left out keeps. (5) Every response that carried the old fields
carries `operatingSchedule` instead; the old fields leave the responses and
are ignored when sent. (6) Vendor admins get their assigned vendor spaces
(id and name) on the users list, as event admins get their events.

**Tests** (revert-and-fail), full suite on mains power and kept awake (only
the 2 known db-guard failures), `npm run db:check-drift`, a test `.env`
with no real keys.

## Audit summary

**1. The old fields.** Written in one place each: `vendorRepository.
createService` and `updateService` (straight from the body, any string).
Read explicitly only by discovery's public allowlist (`vendor-discovery.ts`
`publicListingSelect`, which serves Browse, Nearby by coordinates or by
event, and the profile `discover/:id`). Everywhere else they went out
implicitly, because the service rows are whole rows (only the old image
lists were left out, `OLD_IMAGE_LISTS`):
- tenant: `GET /api/vendors` (each space's services), `GET /api/vendors/:id`,
  `GET /api/vendors/mine`, the services list and one service, and the
  create, edit and reactivate responses;
- super admin: `GET /api/admin/vendors/:id` (every service) and
  `GET /api/admin/vendors/:id/services`.
The super admin list (`GET /api/admin/vendors`) and products never carried
them. Also mentioned in `documentation-generator/` (API and ERD docs).
Nothing else reads them (no search, no export).

**2. The users list.** `GET /api/users` for a tenant admin is
`userService.getTeam`: each member's row is the user plus `status`,
`locked`, `isCreator` and `assignments` (`[{ eventId, eventName,
eventIsArchived }]`, from `EventAssignment`, on every row, empty when there
are none; archived events included). The same row comes back from
`PUT /api/users/:id/assignments`, `POST /api/users/:id/reinstate` and
`GET /api/users/locked` (`getMember`/`getTeam`). A super admin's
`GET /api/users` and `GET /api/users/:id` are the plain user rows, with no
assignments. Vendor admins (`EVENT_VENDOR`) are linked to spaces through
`VendorSpaceUser` (many to many), by `POST /api/vendors/:id/users` or by
accepting a vendor-admin invitation. The vendor admin rule: a link counts
only for a space in the user's own organisation.

Nothing in the brief didn't fit, so the build went ahead.

## Decisions

Taken here, within the brief; all confirmed by Levy (2026-12-23).

1. **Days exactly `MONDAY` … `SUNDAY`** (upper case, like the category
   enum). `monday` is refused, not normalised.
2. **Times exactly `HH:MM`, two digits each.** `8:00`, `24:00`, `08:60`
   and `5pm` are refused. Open must be strictly before close, so equal
   times and hours past midnight (22:00 to 02:00) are refused. A late
   closing is entered as 23:59.
3. **Keys other than day, open and close are dropped** from an entry, not
   refused (the same as unknown keys on the body). The saved entry has only
   those three keys.
4. **An empty list is kept as `[]`**, meaning closed every day. It isn't
   turned into null (not set).
5. **One error code for every refusal:** 422 `VENDOR_SCHEDULE_INVALID`, and
   the message names the day and the problem (for example "Wednesday's
   opening time must be before its closing time."). A service of another
   organisation is still the 404 it was, checked before the hours.
6. **The users list's field is `vendorSpaces: [{ id, name, isArchived }]`,
   on every row**, empty for every role but `EVENT_VENDOR`. It sits on the
   same rows that carry `assignments` (the team list and the member row the
   assignment, reinstate and locked endpoints return), beside them rather
   than mixed into them. `isArchived` was added, beyond the brief's "id and
   name", because event assignments list archived events with
   `eventIsArchived`, and a link to an archived space stays (it counts
   again on restore). Oldest link first, as assignments are.
7. **Only the organisation's own spaces**, as the vendor admin rule
   counts them. A link to another organisation's space (assign refuses
   one) is not shown.
8. **A non-vendor's leftover links are not shown.** A user changed from
   `EVENT_VENDOR` to another role keeps their `VendorSpaceUser` rows
   (nothing removes them). Their row shows `vendorSpaces: []`.
9. **`GET /api/users/:id` unchanged:** it is the plain user, without event
   assignments, so vendor spaces stay off it too. The super admin's
   `GET /api/users` is unchanged in the same way.

## Changes

- **Migration `20261223223000_ticket_16_service_hours`:** `ALTER TABLE
  "VendorService" ADD COLUMN "operatingSchedule" JSONB;` Additive and
  nullable, with no backfill. `operatingDays` and `operatingHours` stay, unused.
- **`prisma/schema.prisma`:** `VendorService.operatingSchedule Json?`, with
  comments on the new field and the two old ones.
- **New `src/modules/vendor/vendor-service-schedule.util.ts`:**
  `parseOperatingSchedule` (undefined, null or the checked and sorted list,
  else 422), `SCHEDULE_DAYS`, `OperatingScheduleEntry`.
- **`vendor.types.ts`:** the service DTOs take `operatingSchedule` instead
  of `operatingDays`/`operatingHours`; `VENDOR_ERROR_CODES.SCHEDULE_INVALID`.
- **`vendor.service.ts`:** `createService` and `updateService` parse the
  hours (after the space lookup and with the category).
- **`vendor.repository.ts`:** `OLD_SERVICE_FIELDS` (the old image lists
  plus the old hours) is omitted from every service read and write; the
  hours are written as given, SQL NULL when cleared, and not touched when
  left out. The old fields are never written. New
  `findSpaceLinksForTenant`.
- **`vendor-discovery.ts`:** the public allowlist has `operatingSchedule`
  in place of the two old fields (Browse, Nearby, the profile).
- **`vendor-admin.repository.ts`:** the super admin's space detail and
  services list omit `OLD_SERVICE_FIELDS`.
- **`user.service.ts`:** `toMemberView` adds `vendorSpaces`; `getTeam` and
  `getMember` load the organisation's links.
- **`documentation-generator/api-doc.cjs`, `erd-doc.cjs`:** the new field;
  the old ones marked unused.

## Tests

**New: `tests/vendor/ticket-16-service-hours.test.ts` (43 tests).**
- Valid: the brief's example sent Friday first (saved and returned Monday,
  Friday); all seven days reversed; an edit sorting too; all day 00:00 to
  23:59; an empty list (kept `[]`); left out on create (null); extra keys
  dropped.
- Refused, each on create (nothing created) and on edit (name and hours
  unchanged), 422 `VENDOR_SCHEDULE_INVALID` with its message: an unknown
  day, lower case, no day, the same day twice, `8:00`, `24:00`, `08:60`,
  `5pm`, a number, no close, open after close, open equal to close, past
  midnight, 8 entries, a string, an object, an entry that isn't an object.
- Editing: left out keeps; a new list replaces; null clears (SQL NULL,
  checked in the database); left out again stays null.
- Old fields: sent on create and edit, accepted and ignored (columns stay
  null). A service with old text saved has `operatingSchedule` and neither
  old key in: the organisation list, one space, the services list, one
  service, a vendor admin's `/mine` and space, browse, nearby, the profile,
  the super admin's space and services, and the archive and reactivate
  responses.
- Users list: a vendor admin's two spaces (one archived) in link order; a
  link to another organisation's space not shown; a vendor with no links
  `[]`; an event admin's assignments as before and `vendorSpaces: []`,
  including when they still have a link from an earlier vendor role; the
  tenant admin `[]`; another organisation's people absent; `GET
  /api/users/:id` unchanged; unlinking removes the space.

**Changed:** `vendor-admins.test.ts` and `vendor-public-profile.test.ts`
(the public listing's service keys: `operatingSchedule` in place of the
two old ones).

**Revert-and-fail (19 mutations, each applied alone and the new file run;
sources restored and checked by hash): all caught.** Any day accepted;
duplicate days accepted; a loose time format; open equal to close
accepted; more than 7 accepted; a non-list accepted; not sorted; null not
clearing; left out wiping; the old fields not omitted; an old field
written; discovery showing an old field; discovery without the schedule;
the super admin's services and space showing the old fields; vendor spaces
on every role; other organisations' spaces shown; vendor spaces always
empty; archived spaces dropped. The mutation runs left no rows (checked).

**Full suite** (2026-12-23, 22:47 to 23:01, on `evelope_test_hours`): 220
files (217 passed, 1 failed, 2 skipped); 2,350 tests passed, 10 skipped,
2 failed, the 2 known `tests/auth/db-guard.test.ts` failures and nothing
else. On mains power throughout, kept awake (the call returned a non-zero
previous state); no sleep events (System 506, 507 or 42) in the window.

**`npm run db:check-drift`:** no drift.

## Notes for the frontend

- **The field:** `operatingSchedule` on every service object (tenant
  detail, services, discovery cards and profile, super admin):
  `null` (not set) or a list of `{ day, open, close }`, sorted Monday to
  Sunday, e.g. `[{"day":"MONDAY","open":"08:00","close":"17:00"},
  {"day":"FRIDAY","open":"08:00","close":"13:00"}]`. A day not listed is
  closed; `[]` is closed every day; show "Hours not set" for null and
  "Closed" for a missing day. `00:00` to `23:59` is open all day (show it
  as "Open 24 hours" or similar).
- **Sending:** the whole list on create or edit (`POST/PUT
  /api/vendors/:spaceId/services[/:id]`); `null` clears it; leave the key
  out to keep it. Days in upper case, times `HH:MM` 24-hour with two
  digits, open before close (no past-midnight hours; use 23:59). Order
  doesn't matter (it's sorted on save). A refusal is 422 with `code:
  "VENDOR_SCHEDULE_INVALID"` and a message to show as it is.
- **The old fields are gone from responses** (`operatingDays`,
  `operatingHours`). Sending them still works and does nothing, so the
  current forms don't break until Round 9 replaces them. Existing dev
  services show `operatingSchedule: null` (nothing was converted).
- **Users list:** each row of `GET /api/users` has `vendorSpaces: [{ id,
  name, isArchived }]` beside `assignments`. It is filled for
  `EVENT_VENDOR` rows and `[]` for everyone else, and also comes back from
  the assignment, reinstate and locked endpoints. Mark an archived space
  as archived, like an archived event. `GET /api/users/:id` doesn't carry
  either list.

## Open items / next

- Round 9 (frontend): the hours editor and display; the users list's
  vendor spaces.
- The later clean-up drops `operatingDays` and `operatingHours` with the
  other old columns.
- Merging with ticket 18 (in progress in the main checkout): its changes
  to `vendor-discovery.ts` (a `WEBSITE` audience) are on other lines than
  the allowlist's two old fields. A website listing built on that engine
  goes through the same `publicListingSelect`, so it gets
  `operatingSchedule` and not the old fields once both are on dev.
- The scratch databases `evelope_test_hours` and
  `evelope_test_hours_shadow` can be dropped once this round has merged.
