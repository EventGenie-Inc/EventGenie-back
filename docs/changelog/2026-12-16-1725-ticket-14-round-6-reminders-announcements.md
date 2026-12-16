# Ticket 14, Plans and subscriptions: Round 6 (reminder rounds and announcements)

## Ticket and round

Ticket 14, Plans and subscriptions. Round 6: Part C, reminder rounds and
announcements per billing period. Reminder rounds and announcements sent by
email are included up to the plan's numbers per billing period, refill on
the billing date with no carry-over, and use the Round 5 credit service and
ledger. Copies sent by SMS use SMS credits instead.

## Branch

`feat/ticket-14-round-6-reminders-announcements`, from `dev` (fb0e319,
Rounds 5 and 5b and the Round 5 frontend changelog merged, up to date with
`origin/dev`). Not committed.

## Status

Done, not committed. Full suite: 2 failed (the 2 known db-guard
environment failures), 2,160 passed, 10 skipped; 26 of 26 mutations
caught; no schema drift.

## Brief

As given (2026-12-16), in short.

The rule (tickets doc, ticket 14 Part C):

- Reminder rounds and announcements sent by email are included up to the
  plan's numbers per billing period (`reminderRoundsPerPeriod`,
  `announcementsPerPeriod`). They refill on the billing date with no
  carry-over.
- One reminder round is one sending of reminders for one event, however
  many guests it reaches. One announcement is one announcement sent to an
  event's guests.
- Copies sent by SMS use SMS credits, one per guest per SMS part, through
  the Round 5 credit service, and don't use a round or an announcement.
- Empty is unlimited; 0 is none (refused with the upgrade message,
  `CREDITS_NOT_IN_PLAN`). With none left: `CREDITS_INSUFFICIENT` ("buy more
  credits").
- Bought rounds and announcements come in Round 7: the ledger uses them
  after the plan's, like bought SMS.
- Plan numbers are set by Levy in the super admin, not code (Spark none /
  5, Celebrate 1 / 5, Elevate 2 / 5, rounds / announcements).

Audit first (every send path and its channels; how scheduled reminders fire;
in-app or push announcements), then: the credit service and ledger extended
with `REMINDER_ROUND` and `ANNOUNCEMENT`; every path reserving in the send's
transaction, mixed sends all or nothing; refunds on complete failure and for
rejected texts; `GET /api/credits` and two quotes; no plan setting changed.
Tests by revert-and-fail, the full suite, and `npm run db:check-drift`.

## Audit summary

### 1. Paths that send a reminder or an announcement

| Path | Code | Channels | How it went before |
|---|---|---|---|
| Manual reminder (`POST .../invites/remind`, everyone or `guestIds`) | `invite-dispatch.service.ts` `remindBulk` | email and SMS | queued (`enqueue`, kind `REMINDER`); texts on the monthly SMS quota |
| Scheduled reminder (presets 1 day, 1 week, 1 month, or a custom time) | `reminder-schedule.worker.ts` | email only (an SMS-only guest is left out) | `enqueueLocked` in the worker's transaction under the event email lock |
| Announcement (`POST .../announcements`) | `announcement.service.ts` `send` | email only | claimed under the Event row lock (5 per event in 24 hours), sent in the request (`sendGuestMessages`) |
| Cancellation email | `announcement.service.ts` `cancelEvent` | email only | sent in the request |

The presets only choose the time: every scheduled reminder fires through the
one worker.

### 2. How scheduled reminders fire

The worker polls every 30 seconds, claims due schedules (a lease, at most 5
attempts), checks the event, picks the guests and, in one transaction under
the event's email lock, claims their cooldowns, queues the send and marks
the schedule SENT. Over the daily email limit it already skipped the
schedule with the refusal's words, telling nobody.

### 3. In-app or push announcements

None exist (`DeviceToken` is the sign-in device token, not push; guests
never see announcements in the app). Announcements have no SMS copies
either, so the SMS part of the rule applies to manual reminders only.

## Decisions

### Confirmed by Levy (16 Dec)

- **Ledger: no column type change; migrations stay additive.** A nullable
  `MessageCreditUse.creditType` (new enum `MessageCreditType`: `EMAIL`,
  `SMS`, `REMINDER_ROUND`, `ANNOUNCEMENT`), filled from `channel` for
  existing rows in the migration; the code reads and writes `creditType`.
  `channel` stays the delivery channel (a round is `channel` EMAIL,
  `creditType` REMINDER_ROUND). `emailSendId` and `announcementId` as
  proposed.
- **A round is used only when at least one reminder email is queued.** A
  reminder to one guest is a whole round; a reminder of texts only uses SMS
  credits and no round; a press or schedule that queues nothing uses
  nothing. Reminder and announcement emails use no email credits.
- **"Fails completely":** the round comes back when none of the send's
  emails went (every one FAILED, other than an unconfirmed text, or
  SKIPPED), checked as the send's last email ends; texts are refunded one
  by one as in Round 5. A mixed send whose emails all failed but whose
  texts went gets its round back. An announcement comes back when every
  email fails, or when the send throws.
- **The cancellation email** is not an announcement and is never refused.
- **Event Pass events** use the organisation's rounds and announcements for
  their emails; their texts stay on the event's own bundle (the Round 5
  rule).
- **Reminder texts move to SMS credits**, and the monthly-quota path is
  removed from `assertSmsSendable` (the Event Pass bundle path stays).
- **Scheduling with 0 rounds in the plan** (and none bought) is refused at
  once with `CREDITS_NOT_IN_PLAN`. With rounds merely used up, scheduling is
  allowed and checked when it fires.
- **A scheduled reminder with no round left** is skipped (nothing queued,
  no cooldown), recorded on the schedule, and the organiser who scheduled it
  is emailed (else the event's creator): an account email, no credits.
- **Quotes:** `action: 'REMIND'` on `POST .../invites/credit-quote`, and a
  new `POST .../announcements/credit-quote` taking the preview's body.
  Shortages and the balance gain the two types. Round and announcement
  refusals never say "send to fewer guests".
- **Unchanged:** the 5-a-day announcement limit and the daily email limit,
  checked before credits; plan settings (the seed leaves both empty, which
  is unlimited).

### Built this way

1. **One ledger, four types.** `MessageCreditUse.creditType` says which
   allowance a row counts against. Sums filter on it; a row without one
   (written by Round 5 code during a deploy, before the new code starts)
   counts by its channel. A reminder round row: `channel` EMAIL,
   `creditType` REMINDER_ROUND, reason `REMINDER`, `emailSendId` the
   reminder's send, no guest or invite. An announcement row: `creditType`
   ANNOUNCEMENT, reason `ANNOUNCEMENT`, `announcementId`. A reminder text:
   `creditType` SMS, reason `REMINDER`, with its guest, invite and queued
   message. Refunds copy the type and links.
2. **The same reservation.** `reserveLocked` counts per type (plan first,
   then bought; bought rounds and announcements are 0 until Round 7) under
   the organisation's advisory lock, in the send's transaction:
   - reminders: `enqueueLocked` with `credits: { reason: 'REMINDER' }`
     charges one round when any email is queued plus one SMS credit per
     text not drawn from a pass bundle, all in one call, so a shortage of
     either refuses both;
   - announcements: in the claim's transaction under the Event row lock,
     after the daily limit, writing the `Announcement` row and its use
     together.
3. **The plan is read before the lock.** The organisation and its plan are
   read before any lock is taken (`prepareCredits`) and passed in; only the
   usage is counted under the lock. Read inside, they went through the
   shared client: with every pooled connection a transaction queued on the
   same Event row lock, the holder could never get one and all of them hit
   the 15-second transaction timeout. Seven concurrent announcements on one
   event did exactly that (`announcement-send.test.ts`'s race test). The
   Round 5 invitation queue had the same pattern and now prepares too.
4. **Refunds.** The worker, ending a reminder's email FAILED or SKIPPED,
   calls `refundRoundIfNoEmailWent`: it takes the send's row lock (so these
   checks run one after another, the last seeing every other outcome
   committed) and gives the round back when no email is waiting, going or
   sent. `refundOfId` is unique, so a round is given back once. Texts keep
   the Round 5 rule (rejected back, unconfirmed not). An announcement whose
   outcomes are all failures, or whose send throws, is given back after the
   send.
5. **Scheduled skip.** A credit refusal in the worker rolls back like the
   daily limit and marks the schedule SKIPPED as `NO_REMINDER_ROUNDS` or
   `REMINDER_ROUNDS_NOT_IN_PLAN`, recording the refusal's own words (they
   follow the plan, payments and custom-tier wording). After that commits,
   `buildReminderRoundSkipEmail` goes through `sendEmail` to the scheduler,
   or the event's creator when the scheduler is inactive or locked out. A
   failure is logged, never retried; the skip stands.
6. **Refusal wording.** The same two codes with `details.shortages`; each
   shortage now has `type` (`EMAIL`, `SMS`, `REMINDER_ROUND`,
   `ANNOUNCEMENT`) and keeps `channel` with the same value for Round 5
   clients. A round or announcement shortage ends "Buy more credits, or wait
   for your plan's to refill." instead of "or send to fewer guests".
7. **On release** nothing changes: `reminderRoundsPerPeriod` and
   `announcementsPerPeriod` stay as set (empty, unlimited, unless Levy has
   set them); usage is recorded from the first send.

## Changes

### Migration

`20261216172500_ticket_14_round_6_reminders_announcements`, additive: enum
`MessageCreditType`; nullable `creditType`, `emailSendId`,
`announcementId` on `MessageCreditUse`; indexes on (`tenantId`,
`creditType`, `pool`, `periodStart`), `emailSendId` and `announcementId`;
one `UPDATE` filling `creditType` from `channel` for existing rows. No
column changes type, nothing is dropped.

### Backend

- `message-credit.types.ts`: `CreditType`, `CREDIT_TYPES`, reasons
  `REMINDER` and `ANNOUNCEMENT`, `type` on `CreditShortage`,
  `reminderRounds` and `announcements` on `CreditBalance`, `reminderRound`
  on `CreditQuote`, `REMIND`, `AnnouncementCreditQuote`.
- `message-credit.repository.ts`: sums per type (with the Round 5 row
  fallback), `creditType` and the links written and copied by refunds,
  `findRefundableRound`, `findRefundableForAnnouncement`, `lockEmailSend`,
  `countSendEmails`.
- `message-credit.service.ts`: allowances per type (`planAllowance`),
  balances and shortages for four types, `CreditCharge.type`,
  `prepareCredits` (`prepared` on `ReserveInput`), `refundRoundIfNoEmailWent`,
  `refundAnnouncement`, the refusal wording; `check` takes needs per type.
- `email-send.service.ts`: `credits.reason` `REMINDER` (one round plus SMS
  credits), `credits.prepared`, read by `enqueue` before the lock.
- `email-send.worker.ts`: gives a reminder's round back when none of its
  emails went.
- `invite-dispatch.service.ts`: `remindBulk` charges (reason `REMINDER`,
  guest ids on the items); the quote's `REMIND` action; the removed quota
  option dropped from the invitation calls.
- `sms-tier-enforcement.util.ts`: the monthly-quota check removed (and the
  `creditsReplaceQuota` option); the switch and the pass bundle stay.
- `announcement.service.ts` and `.router.ts`: the reservation, the refund,
  `creditQuote` and `POST /credit-quote`.
- `reminder-schedule.worker.ts`, `.repository.ts`, `.service.ts`,
  `.types.ts`, `-rules.util.ts`: the round, the skip reasons, the skip
  email, refusing to schedule with none in the plan.
- New `reminder-schedule-skip-email.util.ts`: the organiser's email.
- `message-credit.router.ts` and `invite.router.ts`: comments.
- `STEERING.md`: reminders' SMS pool and the SMS reservation note.

### Unchanged

The cancellation email, the 5-a-day announcement limit, the daily email
limit, the reminder cooldown, the Event Pass SMS bundle, invitation credits
(Round 5) and skipped registration emails (Round 5b).
`smsSendLogRepository.countForTenantThisMonth` is left in place (only a
test reads it now).

## Tests

New: `tests/plans/ticket-14-reminders-announcements.test.ts` (33):

- **the migration** is additive (one backfill `UPDATE`, nothing dropped or
  retyped), and every ledger row has its credit type;
- **a round per reminder:** 3 guests, then 1 guest, one round each (on the
  plan, with its send, no guest or invite), no email credits; past the
  allowance `CREDITS_INSUFFICIENT` with the shortage, nothing queued, no
  cooldown kept, no "fewer guests"; a press that queues nothing uses none;
- **SMS copies:** emails and texts use one round and one SMS credit per text
  (reason `REMINDER`, with guest and message); texts only use no round,
  even with 0 in the plan; the monthly quota is gone (texts sent this
  calendar month in an earlier credit period don't count);
- **all or nothing:** a round left but too few SMS credits, and SMS credits
  left but no round in the plan: nothing queued, nothing used, cooldowns
  given back;
- **announcements:** one per announcement whatever the audience, no email
  credits; past the allowance refused with nothing written or sent; 0 in
  the plan the upgrade refusal, and the cancellation email still goes using
  nothing; the daily limit refuses first, using nothing;
- **refill:** rounds and announcements used in their period; at the refill
  the full allowance again, not more; 2 fit in the new period, 3 don't;
- **unlimited:** nothing refused, every use recorded on the plan;
- **scheduled reminders:** with a round left, SENT and one round used; with
  none left, SKIPPED `NO_REMINDER_ROUNDS` with the refusal's words, nothing
  queued, no cooldown, the organiser emailed (no credits used) and the list
  showing why; the plan dropping to 0 after scheduling, SKIPPED
  `REMINDER_ROUNDS_NOT_IN_PLAN` and the event's creator emailed when the
  scheduler is locked out; the organiser email refused by the provider, the
  skip stands; 0 in the plan refuses scheduling, used up doesn't;
- **concurrency:** two reminders for the last round (one goes); three
  announcements for the last two (two go); an announcement waits for the
  held credit lock;
- **refunds:** every email refused, the round back once; every email
  dropped (guests replied), back; one refused while another waits to retry,
  kept, and still kept when that one goes; one went and one refused, kept;
  a mixed reminder's rejected text back, its unconfirmed text not, the round
  kept; a mixed reminder whose only email failed, the round back and the
  text's credit kept; an announcement none of whose emails went, back; one
  that reached anyone, kept;
- **grants:** an event granted a plan with 50 rounds and announcements is
  quoted and refused on the organisation's 0;
- **the balance and quotes:** `GET /api/credits` shapes; the REMIND quote
  (round, texts, no email credits; texts only; nobody to remind) matching
  the send's own refusal; the announcement quote, matching its refusal, at
  0, another organisation's event 404, a bad body 422.

Updated:

- `ticket-14-credits.test.ts`: shortages carry `type`; reminders and
  announcements use no email credit but their own allowances; the scan of
  credit-service users adds the announcement and reminder-schedule files;
  the balance's new fields; `REMIND` is a quote action now;
- `ticket-14-skipped-emails.test.ts`: shortages carry `type`;
- `ticket-14-not-enforced.test.ts`: with 0 rounds and announcements the
  reminder and the announcement are now refused (`CREDITS_NOT_IN_PLAN`);
- `payments-off-tier-wording.test.ts`: the monthly-allowance case removed;
  the round and announcement refusals' trial wording, never "fewer
  guests".

### Revert and fail

Each mutation was applied alone, the new suite run, and the file restored
(hash checked):

| # | Mutation | Failed |
|---|---|---|
| 0 | a reminder charges no round | 17 |
| 1 | reminder emails charged per message (email credits, no round) | 17 |
| 2 | reminder texts not charged | 6 |
| 3 | the round not refunded in the worker | 3 |
| 4 | the round refunded although an email went | 1 |
| 5 | the round refunded while emails still waiting | 1 |
| 6 | no send lock before the round check | 1 (3 runs of 3) |
| 7 | an announcement not charged | 10 |
| 8 | an announcement not refunded when every email failed | 1 |
| 9 | an announcement refunded even when an email went | 7 |
| 10 | scheduled: the credit refusal not handled (left for the lease) | 3 |
| 11 | scheduled: the organiser not emailed | 2 |
| 12 | scheduled: the worker charges no round | 4 |
| 13 | scheduling not refused with none in the plan | 1 |
| 14 | the skip email to a locked-out scheduler | 1 |
| 15 | the allowance from the event's plan (grant merged) | 1 |
| 16 | plan usage not counted per period | 1 |
| 17 | empty rounds treated as 0 | 2 |
| 18 | 0 gets the buy-more refusal | 6 |
| 19 | the balance's rounds and announcements swapped | 7 |
| 20 | the REMIND quote counts email credits | 1 |
| 21 | the REMIND quote needs no round | 2 |
| 22 | the announcement quote route removed | 1 |
| 23 | no organisation lock on reserve | 3 |
| 24 | a round charged per email, not per send | 9 |
| 25 | round wording says "send to fewer guests" | 1 |

Mutation 5 first survived: no test had an email still waiting while another
failed. The retry test was added for it, and it is now caught. Mutations 3,
8, 11, 12 and 13 first missed their text (those files have CRLF line
endings) and were rerun.

### Drift

`npm run db:check-drift`: no drift (the committed migrations build
`schema.prisma` exactly).

### Full suite

Run from PowerShell on mains power with the PC and screen kept awake
(16 Dec, 17:51 to 18:02, 702 s; no sleep or wake events in the System
log during the run):

- Test files: 1 failed, 207 passed, 2 skipped (210; one more than the
  last good run, the new `ticket-14-reminders-announcements.test.ts`).
- Tests: 2 failed, 2,160 passed, 10 skipped (2,172).
- The 2 failures are the known db-guard environment ones
  (`tests/auth/db-guard.test.ts`, "refuses to run when DATABASE_URL_TEST
  equals DATABASE_URL" and "... equals DATABASE_URL_DEV": `Invalid URL`
  from the local env), unrelated to this round.

## Open items / next

- **Levy:** set the numbers per plan in the super admin (Spark none / 5,
  Celebrate 1 / 5, Elevate 2 / 5).
- **Round 7:** bought rounds and announcements add to `boughtBalance`
  for their types (the ledger already uses them after the plan's).

### Notes for the frontend

- **Balance:** `GET /api/credits` adds `reminderRounds` and `announcements`,
  each `{ unlimited, planAllowance, planUsed, planRemaining, bought,
  available }` (null numbers when unlimited). Reminders and announcements
  no longer touch `email`.
- **Before a reminder:** `POST /api/events/:eventId/invites/credit-quote`
  with `{ action: 'REMIND', guestIds? }` (none: everyone still waiting)
  returns the usual quote plus `reminderRound: { needed, available,
  unlimited, missing, source }`. `needed` is 1 when any email would go, 0
  for texts only or nobody to remind. `email.needed` is always 0 for
  REMIND; `sms` counts the texts. Show "This uses 1 reminder round and N
  SMS credits", and the refusal when `fits` is false.
- **Before an announcement:** `POST
  /api/events/:eventId/announcements/credit-quote` with the preview's body
  (`{ audience, eventDayId? }`) returns `{ eventId, recipientCount,
  announcement: { needed, available, unlimited, missing, source }, fits,
  refusal }`. The send is refused first by the daily limit (429
  `ANNOUNCEMENT_DAILY_LIMIT`), then by credits.
- **Refusals:** 403 `CREDITS_INSUFFICIENT` or `CREDITS_NOT_IN_PLAN` from the
  manual reminder, the announcement and scheduling (0 in the plan only).
  Each shortage has `type` (`EMAIL`, `SMS`, `REMINDER_ROUND`,
  `ANNOUNCEMENT`), and `channel` with the same value. Label the new types
  ("reminder round", "announcement"); "Buy more credits" for insufficient,
  "See plans" for not in plan, as in Round 5.
- **Scheduled reminders:** a schedule may now be `SKIPPED` with `skipReason`
  `NO_REMINDER_ROUNDS` or `REMINDER_ROUNDS_NOT_IN_PLAN`; `skipMessage` is
  the refusal's text. The organiser also gets an email. Scheduling refused
  with 403 `CREDITS_NOT_IN_PLAN` when the plan includes none.
- **The monthly SMS wording is gone:** reminder texts are refused with the
  credit refusal (`type: 'SMS'`), not "a month left".
- **Tier editors:** "Reminder rounds / period" and "Announcements / period"
  are now enforced; the hint can say what one counts as (one sending to an
  event's guests, however many).
