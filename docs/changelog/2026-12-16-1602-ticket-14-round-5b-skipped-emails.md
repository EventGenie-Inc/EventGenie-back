# Ticket 14, Plans and subscriptions: Round 5b (skipped registration emails)

## Ticket and round

Ticket 14, Plans and subscriptions. Round 5b: registration emails skipped
for lack of credits. Round 5 saves a public registration that arrives
while the organisation is out of email credits and skips the email,
recording a `MessageCreditShortfall` row. This round lets the organiser see
those emails per event and send them once they have credits, and stops
counting the ones no longer owed.

## Branch

`feat/ticket-14-round-5b-skipped-emails`, from `dev` (6382f38, Round 5
merged, up to date with `origin/dev`). Not committed.

## Status

Done: built and tested. The new suite passes (12 tests), and every
revert-and-fail mutation is caught (17 of 17). The full suite is green apart
from the 2 known db-guard failures, and `db:check-drift` passes. Not
committed.

## Brief

As given (2026-12-16), in short.

The problem, from the Round 5 frontend audit: `GET /api/credits` returns
`registrationEmailsSkipped` as one organisation-wide count that never goes
down. Nothing can send those emails later, and the resend refuses public
events.

Build:

1. Mark each shortfall row as dealt with (additive: `resolvedAt`, and how:
   sent, or the guest no longer needs it because they were removed or
   declined).
2. `registrationEmailsSkipped` counts open rows only. Add
   `GET /api/events/:eventId/registration-emails/skipped`, listing that
   event's open rows with guest name and email.
3. Add `POST /api/events/:eventId/registration-emails/send-skipped`, for
   every open row or given guest ids. It uses email credits through the
   Round 5 credit service, all or nothing with `CREDITS_INSUFFICIENT` or
   `CREDITS_NOT_IN_PLAN` like a send, and resolves each row it sends. Add a
   matching quote that takes the same body and returns needed against
   available.
4. The same access as the event's guest management. Another organisation's
   event is a 404.

Tests by revert-and-fail, the full suite, and `npm run db:check-drift`.

## Decisions

1. **Resolution columns** on `MessageCreditShortfall`: `resolvedAt`,
   `resolution` (enum `SENT`, `GUEST_REMOVED`, `GUEST_DECLINED`) and
   `resolvedBy` (the organiser whose send it was; null when it resolved on
   its own). A row is resolved once (only open rows change) and never
   deleted. Open means `resolvedAt` is null.
2. **The count** (`registrationEmailsSkipped`) is open rows across every
   period. Round 5 counted only the current period, which hid emails still
   owed from earlier periods.
3. **One email per guest.** A guest who registered twice while out of
   credits has two rows but is owed one email. The list has one entry per
   guest (`skippedCount`, first and last skipped). A send uses one credit
   per guest and resolves all of that guest's open rows. The list's `open`
   field and the balance count rows.
4. **Removed or declined: a sweep, not hooks.** Before every count, list,
   quote and send, open rows whose guest no longer needs the email are
   resolved. The rules (`shortfallNoLongerNeeded`):
   - `GUEST_DECLINED`: the registration was declined, or the latest live
     invitation's RSVP is a no.
   - `GUEST_REMOVED`: the guest is archived, gone, on another event, or has
     no live invitation left.

   Whatever path removed the guest needs no code of its own. Running it twice
   is harmless.
5. **All or nothing, never twice.** In one transaction, under the
   organisation's credit lock, the send:
   - claims the rows (resolves them `SENT`, only while still open);
   - reserves one email credit per guest (`reserveLocked`, reason
     `REGISTRATION`, plan first, then bought).

   A batch that doesn't fit throws the Round 5 refusal, which undoes the
   claims, and nothing is sent. Two sends at once can't both claim a guest.
6. **Then each email goes**, in the request like every registration email.
   It is the same email the registrant would have had: `REGISTRATION` for a
   self-registered guest, `INVITE` for one the organiser added. It goes
   through the new `deliverRegistrationEmail`. A provider refusal (or a
   throw) gives the credit back and opens that guest's rows again, reported
   in `failed`. A sent email marks the invite delivered.
7. **Any registration email that goes resolves what was owed**, for example
   the guest registering again once credits are back (`resolvedBy` null).
8. **Left out, never charged:** a guest with no email address now
   (`NO_EMAIL`, still listed and still owed), and a requested guest id with
   nothing owed (`NOT_SKIPPED`, which says nothing about whose guest it is).
9. **Limits:** at most 500 guests per send (422
   `SKIPPED_EMAILS_TOO_MANY`; choose guests with `guestIds`). A cancelled
   event (409 `EVENT_CANCELLED`) or one that has taken place (409
   `EVENT_FINISHED`) can't be sent to; the list still works. An empty or
   malformed `guestIds` is a 422 `SKIPPED_EMAILS_INVALID`.
10. **Access** as guest management: `authenticate` and `requireEventAdmin`
    (super, tenant and event admins), with the event read through
    `eventService.getById`, so an event admin's assignments apply and another
    organisation's event is the usual 404. No `publicEvents` feature gate:
    guest management has none, and owed rows stay reachable if the feature
    is switched off.
11. **Known edge:** if the server stops between claiming the rows and
    sending, those rows read `SENT` without an email. The credit was used,
    so it matches the ledger.

## Changes

### Migration

`20261216160500_ticket_14_round_5b_skipped_emails`, additive only: enum
`MessageCreditShortfallResolution`, three nullable columns on
`MessageCreditShortfall` (`resolvedAt`, `resolution`, `resolvedBy`), and
indexes on (`tenantId`, `resolvedAt`) and (`eventId`, `resolvedAt`). No data
is written, so every existing row stays open.

### Backend

- New `src/modules/registration-email/`:
  - `registration-email.service.ts`: `listSkipped`, `quoteSkipped`,
    `sendSkipped`.
  - `registration-email.router.ts`, mounted at
    `/api/events/:eventId/registration-emails` in `app.ts`.
- `message-credit.repository.ts`: `countOpenShortfalls` (replaces
  `countShortfalls`), `findOpenShortfalls`, `findShortfallGuests`,
  `resolveShortfalls`, `reopenShortfalls`, `findUseGuests`.
- `message-credit.service.ts`: `shortfallNoLongerNeeded`, `sweepShortfalls`
  (run before the balance's count), `resolveSentForGuest`.
- `message-credit.types.ts` and `message-credit.router.ts`: comments for the
  new meaning of `registrationEmailsSkipped`.
- `invite-dispatch.service.ts`: `sendRegistrationEmail` now charges and calls
  the new `deliverRegistrationEmail` (send, refund on refusal, mark
  delivered, resolve what was owed). Registration, registering again and
  approval behave as before, apart from resolving owed rows.

### Unchanged

How a registration out of credits is handled (Round 5), every other
send path, and the invitation resend (still refused for public events).

## Tests

New: `tests/plans/ticket-14-skipped-emails.test.ts` (12):

- the migration is additive;
- **open versus resolved:** the count is open rows only, including an
  earlier period's; a send resolves the guest's rows (`SENT`, with who) and
  the count drops; the guest registering again with credits resolves theirs
  (by nobody);
- **the list:** one entry per guest with name, email, `skippedCount`, first
  and last; only this event's (another event's are its own);
- **sending:** the quote; one credit and one email per guest (their own
  link); rows resolved; invites delivered; nothing left; a second send
  sends nothing;
- **doesn't fit:** with 0, `CREDITS_NOT_IN_PLAN`; 3 owed with 2 credits,
  `CREDITS_INSUFFICIENT` with the shortages, matching the quote; no email,
  no credit, rows still open; then 2 chosen guests go;
- **provider refusal:** the credit back, the guest still owed, the others
  sent;
- **two sends at once:** each email once, each credit once;
- **no email now / nothing owed:** `NO_EMAIL` and `NOT_SKIPPED`, nothing
  charged;
- **removed or declined:**
  - a guest deleted through the API (`GUEST_REMOVED`) and an RSVP no
    (`GUEST_DECLINED`) drop off the count and the list, and are never sent
    or charged;
  - the rule tested case by case;
  - a declined registration resolves as `GUEST_DECLINED`;
- **access:** an event admin and a super admin read it; a vendor gets 403
  and no token 401; another organisation's admin gets 404 on the list, the
  send and the quote; a bad body is 422; a cancelled event is 409 with
  nothing charged.

Updated: `ticket-14-credits.test.ts`. Its scan of which files use the
credit service now includes `registration-email.service.ts`.

### Revert and fail

Each mutation was applied alone, the new suite run, and the file restored
(hash checked):

| # | Mutation | Failed |
|---|---|---|
| 0 | the count includes resolved rows | 3 |
| 1 | the count only this period (Round 5's) | 1 |
| 2 | no sweep before the count | 1 |
| 3 | no sweep before list and send | 1 |
| 4 | archived guests not detected | 1 |
| 5 | an RSVP no not detected | 1 |
| 6 | a declined registration counted as removed | 1 |
| 7 | the send charges no credit | 5 |
| 8 | rows not claimed in the transaction | 1 |
| 9 | a refused email's rows not reopened | 1 |
| 10 | a sent registration email resolves nothing | 1 |
| 11 | the list not limited to the event | 8 |
| 12 | `resolvedBy` not recorded | 1 |
| 13 | guests with no email charged | 1 |
| 14 | a cancelled event allowed | 1 |
| 15 | no role check | 1 |
| 16 | the list not scoped to the caller | 1 |

Mutation 4 first survived: deleting a guest through the API also archives
their invite, which the sweep already catches. The rule's case-by-case test
was added for it, and it is now caught.

Related suites (plans, invite, public-events, email-send, custom-tiers,
guest): 45 files, 479 tests, all passed.

### Drift

`npm run db:check-drift`: no drift (the committed migrations build
`schema.prisma` exactly).

### Full suite

Run on mains power with the PC and screen kept awake (no sleep events, no
leftover vitest): 209 files, 2,139 tests: 2,127 passed, 10 skipped, 2 failed,
the 2 known db-guard failures (`tests/auth/db-guard.test.ts`) and nothing
else.

## Open items / next

Frontend:

- **The count:** `GET /api/credits` `registrationEmailsSkipped` now counts
  open rows only and goes down. Point it at the event's list.
- **The list:** `GET /api/events/:eventId/registration-emails/skipped` returns
  `{ eventId, open, guests: [{ guestId, firstName, surname, email,
  skippedCount, firstSkippedAt, lastSkippedAt }] }`. `email` may be null
  (can't be sent).
- **The quote:** `POST .../registration-emails/send-skipped/quote` takes
  `{ guestIds? }` and returns `{ eventId, guests, email: { needed, available,
  unlimited, missing, source }, fits, refusal, notSendable }`. Show it
  before sending.
- **The send:** `POST .../registration-emails/send-skipped` takes
  `{ guestIds? }` (left out: every owed email) and returns `{ eventId, sent,
  failed: guestId[], notSendable: [{ guestId, reason: 'NO_EMAIL' |
  'NOT_SKIPPED' }] }`.
- **Refusals:**
  - 403 `CREDITS_INSUFFICIENT` or `CREDITS_NOT_IN_PLAN`, with
    `details.shortages`, as for a send;
  - 409 `EVENT_CANCELLED` or `EVENT_FINISHED`;
  - 422 `SKIPPED_EMAILS_INVALID` or `SKIPPED_EMAILS_TOO_MANY` (over 500).
- **Who can use it:** the same roles as guest management. Vendors get 403.
- **`failed` guests** are still owed: offer a retry.
