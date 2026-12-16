# Ticket 14, Plans and subscriptions: Round 5 (invitation credits)

## Ticket and round

Ticket 14, Plans and subscriptions. Round 5: Part C, invitation credits used
when sending. Every invitation sent by email or SMS uses one credit of that
type; plan credits refill on the billing date with no carry-over; bought
credits roll over and are used after the plan's; adding guests is never
blocked.

## Branch

`feat/ticket-14-round-5-credits`, from `dev` (d6a0ab7, up to date with
`origin/dev`). Not committed.

## Status

Built and tested. The new suite passes (31 tests) and every revert-and-fail
mutation is caught (15 of 15). The full suite is green apart from the 2 known
db-guard failures, and `db:check-drift` passes. Levy's decisions of 16 Dec
are under Decisions; the follow-up (credits from the organisation's plan,
never an EventGrant) is done. Not committed.

## Brief

As given (2026-12-16), in short.

The rule: every invitation sent by email or SMS uses one credit of that
type: first sends, resends, and emails sent through public registration.
Ticket confirmations and account emails (sign-in codes, team invitations,
password, billing) never use credits. Plan credits refill to the plan's
amount on each billing date, counted from `Tenant.creditPeriodAnchorAt`,
with no carry-over. Bought credits roll over, survive plan changes, and are
used after plan credits. The existing SMS top-up balance counts as bought
SMS credits (Round 7 adds buying email credits). An empty setting is
unlimited (no refusal; usage still recorded); 0 is none (refused with the
upgrade message). Out of credits, sending is refused with a "buy more
credits" message saying how many are missing. Adding guests is never blocked
by credits, and the per-event guest limit no longer blocks adding guests; the
5,000 safety cap stays. Reminders and announcements are Round 6: leave them,
but build so Round 6 can reuse this.

Audit first (send paths and exclusions; SMS allowance and top-up; Event
Passes; the guest limit), then: one credit service reserving inside the send
record's transaction, plan first then bought, safe concurrently, with an
additive ledger; whole-batch checks with one error code; provider rejections
refunded, later bounces not; GET balance and POST quote; no plan's credit
settings changed on release. Tests by revert-and-fail, the full suite, and
`npm run db:check-drift`.

## Audit summary

### 1. Paths that send an invitation

Credited (each now uses one credit of its channel):

- **Bulk send** (`POST /api/events/:eventId/invites/send`) and **resend**
  (`POST .../invites/:inviteId/resend`): `invite-dispatch.service.ts`
  `sendBulk` and `resend`, both through `emailSendService.enqueue` and
  `enqueueLocked` (inside the event email lock), the worker sending later.
- **Public registration**: registering (`event-public.service.ts`),
  registering again with the same email (`resendExistingInvitation`), and an
  organiser's approval (`registration-approval.service.ts`). All three call
  `inviteDispatchService.sendRegistrationEmail`, which sends straight away
  in the request, not through the queue.

Left as they are (Round 6): **reminders**, manual (`remindBulk`) and
scheduled (`reminder-schedule.worker.ts`, through `enqueueLocked`), and
**announcements** (`sendGuestMessages`).

Never credited (not invitations): the event **cancellation** notice to
guests; the **declined registration** email; **team invitations**
(`user-invite.service.ts`); **sign-in codes and password** emails
(`auth.service.ts`); **ticket** confirmations (`ticket-order-emails`,
`ticketing-control`); **billing and payment** emails
(`payment-account-emails`, `payment-alert`); custom tier and grant emails;
vendor restore emails; storage and media retention notices. The
**feedback request** to guests is guest-facing but not an invitation: left
uncredited; Levy confirmed (16 Dec) that it uses no credits.

### 2. The SMS allowance and top-up today

- `maxSmsPerMonth` is a per-organisation quota for each calendar month
  (server time), counted from `SmsSendLog` parts with source `QUOTA` plus
  queued SMS items. A failed item stops counting, so it is given back
  without a record.
- The top-up is `EventSmsBundlePurchase`: per event, only while the event
  has an active Event Pass, 222c a text, never resets. Remaining = PAID
  bundles minus `BUNDLE` parts sent and queued. Buying stays open.
- This round: invitation texts use SMS credits. The plan amount is
  `maxSmsPerMonth`, now per credit period instead of per calendar month.
  Bought SMS is what's left of the bundles on the organisation's events
  whose pass has **ended**. An event with an **active** pass texts from its
  own bundle exactly as before, using no credits. Nobody loses a bought text:
  each unused bundle text either stays on its event (pass active) or joins
  the organisation's bought SMS (pass ended). Invitation texts keep
  `smsSource = QUOTA` on their queue items, so the reminders' monthly count,
  still on the old rule until Round 6, keeps seeing them.

### 3. Event Passes (Levy, 16 Dec: as built)

Today an event with an active pass sends texts from its bundle only. Its
emails have no limit.

Built default (changes nothing on release): a pass event's texts stay on its
bundle while the pass is active, and the leftover joins the organisation's
bought SMS when the pass ends. A pass event's emails use the organisation's
email credits, which are unlimited until Levy sets numbers. Alternatives for
Levy:

- (a) exempt pass events from email credits too, so the pass covers its
  messages;
- (b) apply credits to every event the same way and pool bundles into
  bought SMS straight away.

### 4. The per-event guest limit

Before this round, `maxGuestsPerEvent` (and the Event Pass cap) blocked
adding a guest, restoring one, importing, duplicating an event, a public
registration (`FULL`, and a party over the limit) and a registration cap
above the limit. All of these go through `resolveGuestLimit` and
`assertGuestsCreatable` in `guest-tier-enforcement.util.ts`; both now leave
only the 5,000 safety ceiling (`assertWithinGuestCeiling`). The plan's
number is still reported as information. The `CAP_ABOVE_PLAN_LIMIT` refusal
can no longer happen.

## Decisions

### Confirmed by Levy (16 Dec)

- The Event Pass rule as built (audit 3): a pass event texts from its
  bundle while the pass is active, the leftover joins bought SMS when it
  ends, and its emails use the organisation's email credits.
- The feedback request uses no credits.
- Credit numbers are set by Levy in the super admin (each plan's
  `emailCredits` and `maxSmsPerMonth`), not in code.
- The allowance comes from the organisation's plan (`resolveTenantPlan`),
  never the event's plan or an EventGrant. The first build used the
  event's plan with grants merged (`resolveEventPlan`, pass left out); the
  follow-up switched it, so a granted event gets no extra credits
  (decision 4 below, test and mutation 13).

### Built this way



1. **One ledger** (`MessageCreditUse`): append-only, one row per credit
   pool used, with tenant, channel, pool (`PLAN` or `BOUGHT`), reason,
   quantity, event, guest, invite, queue item, and the period start. A
   refund is a negative `REFUND` row pointing at the original (one refund at
   most, enforced unique). `reason` is text, so Round 6 adds `REMINDER` and
   `ANNOUNCEMENT` without a migration.
2. **Reserve inside the send's transaction**: `enqueueLocked` charges right
   after writing the queue items, under a per-organisation advisory lock
   (`message-credits:<tenantId>`) taken after the event email lock. Two
   sends on different events can't overspend.
3. **Plan, then bought.** Plan used = this period's `PLAN` rows. Bought SMS =
   ended-pass bundle remainders minus `BOUGHT` rows (all time); bought email
   is 0 until Round 7.
4. **The allowance** comes from the organisation's plan
   (`resolveTenantPlan`) for every event and for the balance: never the
   event's plan, an Event Pass or an EventGrant (Levy, 16 Dec).
5. **Refusals**: 403 `CREDITS_INSUFFICIENT` ("Not enough credits, so
   nothing was sent: this needs N email credit(s) (A left, M missing). Buy
   more credits, or send to fewer guests."). When the short channel's plan
   has 0, it is 403 `CREDITS_NOT_IN_PLAN` (the upgrade message, naming the
   plan). Both carry `details.shortages` (`channel`, `needed`, `available`,
   `missing`, `planAllowance`). Payments off and custom tiers get the
   existing launch and custom-tier wording, which never names a plan to buy.
6. **Refund rule**: a queued message marked FAILED (provider rejected it
   outright) or SKIPPED (dropped before it went, such as the guest removed)
   gets its credit back. Not refunded: an unconfirmed text (it may have
   gone), a retry, or a later failed delivery report.
7. **Extra SMS parts**: a text billed as more than one part uses the extra
   credits from the same pool, without refusal (it has gone already).
   Invitation texts are built to fit one part, so this is a guard.
8. **Registration out of credits**: the registration (or approval) still
   goes through; the email is skipped and the registrant sees "You're
   registered. We couldn't email your e-velope this time, so the organiser
   will send it to you." The skip is recorded in `MessageCreditShortfall`
   and counted in the balance (`registrationEmailsSkipped`). An approval
   answers `emailSkipped: 'NO_CREDITS'`. A registration email the provider
   refuses gives its credit back.
9. **On release**: no plan setting is changed. `emailCredits` stays empty
   (unlimited). `maxSmsPerMonth` keeps its numbers but now counts per credit
   period, so seeded plans with numbers (e.g. 100 and 1,000) start a fresh
   count from an empty ledger.
10. **Routes**: `GET /api/credits` (tenant and event admins; a super admin
    adds `?tenantId=`) and `POST /api/events/:eventId/invites/credit-quote`.

## Changes

### Migration

`20261216093000_ticket_14_round_5_credits`, additive only: enum
`MessageCreditPool`, tables `MessageCreditUse` and `MessageCreditShortfall`,
their indexes and foreign keys (cascading with the organisation and the
event). No existing table is changed, and no data is written.

### Backend

- New `src/modules/message-credit/`:
  - `message-credit.types.ts`: reasons, codes and the response shapes.
  - `message-credit.repository.ts`: the lock, ledger sums, bundle balances,
    refunds and shortfalls.
  - `message-credit.service.ts`: `getBalance`, `check`, `reserve`
    (`reserveLocked`), `refundForItem`, `chargeExtraParts`,
    `chargeRegistration`, `refundUse`, `eventBundleRemaining`; also
    `allocateCredits` and `creditRefusal`.
  - `message-credit.router.ts`: `GET /api/credits`, mounted in `app.ts`.
- `email-send.service.ts`: `enqueue` takes `credits: { reason }` and charges
  every email item and every SMS item not drawn from a bundle, in the same
  transaction. `email-send.repository.ts` returns each item's channel and
  source.
- `email-send.worker.ts`: refunds on FAILED and SKIPPED (not unconfirmed
  texts), and charges extra SMS parts.
- `invite-dispatch.service.ts`: bulk send (`INVITATION`) and resend
  (`RESEND`) pass credits and skip the monthly SMS quota for invitations
  (`creditsReplaceQuota`). `sendRegistrationEmail` charges first, skips when
  out of credits and refunds on a provider failure. New `quoteCredits`.
  `invite.router.ts` adds `POST /credit-quote`.
- `sms-tier-enforcement.util.ts`: `assertSmsSendable` takes
  `{ creditsReplaceQuota }`.
- `event-public.service.ts` and `event-public.repository.ts`, and
  `registration-approval.service.ts` and `.types.ts`: the skipped-email
  message and `emailSkipped`.
- `guest-tier-enforcement.util.ts`: the guest limit no longer blocks; only
  the 5,000 ceiling. `event-plan-view.util.ts`: comment only.

### Unchanged

Reminders (manual and scheduled), announcements, the cancellation and
declined emails, every account, billing and ticket email, the Event Pass SMS
bundle for active passes, and bundle purchase.

## Tests

New: `tests/plans/ticket-14-credits.test.ts` (31):

- the migration is additive;
- **every send path:** bulk (with guest, invite, queue item and period on
  each row), resend (and none when it isn't queued), registration,
  registering again and approval; none for team invitations, reminders,
  announcements, cancellation and the declined email, all with credits at
  0; and a scan that only the queue, the worker and the invitation dispatch
  use the credit service;
- **plan first, then bought:** one text from the plan with bought untouched,
  then bought, then refused; an active pass's event still texts from its
  bundle using no credits;
- **refill:** usage counts in its period; on the refill date the full
  allowance again, not the leftover added; spending in the new period;
- **a granted event:** an event granted a richer custom tier quotes, sends
  and is refused on the organisation's own 1 email and 1 SMS;
- **unlimited and 0:** unlimited records usage; 0 gives
  `CREDITS_NOT_IN_PLAN` and nothing queued; 0 in the plan with bought SMS
  uses the bought first;
- **batches:** a batch that doesn't fit queues nothing (and no claim);
  emails and texts together; the standard wording;
- **concurrency:** two sends on two events for the last credits (one goes);
  a send waits for the held advisory lock;
- **refunds:** email rejected; retry not refunded; SMS rejected refunded,
  unconfirmed not, a later failed delivery report not; a skipped message;
  a registration email refused by the provider;
- **adding guests:** adds and an import past the guest number with no
  credits; a registration with no email credits (message, shortfall,
  count); an approval with no email credits;
- **endpoints:** `GET /api/credits` shape and roles; the quote for SEND
  (matching the send's own refusal), RESEND, unlimited, an event bundle, and
  bad requests.

Updated for the guest limit and credits: `custom-tier-plan`,
`event-detail-plan`, `event-duplicate`, `payments-off-tier-wording` (adds
the credit wording), `ticket-14-not-enforced` (email credits now enforced),
`public-registration`, `registration-settings`, `guest-ceiling`,
`guest-limit-serialised` (now: never blocked).

### Revert and fail

Each mutation was applied alone, the credits suite run, and the file
restored (hash checked):

| # | Mutation | Failed |
|---|---|---|
| 0 | no charge on queueing | 17 |
| 1 | no refund in the worker | 3 |
| 2 | unconfirmed text refunded too | 1 |
| 3 | registration email not charged | 4 |
| 4 | bought used before plan | 2 |
| 5 | no organisation lock on reserve | 2 |
| 6 | plan usage not counted per period | 1 |
| 7 | empty treated as 0 | 7 |
| 8 | 0 gets the buy-more refusal | 2 |
| 9 | ended-pass bundle not counted as bought | 3 |
| 10 | monthly SMS quota still applied to invitations | 3 |
| 11 | registration shortfall not recorded | 1 |
| 12 | quote route removed | 3 |
| 13 | credits from the event's plan, grant merged (the first build) | 1 |
| 14 | guest limit blocks again (dev's file) | 1 |

### Drift

`npm run db:check-drift`: no drift (the committed migrations build
`schema.prisma` exactly).

### Full suite

Run on mains power with the PC kept awake (no sleep events, no leftover
vitest), after the 16 Dec follow-up: 208 files, 2,127 tests: 2,115 passed,
10 skipped, 2 failed, the 2 known db-guard failures
(`tests/auth/db-guard.test.ts`) and nothing else. The related suites (plans,
invite, public-events, email-send, sms, custom-tiers: 44 files, 451 tests)
passed first.

## Open items / next

- **Levy**: set the credit numbers per plan in the super admin.
- **Frontend**:
  - show `GET /api/credits` and call the quote before sending;
  - handle 403 `CREDITS_INSUFFICIENT` and `CREDITS_NOT_IN_PLAN` (with
    `details.shortages`);
  - handle the registration's `emailSent: false` message and the approval's
    `emailSkipped`;
  - `guestLimit` is now null, so drop any "full" state;
  - the plan view's `smsFrom` still says `MONTHLY_ALLOWANCE`.
- **Round 6**: reminders and announcements call `enqueue` with
  `credits: { reason: 'REMINDER' | 'ANNOUNCEMENT' }`. Then the monthly SMS
  quota path can go.
- **Round 7**: buying email credits adds bought email to `boughtBalance`.
