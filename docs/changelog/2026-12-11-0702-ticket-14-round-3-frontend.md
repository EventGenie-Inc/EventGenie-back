# Ticket 14, Plans and subscriptions: Round 3 (frontend, seats and active events)

## Ticket and round

Ticket 14, Plans and subscriptions, frontend: the screens for backend Round 3
(`2026-12-10-2330-ticket-14-round-3.md`), from its "Frontend" open items.
Seat usage and the seat refusal; the event limit at publish, no longer at
create, the wizard or duplicate.

## Branch

`feat/ticket-14-round-3-frontend`, from `dev` (1f09421, Rounds 1 and 2
frontend merged). Worked in a git worktree at `eventgenie-front/tmp/r3`
(ignored by the repo, node_modules junctioned in); the main checkout was left
on `dev`, clean. Not committed.

## Status

Done: built and tested, full suite green. Not committed. Follow-up 1
(Round 3b, vendor admins as seats): done. Follow-up 2 (Levy's answers: event
usage beside Create event, the ask line, the role change refusal beside the
role): done. Follow-up 3 (a tenant admin with payments off sees neither
line): done. Synced to the backend branch `docs/ticket-14-round-3-frontend` (this file and its index line).

## Brief

As given (2026-12-11), in short:

- First: copy STEERING.md and docs/changelog/ from the backend's `dev`, check
  with cmp and SHA-256, read the Round 3 changelog (its frontend items are the
  brief), start this changelog and its index line.
1. Users page: seat usage from `/me` `seatLimit`, "N of M seats", with no
   limit shown when it's empty. A short note: the account's creator and
   expired invitations aren't counted, so the number can be lower than the
   people listed.
2. Seat refusal: 403 `SEAT_LIMIT_REACHED` can come from invite, resend, add
   member, reactivate and role change. Show the server's message as it is,
   with the existing upgrade link where the other limits show one.
3. Event limit at publish: `EVENT_LIMIT_REACHED` now comes from
   `POST /api/events/:id/publish`. Show the server's message at the publish
   button, with the upgrade link. Create, the wizard and duplicate always
   succeed now: remove their handling of that code.
4. Event usage: any "N of M events" display reads `/me` `eventLimit` instead
   of counting the event list.
5. Rules: plain words; 360px, 390px and laptop width; nothing else changes.
6. Specs, each reverted to see it fail: seat usage shown, and hidden when
   unlimited; the seat refusal message from each action; the publish refusal
   message; create, wizard and duplicate no longer handle the event limit;
   event usage from `/me`. Then the full suite (0 failures expected).
- Sync to the backend per the STEERING rule, on a new backend branch
  `docs/ticket-14-round-3-frontend` from `dev`. Nothing committed in either repo.

## Audit summary

- **Copied from the backend's `dev`** (4065467, Round 3 merged): STEERING.md
  and all 15 changelog files, identical by `cmp`; STEERING.md SHA-256
  `b4559032fc942be1b409be7c8c9d644faa8b5f4139c6c01371bb02e4ada61fdd` in both.
- **Users page** (`features/team/team-page`, `/user-management`, tenant admin,
  behind `teamMembers`): members and pending invitations; invite, resend,
  revoke, change role, suspend and reactivate, each in a dialog that already
  showed the server's message for most refusals. A role change's 403 went
  beside the role field (it assumed the role refusals, which carry no code).
  `/me` was read once by the shell (`TenantSelfService`) and never again.
- **No screen adds a member directly**: nothing in the frontend calls
  `POST /api/users` (members join by invitation only). The add-member refusal
  has nowhere to show; nothing was built for it.
- **The super admin's tenant view** also reactivates a member
  (`POST /api/users/:id/reactivate`); its failure toast was always "Failed to
  reactivate … Please try again."
- **Publish** (Manage event, "Publish" opens a confirm dialog): already showed
  the server's message in the dialog; no upgrade link.
- **Create**: nothing in the frontend calls `POST /api/events`; a new event is
  made by the wizard's materialize. The wizard and duplicate each opened an
  "Event limit reached" dialog (`EventLimitDialog`, "Go to events") on
  `EVENT_LIMIT_REACHED`; nothing else used that dialog.
- **Restore** (super admin, tenant view): still meets `EVENT_LIMIT_REACHED`
  (the backend checks restore); kept as it was.
- **No "N of M events" display exists.** The dashboard counts events by
  status (drafts, published, completed, cancelled), not against the limit;
  the Subscription page lists the limit alone ("Active events: 3"). Nothing
  counted the event list against `maxEvents`.
- **The existing upgrade link for an organisation-wide limit**: the events
  calendar's "See plans" (a tenant admin, payments on;
  `TierGateService.goToSubscription`). Event-scoped limits (guests, sends)
  open the Event Pass gate instead, which doesn't apply to seats or the event
  count.

## Decisions

- 2026-12-11 (Claude): **"See plans"** under a seat or event-limit refusal is
  the calendar's rule: shown to a tenant admin while payments are on; an event
  admin can't open Subscription, and with payments off the server's message
  already says whom to contact. One small shared component
  (`shared/components/see-plans`); the calendar keeps its own button (nothing
  else changes).
- 2026-12-11 (Claude): **Seat usage is hidden** both when `limit` is null and
  when `seatLimit` isn't sent (the `teamMembers` feature off). The note is
  shown with it.
- 2026-12-11 (Claude): **`/me` is read again** when the Users page opens and
  after each change that can move the seat count (invite, resend, revoke,
  role change, suspend, reactivate), so the count isn't the shell's stale one.
- 2026-12-11 (Claude): **A role change refused for seats** shows the message
  at the top of the dialog with "See plans", not beside the role field (the
  other role refusals stay beside it).
- 2026-12-11 (Claude): **The super admin's reactivate** shows the server's
  seat message as its toast; no "See plans" (not a tenant admin).
- 2026-12-11 (Claude): **No event usage display was added** (brief item 4
  reads "any"; none exists). `eventLimit` is typed on the tenant model, ready
  for one. For Levy to decide whether and where one should appear.
- 2026-12-11 (Claude): **`EventLimitDialog` deleted**: the wizard and
  duplicate were its only users. An `EVENT_LIMIT_REACHED` still reaching them
  (an older backend) is handled as any other refusal: the wizard's generic 403
  plan prompt (payments on) or a toast, duplicate's banner.
- 2026-12-11 (Levy): **An "N of M active events" line beside Create event**
  on the events page, from `/me` `eventLimit`, shown only when there's a
  limit, with a short note that drafts aren't counted. Replaces Claude's "No
  event usage display was added" (same day). Built in Follow-up 2.
- 2026-12-11 (Levy): **"See plans" only for tenant admins when payments
  are on; everyone else sees "Ask your account admin to upgrade."** instead.
  Replaces the part of Claude's "See plans" decision (same day) that showed
  everyone else nothing. Built in Follow-up 2.
- 2026-12-11 (Levy): **A seat refusal on a role change shows its message
  inline beside that member's role control** (not a toast), **and the role
  control stays on the previous role.** Replaces Claude's "A role change
  refused for seats" (same day: at the top of the dialog). Built in
  Follow-up 2.
- 2026-12-11 (Levy): **A tenant admin while payments are off sees neither
  "See plans" nor "Ask your account admin to upgrade."**: the server's
  message, with the contact email, is enough. Non-admins still see the ask
  line. Replaces, for that one case, the "everyone else" of the decision
  above (same day). Built in Follow-up 3.

## Changes

All under `eventgenie-front/src/app/`.

### Models

- `core/models/tenant.model.ts`: `PlanUsage { limit: number | null;
  currentCount: number }`; `Tenant.seatLimit?` and `Tenant.eventLimit?` (on
  `GET /api/tenants/me` only). The `maxSeats` comment no longer says "not
  enforced yet".
- `core/models/user.model.ts`: `SEAT_LIMIT_REACHED`.

### Shared

- `shared/components/see-plans/see-plans.ts` (new): "See plans" (a small
  secondary button) for a tenant admin while payments are on, opening
  Subscription through `TierGateService.goToSubscription(feature)`; nothing
  otherwise.

### Users page (`features/team/team-page/`)

- Under the intro, while `/me` `seatLimit.limit` is a number: **"3 of 5 seats
  used."** ("seat" for a limit of 1), then "The person who created this
  account and expired invitations don't use a seat, so this number can be
  lower than the people listed." Nothing while unlimited or not sent.
- `/me` is read when the page opens and after each successful invite, resend,
  revoke, role change, suspend and reactivate (`TenantSelfService.load()`).
- 403 `SEAT_LIMIT_REACHED` from invite, resend, reactivate and a role change:
  the server's message at the top of that dialog (as the dialogs already show
  errors), and "See plans" under it. A role change's other refusals still go
  beside the role field.
- CSS: the heading's text block takes the room beside "+ Invite a teammate"
  (`flex: 1 1 18rem`), so the longer header doesn't push the button under it
  at laptop width; the usage line is 14px, at most 60 characters wide.

### Super admin, tenant view (`features/admin/tenant-detail/tenant-detail.ts`)

- Reactivating a member refused with `SEAT_LIMIT_REACHED`: the server's
  message as the toast, in place of "Failed to reactivate … Please try again."

### Publish (`features/events/manage-event/`)

- The publish dialog already showed the server's message; on
  `EVENT_LIMIT_REACHED` it now shows "See plans" under it
  (`publishLimitReached`). Other refusals unchanged.

### Create, wizard and duplicate

- `features/events/event-wizard/event-wizard.ts`, `.html`: the
  `EVENT_LIMIT_REACHED` branch, `eventLimitMessage`, `goToEventsForLimit` and
  the dialog removed; the comment on the remaining generic 403 (a plan gate)
  rewritten to say the limit is checked at publish.
- `features/events/duplicate-event/duplicate-event-modal.ts`, `.html`: the
  `EVENT_LIMIT_REACHED` branch, `limitMessage`, `goToEvents` and the dialog
  removed.
- `features/events/event-limit-dialog/event-limit-dialog.ts`: deleted (no
  other user).
- `features/events/services/events.service.ts`: comments only (duplicate is
  never refused by the event limit; publish is).

### Unchanged

- The super admin's restore and its `EVENT_LIMIT_REACHED` handling.
- The calendar's own "See plans", the dashboard and the Subscription page.

## Tests

### New and changed specs

- `features/team/team-page/team-page.seats.spec.ts` (new, 12): "3 of 5 seats
  used." with the note; "0 of 1 seat used."; nothing while `limit` is null;
  nothing without `seatLimit`; `/me` read again after a revoke and the new
  count shown. Refused with `SEAT_LIMIT_REACHED` from inviting, resending an
  expired invitation, reactivating and a role change: the server's exact
  message in the dialog and "See plans"; "See plans" opens
  `/subscription?feature=Team%20seats`; payments off: the free-trial message
  and no "See plans"; another refusal: its message and no "See plans".
- `features/admin/tenant-detail/tenant-detail.seats.spec.ts` (new, 2): the
  super admin's reactivate toast is the server's seat message; another
  failure keeps "Failed to reactivate Sue. Please try again."
- `features/events/manage-event/manage-event.publish-limit.spec.ts` (new, 4):
  publish refused with `EVENT_LIMIT_REACHED`: the exact message and "See
  plans", the event still a draft; payments off and an event admin: the
  message, no "See plans"; another refusal: no "See plans".
- `features/events/event-wizard/event-wizard.event-limit.spec.ts` (rewritten,
  3): no event-limit dialog; an `EVENT_LIMIT_REACHED` is a toast (payments off)
  or the generic plan prompt (payments on); another 403 still prompts.
- `features/events/duplicate-event/duplicate-event-modal.spec.ts`: its
  event-limit test now checks there is no dialog and the message is in the
  banner.
- `features/team/team-page/team-page.spec.ts`: answers the page's `/me` read.
- **Event usage from `/me`: no spec**, since there is no display (see
  Decisions).
- **Add member: no spec**, since no screen calls `POST /api/users`.

### Revert and fail

A script (kept outside the repo) breaks one thing, runs the named specs and
puts every file back byte for byte (SHA-256 checked before and after: all
matched). Each mutation failed:

| # | Mutation | Failed |
|---|---|---|
| S1 | seat usage never shown | 3 of 12 |
| S2 | usage shown while unlimited | 1 of 12 |
| S3 | usage counts the people listed, not `/me` | 3 of 12 |
| S4 | the note left out | 1 of 12 |
| S5 | `/me` not read again after a revoke | 1 of 12 |
| S6 | invite: seat refusal not recognised | 1 of 12 |
| S7 | resend: seat refusal not recognised | 1 of 12 |
| S8 | reactivate: seat refusal not recognised | 2 of 12 |
| S9 | role change: seat refusal back beside the field | 1 of 12 |
| S10 | our own words in place of the server's seat message | 4 of 12 |
| S11 | "See plans" shown with payments off | 2 of 16 (seats and publish) |
| S12 | super admin reactivate: generic toast again | 1 of 2 |
| P1 | publish: no "See plans" at the event limit | 1 of 4 |
| P2 | publish: "See plans" on any refusal | 1 of 4 |
| P3 | publish: our own words in place of the server's message | 4 of 4 |
| W1 | wizard: dev's event-limit handling and dialog put back | 2 of 3 |
| D1 | duplicate: dev's event-limit handling and dialog put back | 1 of 11 |

(S1's first form, `return null`, didn't compile, so it was rerun as a
condition that is never true. W1 and D1 first stopped on the deleted folder
and were rerun.)

### Layout (360px, 390px, 1280px)

A temporary harness (the real Users page and Manage event, every API answered
by fixtures, payments on, a tenant admin; deleted afterwards, `angular.json`
restored) in headless Chrome: the Users page with seat usage, long names and
emails, a pending and an expired invitation; the reactivate dialog refused for
seats; the publish dialog refused for the event limit. At every width: no
sideways scroll; the usage line, the dialogs and "See plans" (95×44) are
inside the screen. At 1280 the invite button stays beside the heading and the
note wraps at about 530px. At 360 and 390 the button sits under the note. The
only element reported past the right edge was Manage event's plan badge in
its header on phones, which this change doesn't touch. The only console error
was the harness's own (no `user-management` route in it).

### Full suite and checks

- `tsc -p tsconfig.app.json` and `tsc -p tsconfig.spec.json`: clean.
- `ng build` (production): exit 0, no warnings.
- `ng test --watch=false`, twice in a row (2026-12-11, 17:41 and 17:43
  SAST): **288 files, 3020 tests, 0 failures** both times (47 s and 44 s).

## Open items / next

- ~~**Levy:** an "N of M events" display~~, ~~"See plans" only for a tenant
  admin with payments on~~ and ~~where a role change's seat refusal goes~~:
  answered 11 Dec (Decisions), built in Follow-up 2.
- **Levy:** the other decisions above, still to confirm. ~~The ask line for
  a tenant admin while payments are off~~: answered (neither line), built in
  Follow-up 3.
- **Optional, not built:** the backend changelog suggests the invite button
  could say so up front at the limit. Not asked for here.
- **Noticed, not changed:** the wizard's generic 403 prompt is labelled
  "Creating another event" for any plan gate at create.
- ~~**Backend in flight:** Round 3b (vendor admins as seats)~~: merged into
  the backend's `dev` (26f9904) and done here in Follow-up 1.
- **Ship together** with the backend's Round 3 (on `dev` as 4065467).

## Follow-ups

### Follow-up 1: Round 3b, vendor admins as seats (11 Dec)

**Brief** (as given): vendor admins count as seats (backend Round 3b, on
`dev`). The Users page's seat note says seats cover tenant admins, event
admins and vendor admins, not the account's creator or expired invitations.
Vendor screens: adding or reactivating a vendor user can return 403
`SEAT_LIMIT_REACHED`; show the server's message with the upgrade link, as for
admins; a spec, reverted to see it fail. First copy STEERING.md and
docs/changelog/ from the backend's `dev` again, and sync against the Round 3
changelog with its 3b section.

**Copied again** from the backend's `dev` (26f9904, Round 3b merged; that
checkout was clean on `dev` by then): STEERING.md and all 15 changelog files,
identical by `cmp`. SHA-256: STEERING.md
`2c4d95c3040b12fd54d2d80f7d675d2ad74256307e616441b47492e0fcd3e6c0`,
`2026-12-10-2330-ticket-14-round-3.md`
`e8d9e042e0e5df22c7223113c9eb8f8c477aa57b381f5f2f2690e3ffcca87c77`. This
round's index line was then added again.

**Audit (where the brief didn't match the code):**

- **No vendor screen adds or reactivates a vendor user.** The vendor space
  page's "Assign" only links an existing vendor user to a space
  (`POST /api/vendors/:id/users`). On the backend that takes no seat and
  isn't checked: `withinSeatLimit` is called only from invite, resend,
  direct create, role change and reactivate (`user-invite.service.ts`,
  `user.service.ts`), never from `vendor.router.ts`. So no vendor screen can
  receive `SEAT_LIMIT_REACHED`, and none was changed.
- **Creating a vendor user** (`POST /api/users` with `EVENT_VENDOR`): no
  screen calls it (as in Round 3, nothing in the frontend creates a user
  directly).
- **Reactivating a vendor admin** happens on the Users page, which lists
  every member of the organisation (the same `GET /api/users` the vendor
  space page filters for `EVENT_VENDOR`) and offers Reactivate for any
  suspended member, and on the super admin's tenant view. Both already show
  the server's seat message (the Users page with "See plans"), whatever the
  role. Nothing needed changing there.

**Changes:**

- `features/team/team-page/team-page.html`: the note now reads "Seats cover
  tenant admins, event admins and vendor admins. The person who created this
  account and expired invitations don't use one, so this number can be lower
  than the people listed."
- `features/team/team-page/team-page.seats.spec.ts`: the note's text; a
  suspended vendor admin (Vic) in the fixtures; new test "reactivating a
  vendor admin": the server's message and "See plans".

**Revert and fail** (same script, files restored and hash-checked):

| # | Mutation | Failed |
|---|---|---|
| V1 | the note without vendor admins | 1 of 13 |
| V2 | seat refusal not recognised for a vendor admin's reactivate | 1 of 13 (the vendor test only) |
| S8 | seat refusal not recognised on any reactivate (rerun) | 3 of 13 (now including the vendor test) |

**Layout:** the harness again (a suspended vendor admin added, refused on
reactivate), then deleted, `angular.json` restored: no sideways scroll at
360, 390 or 1280. The note takes five lines at 360 and four at 390, and the
invite button sits under it; at 1280 it is two lines beside the button.
"See plans" is in the vendor admin's refused dialog at every width.

**Checks:** `tsc -p tsconfig.spec.json` clean; `ng build` exit 0, no
warnings; full suite (17:54 SAST): **288 files, 3021 tests, 0 failures**.

### Follow-up 2: Levy's answers to the open questions (11 Dec)

**Brief** (as given): build on the same branch before commit:
1. An "N of M active events" line beside Create event on the events page,
   from `/me` `eventLimit`, shown only when there's a limit, with a short
   note that drafts aren't counted.
2. "See plans" shows only for tenant admins when payments are on. Everyone
   else sees "Ask your account admin to upgrade." instead.
3. A seat refusal on a role change shows its message inline beside that
   member's role control (not a toast), and the role control stays on the
   previous role.

Specs with revert-and-fail for each; layout at 360px, 390px and laptop
width; the full suite; the answers as decisions here; re-sync to the backend
docs branch. Don't commit.

**Changes:**

- `features/events/events-list/events-list.ts`, `.html`, `.css`: beside
  "+ Create Event", while `/me` `eventLimit.limit` is a number: **"2 of 3
  active events."** ("event" for a limit of 1), then "Drafts aren't
  counted." Nothing while unlimited or not sent. `/me` is read when the page
  opens and again after an archive. The usage and the button sit together
  (`.eg-events__create`): on one line at laptop width, the usage above the
  button on phones, both right-aligned.
- `shared/components/see-plans/see-plans.ts`: "See plans" for a tenant admin
  with payments on; anyone else gets "Ask your account admin to upgrade."
  (14px, muted) in its place (`ASK_ADMIN_TO_UPGRADE`). The same everywhere it
  is used: the Users page's four dialogs and the publish dialog.
- `features/team/team-page/team-page.ts`, `.html`, `.css`: a role change
  refused with `SEAT_LIMIT_REACHED` puts the role select back on the role
  they still have and shows the server's message as that select's own error
  (`roleForm.failField`), once, never at the top of the dialog or as a
  toast. "See plans" (or the line above) sits under it, outside the label.
  Save then reads "No changes to save yet." until another role is picked.
- `features/events/locked-member.spec.ts`: the events list now also reads
  `/me`; the spec answers it and still checks nothing else is asked.

**Specs:**

- `features/events/events-list/events-list.usage.spec.ts` (new, 7): "2 of 3
  active events. Drafts aren't counted."; five events listed but "1 of 3"
  shown (from `/me`, not the list); "1 of 1 active event."; inside the
  Create group in the header; nothing while unlimited; nothing without
  `eventLimit`; `/me` read again after archiving.
- `team-page.seats.spec.ts`: the role change test now picks Tenant Admin in
  the select, and checks the message is the select's own error, appears
  once, is no toast, and the select is back on Event Admin. Payments off:
  the ask line. Another refusal, and a tenant admin with payments on: no ask
  line.
- `manage-event.publish-limit.spec.ts`: payments off and an event admin see
  the ask line; a tenant admin with payments on and another refusal don't.

**Revert and fail** (same script; every file restored and hash-checked):

| # | Mutation | Failed |
|---|---|---|
| E1 | event usage never shown | 5 of 7 |
| E2 | event usage shown while unlimited | 1 of 7 |
| E3 | event usage counts the list, not `/me` | 4 of 7 |
| E4 | the drafts note left out | 1 of 7 |
| E5 | the usage moved out of the Create group | 1 of 7 |
| E6 | `/me` not read again after archiving | 1 of 7 |
| A1 | no ask line for everyone else | 3 of 17 (seats and publish) |
| A2 | the ask line for tenant admins with payments on too | 2 of 17 |
| R1 | the role select left on the refused role | 1 of 13 |
| R2 | the role refusal at the top of the dialog, not beside the select | 1 of 13 |
| R3 | the role refusal as a toast | 1 of 13 |

**Layout:** the harness again (an events page with a published event and a
draft at "3 of 3"; a role change refused for seats; an event admin refused at
publish), deleted afterwards, `angular.json` restored. No sideways scroll at
360, 390 or 1280.
- **Events page:** at 1280 the usage (285px, one line) sits left of the
  button on the same row. At 360 and 390 it sits on its own line above the
  button, right-aligned.
- **Role change:** the message starts 7px under the role select, which shows
  Event Admin, with "See plans" under it, all inside the dialog.
- **Ask line:** one line, inside the publish dialog, at every width.
- **Past the right edge:** only Manage event's header badge on phones, as
  before (not this change).

**Checks:** `tsc` (app and specs) clean; `ng build` exit 0, no warnings;
full suite (18:10 SAST): **289 files, 3028 tests, 0 failures**.

**Noticed, for Levy:** "everyone else" was built as written, so a tenant
admin while payments are off also sees "Ask your account admin to upgrade."
There, the server's own message already says to contact
admin@e-velope.co.za, and a tenant admin may be the account admin. If that
case should see neither, it is one condition in `see-plans.ts`.

### Follow-up 3: a tenant admin with payments off sees neither line (11 Dec)

**Brief** (as given): one fix before commit: a tenant admin with payments
off sees neither "See plans" nor "Ask your account admin to upgrade."; the
server's message (with the contact email) is enough. Non-admins still see
the ask line. Update `see-plans.ts` and its spec (revert-and-fail), re-run the
full suite, record the decision, re-sync. Don't commit.

**Changes:**

- `shared/components/see-plans/see-plans.ts`: `isTenantAdmin`, and
  `canSeePlans` is `isTenantAdmin() && paymentsOn()`. The template is
  "See plans" when `canSeePlans()`, else the ask line only when
  `!isTenantAdmin()`, else nothing. The rule is written out in the header
  comment.
- `shared/components/see-plans/see-plans.spec.ts` (new, 7): tenant admin
  with payments on: "See plans", no ask line. Tenant admin with payments
  off: nothing rendered at all. Event admin and vendor admin, payments on
  and off: the ask line only. "See plans" opens
  `/subscription?feature=Team%20seats`.
- `team-page.seats.spec.ts`: a tenant admin with payments off sees the
  server's message and neither line (was: the ask line).
- `manage-event.publish-limit.spec.ts`: the same for a tenant admin with
  payments off; new, an event admin with payments off still gets the ask
  line.

**Revert and fail** (the same script, files restored and hash-checked):

| # | Mutation | Failed |
|---|---|---|
| K1 | the previous rule back (a tenant admin with payments off sees the ask line) | 3 of 25 |
| K2 | non-admins lose the ask line | 6 of 25 |
| K3 | a tenant admin with payments off sees "See plans" | 3 of 25 |

**Layout:** nothing new is drawn; this only removes a line in one case.
Follow-up 2's layout checks covered both the button and the ask line.

**Checks:** `tsc` (app and specs) clean; `ng build` exit 0, no warnings;
full suite (18:32 SAST): **290 files, 3036 tests, 0 failures**.
