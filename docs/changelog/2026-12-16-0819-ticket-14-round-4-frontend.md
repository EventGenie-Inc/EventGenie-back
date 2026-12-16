# Ticket 14, Plans and subscriptions: Round 4 (frontend)

## Ticket and round

Ticket 14, Plans and subscriptions. Round 4 frontend: seat lockout,
reinstating and creator protection. The frontend half of
`2026-12-15-1947-ticket-14-round-4.md` (backend
`feat/ticket-14-round-4-lockout`, merged into backend dev at 57a3426), its
"Open items / next > Frontend" and the 16 Dec `isCreator` addition.

## Branch

`feat/ticket-14-round-4-lockout-frontend` (evelope-front), from `origin/dev`
at 13db375 (up to date), worked in the worktree `eventgenie-front/tmp/r4`.
Nothing committed.

## Status

Done, not committed. Built and tested: 46 new tests, 38 revert-and-fail mutations all caught (one after a test was added), build and spec typecheck clean, the browser check at 360px, 390px and 1280px done. Full suite on mains power: 3,202 passed, 0 failed (309 files). Nothing committed.

## Brief

As given (2026-12-16). Work only in `evelope-front`, apart from the backend
docs sync at the end. Read the backend Round 4 changelog first; audit the
sign-in flow, the HTTP error handling, Team ▸ Users and the super admin's
tier and custom-tier editors; stop and report if anything doesn't fit.

1. **A locked member, sign-in and open sessions.** 403 `SEAT_LOCKED` can
   come from request-otp, verify-otp, exchange-session, refresh-session and
   any authenticated request, `GET /api/tenants/me` included. Handled in one
   place (the error interceptor or the auth service), not per page. The
   sign-in screen shows the server's message exactly as sent; an open
   session is signed out to the sign-in screen with that message. No retry
   loop; not the suspended wording.
2. **Team ▸ Users.** Rows with `locked: true` show a "Paused" badge and a
   Reinstate button for tenant admins. Reinstate calls
   `POST /api/users/:id/reinstate` and replaces the row with the response.
   403 `SEAT_LIMIT_REACHED` shows the shared seat wording with "See plans";
   409 `MEMBER_NOT_LOCKED` refreshes the list with a short note that someone
   else already reinstated them. Near the seat usage line: "Paused members
   don't use a seat." Rows with `isCreator: true` never show Suspend, Delete
   or Change role; a 403 `CREATOR_PROTECTED` shows the server's message.
3. **Super admin, lowering a seat limit.** Before saving a standard tier
   (`PUT /api/subscription-tiers/:tier`) or a custom tier
   (`PUT /api/admin/custom-tiers/:id`) with a lower `maxSeats`, call its
   `seat-drop-preview?maxSeats=N`. If `organisationsOverLimit` is above 0,
   confirm first: "N organisation(s) on this plan have more team members
   than N seats. Saving will pause everyone in those teams except each
   account's creator, and cancel their pending invitations." Cancel keeps
   the form as it is. Raising the limit, no change, or empty (unlimited)
   needs no preview.
4. **Audit log.** `TEAM_LOCKED_SEAT_DROP` labelled "Team paused: seat limit
   lowered"; where `TENANT_REACTIVATED` details are shown, list
   `usersLeftSuspended`.

Rules: existing components and shared wording; 44px tap targets and visible
focus; 360px, 390px and 1280px with no sideways scrolling. Tests:
revert-and-fail for each item, the full suite with 0 failures on mains power
with the PC and screen awake, the build and the spec typecheck clean. Backend
sync: `docs/ticket-14-round-4-frontend` from an up-to-date backend dev in a
worktree under `EventGenie-back/.claude/worktrees/`, this changelog and its
STEERING index line, checked with cmp and SHA-256. Don't commit.

## Audit summary

Read on `origin/dev` at 13db375. Nothing stops the round.

**Sign-in and HTTP errors.** `authInterceptor`
(`core/auth/auth.interceptor.ts`) sees every API request except those marked
`SKIP_AUTH_HEADERS` (exchange-session, forgot-password, logout, the team
invitation calls). Request-otp and verify-otp go through it (they set their
own Authorization header, which the interceptor re-sets to the same token).
Before this round it ended a session only on a 401, the Terms 403, or a 403
from refresh-session itself (`accountRefusedLogout`: device forgotten,
Firebase signed out, the login screen with the backend's message, falling back
to "Account is inactive or has been archived"). Any other 403 (an ordinary
authenticated request, `/api/tenants/me` included) went back to the page
untouched: a locked member's open session would have stayed signed in, each
page showing its own error. exchange-session's 403 already went to
`account-unavailable` (device forgotten, Firebase signed out, the backend's
message on the login screen, at bootstrap, after the password step and when
resuming), so that path needed nothing. The login and code screens already
show a failed request's message with `backendErrorMessage`. The error
reporting interceptor sends only 5xx and network failures to Sentry, and the
network retry interceptor retries only status 0, so a 403 is never retried.

**Team ▸ Users** (`features/team/team-page`). Actions per row: Reactivate for
a suspended member; otherwise Change role, Events (event admins) and Suspend.
There is **no Delete** on the page (and `UsersService` has no delete call
that a tenant admin reaches), so "never show Delete" holds already. Seat
refusals use `vendorAdminRefusal` (`features/team/vendor-admin-refusals.ts`)
and `SeePlans`; `refusedForPlan` puts the server's message at the top of the
dialog with "See plans". Other 403s on a role change go beside the role
select and on Suspend into the dialog, as the server words them, so a
`CREATOR_PROTECTED` message was already shown. The shared `MemberList`
(`shared/components/member-list`) had one status badge (Suspended or
Active). The only other suspend/role UI is the super admin's tenant detail,
which the backend exempts.

**Tier editors.** The standard tiers page saved limits straight away (no
dialog); the custom tier form is itself a `ConfirmModal`, and the shared
modal shell stacks (only the top one answers Escape), so a confirm over it
works. Neither called anything before saving. `ALLOWANCE_HINT` beside both
editors' seat field still says these allowances are "not applied to
organisations yet", which is no longer true of seats (see Open items).

**Audit log.** `AUDIT_ACTION_LABEL` (`core/models/custom-tier.model.ts`)
labels actions; `auditDetailLines` shows details as "key: value" lines, so
`usersLeftSuspended` would have read as a JSON array of ids. The backend
records ids only (no names).

**STEERING.md.** The frontend's copy (dev 13db375) lacks the backend's two
Round 4 lines (its changelog index line and the seat-drop project rule). The
backend is the source of truth for STEERING.md, so this round's copy is
backend dev's file plus this round's index line, the same in both repos.

## Decisions

From the brief (Levy, 16 Dec), and these choices made in the round:

- **One place for `SEAT_LOCKED`: the auth interceptor**, ahead of every
  other branch (so refresh-session's 403 gets the paused answer, not the
  inactive-account one). `seatLockedSignOut` ends things the way a refused
  account does (`endSessionForRefusedAccount`: session, Firebase sign-in and
  the device token; the backend has already revoked the device), goes to `/`
  when there was an open session, and shows the login screen with the
  server's message (`AuthModalService.showRefusal`). exchange-session skips
  the interceptor by design; its existing account-unavailable path already
  carries the server's message, so it is left as it is and tested.
- **The message is the server's**, word for word. Only when a refusal comes
  with no message does the frontend use `SEAT_LOCKED_MESSAGE`, the backend's
  own words copied; never the suspended or inactive wording.
- **While signing in:** a request-otp refusal leaves the login screen where
  it is, showing the message (its own catch already does); a verify-otp
  refusal moves the code step back to the login screen, which opens with the
  message. The half-finished sign-in ends (Firebase signed out, pending
  email cleared), so a reload doesn't land back on the code step.
- **No retry:** the refused request is handed back to its caller as it is.
  Several requests refused together end in one sign-out (the second finds no
  session and the login screen already open).
- **Paused rows:** "Paused" (the neutral badge) beside "Suspended" when both
  apply, "Active" only when neither. A paused member's only action is
  Reinstate; one also suspended gets Reinstate and Reactivate (reinstating
  leaves them suspended, as the backend does). Their other actions come back
  once reinstated. Reinstate asks first, like Reactivate ("They take one of
  your plan's seats again and can sign in, with a new sign-in code on each
  device." Their trusted devices were revoked by the lock).
- **The reinstated note** ("Someone else already reinstated {name}.") sits
  above the Members list in a `role="status"` region that takes no room while
  empty; it clears on the next row action.
- **The creator's row** has no Change role and no Suspend; an event admin
  who is the creator keeps Events (assignments aren't protected). On a 403
  `CREATOR_PROTECTED` (the creator as the backend counts them moved to that
  row) the server's message shows where that refusal already showed, and the
  list is read again so the row's actions follow `isCreator`.
- **"Lower"** means a number below the saved one, or any number where the
  saved limit was empty (unlimited to N lowers it). Raising, no change and
  emptying it ask nothing. A new custom tier asks nothing (nobody is on it).
- **The warning's words:** the brief's sentence, with the counts written out
  properly ("1 organisation on this plan has …", "3 organisations … have",
  "1 seat", "2 seats") instead of "(s)"; the second sentence word for word.
  Title "Lower this plan's seat limit?" (standard tier) or "Lower the seat
  limit on {name}?" (custom tier), buttons "Save anyway" and "Cancel".
- **The preview failing** saves nothing: the standard tier says so in a toast
  (the page's existing error place), the custom tier in the form's error
  line, with the server's message when there is one.
- **Audit log:** `TENANT_REACTIVATED` reads "Reactivated (n): ids" and "Left
  suspended, no free seat (n): ids" (or "none"); an entry from before the
  round (no `usersLeftSuspended`) is shown the general way.
  `TEAM_LOCKED_SEAT_DROP`'s details keep the general "key: value" lines.

## Changes

All under `eventgenie-front/src/app/`.

**1. Sign-in and open sessions**

- `core/auth/models/auth-api.types.ts`: `SEAT_LOCKED` in `ApiErrorCode`;
  `SEAT_LOCKED` and `SEAT_LOCKED_MESSAGE` (the backend's words, used only
  when a refusal has no message).
- `core/auth/auth.interceptor.ts`: a 403 `SEAT_LOCKED` branch first in the
  error handler, before the refresh-session branch; `seatLockedSignOut()`
  (exported): the server's message (else `SEAT_LOCKED_MESSAGE`),
  `endSessionForRefusedAccount()`, `/` when a session was open, and
  `AuthModalService.showRefusal()`. The refused request is handed back, not
  retried.
- `core/auth/auth-modal.service.ts`: `showRefusal(text)`: the login screen
  with the message as an error notice, from any screen the code step
  included; nothing changes when the login screen is already showing (its
  own failed request shows the message there).

**2. Team ▸ Users**

- `core/models/user.model.ts`: `TeamMember` gains `locked`, `lockedAt`,
  `lockedReason` and `isCreator` (optional, for an older server);
  `MEMBER_NOT_LOCKED`, `CREATOR_PROTECTED`.
- `features/admin/services/users.service.ts`: `reinstateUser(id)`
  (`POST /api/users/:id/reinstate`, the member's team row back).
- `shared/components/member-list/member-list.ts`: `MemberRow.paused`; the
  Status cell shows Suspended and/or Paused (neutral badge) in a wrapping
  row with a gap, Active only when neither; a paused row is dimmed like a
  suspended one.
- `features/team/team-page/team-page.ts`: rows map `paused`; actions: a
  paused member gets Reinstate (and Reactivate when also suspended); the
  creator gets no Change role and no Suspend; `reinstate()` replaces the row
  with the response, reads the seat count again, sends a seat refusal
  through `refusedForPlan` (message and "See plans"), and on 409
  `MEMBER_NOT_LOCKED` closes the dialog, sets the note and reads the list
  and seat count again; a 403 `CREATOR_PROTECTED` on Suspend or a role change
  reads the list again (the message shows where it already did);
  `PAUSED_SEAT_NOTE`, `alreadyReinstatedNote()`, `membersNote`.
- `features/team/team-page/team-page.html`: "Paused members don't use a
  seat." at the end of the seat line; the note's `role="status"` paragraph
  above the Members list; the Reinstate dialog (`ConfirmModal`, with
  `SeePlans` under a seat refusal).
- `features/team/team-page/team-page.css`: `.eg-team__note` (no room while
  empty).

**3. Super admin tier editors**

- `core/models/subscription-tier.model.ts`: `SeatDropPreview`,
  `seatLimitLowered(before, after)`, `seatDropWarning(organisations, seats)`,
  `SEAT_DROP_PREVIEW_FAILED`.
- `features/admin/services/subscription-tiers.service.ts` and
  `custom-tiers.service.ts`: `seatDropPreview(…, maxSeats)`.
- `features/admin/subscription-tiers/subscription-tiers.ts` and `.html`:
  `saveEdit()` asks the preview when the seat limit is lowered, saves
  straight away when nobody is over, otherwise opens the confirm
  (`seatDrop`); `confirmSeatDrop()`, `cancelSeatDrop()`; the PUT moved into
  `putLimits()`; the confirm modal added (`ConfirmModal` imported).
- `features/admin/custom-tiers/custom-tiers.ts` and `.html`: the same in
  `save()` for an edit (`send()` holds the create or update request); the
  confirm stacks over the form; a failed preview goes in the form's error
  line.

**4. Audit log**

- `core/models/custom-tier.model.ts`: `TEAM_LOCKED_SEAT_DROP: 'Team paused:
  seat limit lowered'`; `reactivationLines()` and its use in
  `auditDetailLines()` for `TENANT_REACTIVATED`.

**Docs:** this changelog; `STEERING.md` is backend dev's copy (with its two
Round 4 lines the frontend lacked) plus this round's index line.

## Tests

New specs (46 tests):

- `core/auth/auth.seat-locked.spec.ts` (11): an open session's ordinary
  request and `GET /api/tenants/me` refused: session, device token and
  Firebase sign-in ended, `/`, the login screen with the server's message,
  no "session expired" toast, nothing retried, the caller gets the 403;
  refresh-session the same, with the server's message and, without one, the
  paused words (never the inactive-account fallback); several refusals at
  once: one navigation; no message: `SEAT_LOCKED_MESSAGE`; another 403 (a
  plan limit) ends nothing; request-otp: rejected with the server's message
  exactly, the half-finished sign-in ended, the login screen kept, nothing
  retried; verify-otp: back to the login screen with the message;
  exchange-session: account-unavailable with the server's message, device
  forgotten, the login screen showing it; the login screen component shows
  the server's message in its error box.
- `features/team/team-page/team-page.lockout.spec.ts` (10): Paused and only
  Reinstate (with its accessible name); paused and suspended: both badges,
  Reinstate and Reactivate; the seat note; reinstating replaces the row in
  place (no re-read), reads the seat count, the toast; 403
  `SEAT_LIMIT_REACHED`: the message as sent, "See plans" (to Subscription),
  still paused; 409 `MEMBER_NOT_LOCKED`: the list read again and the note in
  a status region; another failure: its message, no "See plans"; the
  creator's row: no Change role or Suspend (an event admin creator keeps
  Events); 403 `CREATOR_PROTECTED` on Suspend and on a role change: the
  server's message, and the list read again.
- `features/admin/subscription-tiers/subscription-tiers.seat-drop.spec.ts`
  (11): a lower limit with organisations over: the preview (`maxSeats`
  param) and the confirm in the agreed words, nothing saved; Save anyway:
  the PUT with the lower limit, the form closed; Cancel: nothing saved, the
  form open with what was typed, not submitting; 0 over: saved without
  asking; unlimited to a number: previewed; raising, no change and empty: no
  preview; the preview failing: nothing saved, the message shown;
  `seatLimitLowered` and `seatDropWarning` (singular and plural).
- `features/admin/custom-tiers/custom-tiers.seat-drop.spec.ts` (10): the
  same for a custom tier (the confirm over the form, both closing on
  save), plus a new tier asks nothing.
- `features/admin/audit-log/audit-log-list.round-4.spec.ts` (4): the
  `TEAM_LOCKED_SEAT_DROP` label in the list; `TENANT_REACTIVATED` shows
  "Reactivated (n)" and "Left suspended, no free seat (n)" with the ids, or
  "none"; an entry from before the round is shown the general way.

Changed: `subscription-tiers.ticket-14.spec.ts`, "the SPARK row is
editable": it sets Seats from unlimited to 5, which is now a lowering, so it
answers the preview (0 over) before the PUT it was already checking.

Related suites (auth, team, both tier editors, audit log, member list,
vendors): 32 files, 415 passed, 0 failed (before the 11th seat-locked test
was added). Spec typecheck (`tsc -p tsconfig.spec.json`) and app typecheck
clean; `ng build` clean (exit 0, no warnings or errors).

### Revert and fail

Each item broken on purpose by a script (`mutate.js`, session scratchpad):
one exact replacement, the named spec run, the file written back and its
SHA-256 checked. 38 mutations; none stopped compilation; every file
restored. The first pass left one uncaught, A8 (the `SEAT_LOCKED` check
moved behind the refresh-session branch): the old branch also shows the
server's message, so only a refusal without one tells them apart. A test was
added for that, and A8 (with A1 and A7) rerun: all caught.

| # | Mutation | Failed |
|---|---|---|
| A1 | interceptor ignores `SEAT_LOCKED` | 6 (7 on rerun) |
| A2 | our words instead of the server's | 5 |
| A3 | session and Firebase sign-in not ended | 6 |
| A4 | open session not sent to `/` | 4 |
| A5 | the refused request retried | 8 |
| A6 | code step not moved to the login screen | 1 |
| A7 | fallback is the inactive-account wording | 1 (2 on rerun) |
| A8 | `SEAT_LOCKED` checked after the refresh-session branch | 0, then 1 (test added) |
| T1 | `locked` not shown as Paused | 3 |
| T2 | no Reinstate on locked rows | 6 |
| T3 | Paused badge not rendered | 3 |
| T4 | reinstate calls the wrong endpoint | 4 |
| T5 | row not replaced with the response | 1 |
| T6 | seat refusal without "See plans" | 1 |
| T7 | `MEMBER_NOT_LOCKED` not handled | 1 |
| T8 | no note after `MEMBER_NOT_LOCKED` | 1 |
| T9 | no paused seat note | 1 |
| T10 | the creator offered Change role | 2 |
| T11 | the creator offered Suspend | 2 |
| T12 | `CREATOR_PROTECTED` on Suspend: no fresh list | 1 |
| T13 | `CREATOR_PROTECTED` on a role change: no fresh list | 1 |
| T14 | `CREATOR_PROTECTED` message not shown on Suspend | 1 |
| S1 | standard tier: no preview | 6 |
| S2 | standard tier: saved without confirming | 3 |
| S3 | standard tier: Cancel closes the form | 1 |
| S4 | standard tier: a failed preview saves anyway | 1 |
| S5 | the warning's words changed | 3 |
| S6 | no change counted as lowering | 3 |
| S7 | unlimited to a number not counted | 3 |
| S8 | empty (unlimited) previewed | 3 |
| C1 | custom tier: no preview | 6 |
| C2 | custom tier: saved without confirming | 3 |
| C3 | custom tier: Cancel closes the form | 1 |
| C4 | custom tier: a failed preview saves anyway | 1 |
| C5 | custom tier: the preview asks a different limit | 6 |
| L1 | `TEAM_LOCKED_SEAT_DROP` unlabelled | 1 |
| L2 | `TENANT_REACTIVATED` shown the general way | 2 |
| L3 | `usersLeftSuspended` not listed | 2 |

Not mutated: "a new custom tier asks nothing" is guarded twice (`!editing`
and `!original`, both null on a create) and removing either alone doesn't
compile or changes nothing; the test stands as a guard.

### Browser check

A temporary harness (real `TenantShell` and pages, mocked responses) in a
scratch worktree, headless Chrome over CDP at 360px, 390px and 1280px:
Team ▸ Users (creator, paused, paused and suspended rows), the Reinstate
dialog refused at the limit, the standard tier and custom tier confirms
(the custom one over its form), the audit log with both actions' details,
and the login screen opened with the paused message. No sideways scrolling
on any page at any width; no console errors. Found and fixed: Suspended and
Paused badges ran together (Angular drops the whitespace between them), now
in a wrapping row with a 6px gap. Every new control is 44px or more (the
member list's actions and the shared dialog buttons); the controls flagged
under 44px at 360px are existing ones (the tier editors' toggles, the
skip link, the password eye, "Forgot password?"). Focus: the shared
`.eg-page :focus-visible` ring covers every new control. The harness and
worktree were removed afterwards.

### Full suite

At 08:57 and 09:04 SAST the PC was on battery (`PowerLineStatus=Offline`,
52% then 51%), so the run waited until Levy plugged it in.

`ng test --watch=false`, 16 Dec, 09:06:54 to 09:08:35 SAST (101 s), on
mains power (`PowerLineStatus=Online` at the start and the end) with the PC
and screen kept awake (`SetThreadExecutionState`, continuous, system and
display required, for the whole run): **309 files passed, 3,202 tests
passed, 0 failed.** No sleep or power events (System log 42, 506, 507,
Kernel-Power and Power-Troubleshooter) during the run; no vitest left
running afterwards.

## Open items / next

- **`ALLOWANCE_HINT`** ("These are saved now and not applied to
  organisations yet.") sits beside the Seats field in both tier editors,
  though seats have been enforced since Round 3 and lowering them now pauses
  teams. Not changed here (the other three allowances still aren't applied);
  Levy to decide the wording.
- The audit log names members by id only (the backend records ids); names
  would need the backend to record or resolve them.
- From the backend's list, not done there either: an email to the creator
  on a drop, and naming the affected organisations in the preview.
