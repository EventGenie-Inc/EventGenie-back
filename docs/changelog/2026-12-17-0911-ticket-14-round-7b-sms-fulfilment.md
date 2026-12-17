# Ticket 14, Plans and subscriptions: Round 7b (SMS fulfilment requests; admin emails CC, ticket 17)

## Ticket and round

Ticket 14, Plans and subscriptions. Round 7b: SMS fulfilment requests. Plus
ticket 17 (EG-72), built here: every admin email goes to `ADMIN_EMAIL` with
`ADMIN_CC_EMAILS` in CC.

## Branch

`feat/ticket-14-round-7b-sms-fulfilment`, from `dev` (68b99b0, Round 7
merged, up to date with `origin/dev`). Not committed.

## Status

Done, not committed. full suite 2,211 passed, only the 2 known db-guard failures; 30 revert-and-fail mutations all caught; no schema drift.

## Brief

As given (2026-12-17), in short.

**Why.** Levy buys SMS stock from the provider by hand. Every purchase and
every plan subscribe or upgrade must reach him, with a record, and SMS must
not be usable until he confirms he has replenished it. Customers are never
told this; they see "Processing".

**The rule** (decided by Levy, 17 Dec):

1. A fulfilment request is created for every successful credit purchase
   (Round 7) and every plan subscribe or upgrade. Round 8 once-offs will use
   the same thing. Monthly renewals and downgrades create none. Each records
   the organisation and who bought, what was bought (each type and
   quantity, or the plan and its SMS allowance), the amount and payment
   reference, the status, timestamps and who fulfilled it. Requests are
   never deleted. Bought SMS is held by marking its lot (Round 7's
   `MessageCreditLot`), not a second mechanism.
2. No SMS involved: `AUTO_APPROVED`, credited at once.
3. SMS involved: `PROCESSING`. Bought SMS is pending (shown, not usable). On
   a subscribe or upgrade, that period's plan SMS is held; bought SMS
   already owned stays usable. Everything else is released at once.
4. "Mark as replenished" (super admin): `FULFILLED`, the SMS released, an
   audit entry; idempotent. Later periods' plan SMS isn't held.
5. A refund or lost chargeback of a `PROCESSING` request: `CANCELLED`, the
   pending SMS removed (Round 7's refund rule for the rest).
6. Every request emails Levy: the organisation, what was bought, the
   amount, the status and a link to the organisation in the super admin. An
   account email; no credits used.
7. Every admin notification goes to `ADMIN_EMAIL` with `ADMIN_CC_EMAILS`
   (comma-separated) in CC: custom plan requests, vendor restore requests,
   these emails, and any other. No admin address in code; an empty CC list
   means `ADMIN_EMAIL` alone; a malformed address is logged and skipped at
   start-up and never breaks sending; customer emails that only mention
   admin@ as a contact are unchanged. Both variables in `.env.example` and
   STEERING.

Build: an additive migration; the credit service treating pending and held
SMS as unavailable everywhere; `GET /api/credits` showing SMS available and
processing; super admin endpoints (an organisation's requests, every
`PROCESSING` one with a count, mark-replenished with a note). Tests by
revert-and-fail, the full suite, and `npm run db:check-drift`.

## Audit summary

### 1. Where SMS is credited

- **Round 7 credit purchases:** granted in one place,
  `creditPurchaseService.confirmWithinTransaction`
  (`credit-purchase.service.ts`), in the `charge.success` webhook's
  transaction: `markPaid`, then `createLots` (one lot per line).
- **Plans:** plan SMS is never credited. It is an allowance
  (`maxSmsPerMonth`) worked out per credit period by
  `message-credit.service.ts` (`planAllowance`, `typeState`). So holding it
  needs a per-period hold, not a ledger row (the brief's "or equivalent").
  A subscribe or an upgrade becomes real in one place,
  `subscriptionService.handleSubscriptionCreateWithinTransaction`
  (`subscription.create`). The hourly sync (`adoptUnseenSubscription`) goes
  through the same handler. A renewal is `charge.success` path B and never
  reaches it. A downgrade only disables the subscription and schedules the
  end of the period (`changeTier`, `scheduleEndOfPeriodChange`); no new
  subscription is created.

So the hold sits in two places: the lot (bought SMS), and the credit
service's per-period check (plan SMS).

### 2. Every place that emailed an admin address

| Email | Code | Was sent to |
|---|---|---|
| Custom plan request | `custom-tier-email.util.ts` `buildCustomTierRequestEmail` | `LAUNCH_CONTACT_EMAIL` (hard-coded admin@) |
| Vendor space restore request | `vendor-restore-email.util.ts` `buildVendorRestoreRequestEmail` | `LAUNCH_CONTACT_EMAIL` |
| Payment alerts (chargebacks, mismatches, duplicates, refunds, sync…) | `payment-alert.service.ts` | `PAYMENTS_ALERT_EMAIL`, default admin@ |
| Payout account changes, e-velope's copy | `payment-account-emails.ts` `sendToAll` | `paymentAlertRecipient()` |
| Ticket order notices with `alsoPayments` | `ticket-order-emails.ts` `notifyOrganisation` | `paymentAlertRecipient()` |

Every other use of admin@ (`LAUNCH_CONTACT_EMAIL`) is a contact line or a
Reply-To in a customer email, and is left alone. There was no
`.env.example` in the repository.

### 3. The super admin's organisation profile and dashboard

- **Dashboard:** `GET /api/admin/stats` (`admin-console.service.ts`
  `stats`).
- **Organisation page:** the frontend route `/admin/tenants/:id`
  (`TenantDetail`, read only from the frontend's `admin.routes.ts`). It
  reads `GET /api/tenants/:id`, its users and its events, plus per-tenant
  admin routes under `/api/admin/tenants/:tenantId/…` (custom tier, audit
  log, ticketing controls).

Nothing in the audit stopped the round.

## Decisions

### Built this way

- **One table, `FulfilmentRequest`**, one row per source (`sourceKey`:
  `credits:<purchaseId>` or `subscription:<subscriptionCode>`, unique), so
  a redelivered webhook or a sync never makes a second. Kinds are
  `CREDIT_PURCHASE`, `PLAN_SUBSCRIBE` and `PLAN_UPGRADE`; Round 8 adds its
  own. It records the organisation, `boughtById`, `items` (credits: `[{
  creditType, quantity, guests }]`; a plan: `[{ plan: { tier, period,
  smsAllowance, smsEnabled } }]`), `smsInvolved`, `smsQuantity`,
  `periodStart` (plans), the amount, `paymentRef`, the status, `createdAt`,
  `fulfilledAt`, `fulfilledById`, `note` and `cancelledAt`. Nothing in the
  app deletes one. Rows cascade only if the organisation itself is
  hard-deleted, which only the tests do.
- **Bought SMS:** a purchase with SMS is `PROCESSING`. Its lots carry
  `fulfilmentRequestId`, and the SMS lot is `held`. Held lots are left out
  of every usable count (`findLiveLots`) and reported as `processing`.
  Email, rounds and announcements in the same purchase are never held.
- **Plan SMS:** a subscribe (a paid plan starting: from Free, a lapsed plan
  or a custom tier) or an upgrade (a higher plan, or monthly to annual) is
  `PROCESSING` when the new plan has SMS (switched on, not 0 a period).
  While it is, the plan's SMS for that one credit period is held:
  `planOnHold`, `planRemaining` 0, `available` the bought SMS only. This
  applies even to an unlimited SMS plan. The next period is a different
  `periodStart`, so its refill is never held, whether or not the request
  has been fulfilled.
- **Who subscribed** is kept on the `SUBSCRIPTION_CHARGE_INITIATED` row's
  payload (`byUserId`, from the subscribe and change-tier routes) and copied
  onto the request when the plan matches. When the sync adopts a
  subscription nobody started here, it is null.
- **No request** for a move to a lower or the same plan through a new
  subscription (a resubscribe within a cancelled period), a renewal, or a
  scheduled downgrade. A tenant that falls to Free at the end of a
  downgrade and then subscribes again to the lower plan is subscribing:
  that gets a request.
- **Mark as replenished:** `POST
  /api/admin/fulfilment-requests/:id/mark-replenished` `{ note? }` (up to
  1,000 characters). It runs under the request's row lock. `PROCESSING`
  becomes `FULFILLED`, the held lots are released, and the change is
  audited (`FULFILMENT_REQUEST_FULFILLED`, `{ requestId, kind,
  smsQuantity, lotsReleased, note }`). An already `FULFILLED` request
  answers `alreadyFulfilled: true` and changes nothing.
  `AUTO_APPROVED` or `CANCELLED` is 409 `FULFILMENT_NOT_PROCESSING`.
- **Refunds:** a full refund or lost chargeback of a credit purchase
  removes its unused lots (Round 7). A held SMS lot is entirely unused, so
  it is all removed. A request still `PROCESSING` becomes `CANCELLED`. A
  subscription's refund ends the plan (as before) and cancels its
  `PROCESSING` plan requests. A `FULFILLED` request stays fulfilled.
- **The email to Levy:** after commit, to the admin addresses. The
  subject is "SMS to replenish: <organisation>", "Credits purchase recorded:
  …" or "Plan subscribe / upgrade recorded: …". It gives the organisation,
  what was bought, the amount, the status, who bought it and the reference,
  with a button to `/admin/tenants/:id`. It is sent directly, never through
  the credit service, and never throws.
- **Refusals:** an SMS shortage while SMS is processing carries
  `processing: true`, and the message adds "more are processing". Nothing
  customer-facing mentions buying stock or replenishing.
- **Super admin only:** the routes use `requireSuperAdminHidden`, so anyone
  else gets the global 404, like the rest of the console.
- **Admin addresses** (`src/shared/messaging/admin-recipients.util.ts`):
  - Every admin email goes to `ADMIN_EMAIL` with the valid, de-duplicated
    `ADMIN_CC_EMAILS` in CC; the email engine gained `cc`.
  - Malformed addresses are left out and logged, once, at start-up
    (`logAdminEmailConfig`, `server.ts`) and when first read.
  - With `ADMIN_EMAIL` unset, the older `PAYMENTS_ALERT_EMAIL` is used if
    set. With neither, no admin email is sent (logged) and nothing throws.
    The custom plan and vendor restore requests then report
    `adminNotified: false`.
  - No admin address remains in code; the tests' setup sets `ADMIN_EMAIL`.
- **`.env.example`** didn't exist. It is new, with these two variables and a
  pointer to STEERING for the rest.

## Changes

### Migration

`20261217085100_ticket_14_round_7b_sms_fulfilment`, additive:

- enums `FulfilmentRequestStatus` and `FulfilmentRequestKind`;
- table `FulfilmentRequest`, with its indexes (unique `sourceKey` and
  `creditPurchaseId`) and its tenant key;
- on `MessageCreditLot`: nullable `fulfilmentRequestId` (`ON DELETE SET
  NULL`, indexed) and `held BOOLEAN NOT NULL DEFAULT false`, so every
  existing lot stays usable.

Nothing is dropped, retyped or written.

### Backend

New:

- `src/modules/fulfilment-request/`: `.types.ts` (items and their
  wording), `.repository.ts`, `.service.ts` (the rules),
  `-email.util.ts`, and `.router.ts`, mounted at `/api/admin`.
- `src/shared/messaging/admin-recipients.util.ts`.
- `.env.example`.

Changed:

- `message-credit.service.ts`, `.repository.ts`, `.types.ts`: held lots
  are never usable; the plan hold per period; `processing` and `planOnHold`
  on the SMS balance; `processing` on SMS shortages.
- `credit-purchase.service.ts`, `.repository.ts`: the request on confirm;
  SMS lots held; a refund cancels the request.
- `subscription.service.ts`, `.router.ts`: the request on a subscribe or
  upgrade; `byUserId` on the INITIATED rows.
- `payment-adjustment.service.ts`: a subscription's refund cancels its plan
  holds.
- `admin-console.service.ts`, `.types.ts`: `fulfilment.processing` in
  `GET /api/admin/stats`.
- `admin-audit.types.ts`: `FULFILMENT_REQUEST_FULFILLED`.
- `email.engine.ts`: `cc`.
- Admin emails through the admin addresses: `payment-alert.service.ts`,
  `payment-account-emails.ts`, `ticket-order-emails.ts`,
  `custom-tier-email.util.ts`, `custom-tier-request.service.ts`,
  `vendor-restore-email.util.ts`, `vendor-restore.service.ts`.
- `server.ts`: logs the admin address config at start-up.
- `app.ts`: the router.
- `tests/setup.ts`: `ADMIN_EMAIL`, an empty `ADMIN_CC_EMAILS` and
  `PAYMENTS_ALERT_EMAIL`.
- `STEERING.md`: the alerts and payout-copy addresses; a project rule each
  for fulfilment requests and admin addresses; the index line.

### Unchanged

Round 7's prices, lots, guest caps and refund rule; the Event Pass and its
SMS top-up bundles (Round 8's once-offs); the order of plan then bought;
renewals; customer emails that name admin@ as a contact.

## Tests

New: `tests/plans/ticket-14-sms-fulfilment.test.ts` (22):

- **the migration** is additive and the held flag defaults to false;
- **a credit purchase:**
  - with no SMS: `AUTO_APPROVED`, credited at once, recorded (buyer,
    items, amount, reference) and emailed (organisation, what was bought,
    amount, status, link);
  - with SMS: `PROCESSING`, the SMS lot held and shown as processing, a
    text refused with `processing: true`, an email in the same purchase
    usable, and emailed "SMS to replenish";
  - the webhook twice: one request and one email;
- **mark as replenished:**
  - tenant and event admins get 404; the super admin releases the SMS
    once, with the note, audited once; texts then go;
  - two clicks at once release and audit once;
  - auto-approved is 409, unknown 404, a bad note 422;
- **the lists:** an organisation's requests, newest first, with a status
  filter (422 for an unknown one); every `PROCESSING` request with its
  count; the dashboard's number; 404 for a tenant admin;
- **refunds:**
  - a `PROCESSING` purchase becomes `CANCELLED`, its pending SMS removed
    (all 30) and the used emails kept (Round 7);
  - a `FULFILLED` one stays fulfilled;
- **plans, through the real subscribe, change-tier and webhook flows:**
  - a subscribe holds that period's plan SMS (`planOnHold`, a reservation
    refused) while bought SMS already owned is used; the request records
    the subscriber, plan, allowance, amount and period; marking it
    replenished releases the plan's SMS;
  - the next period's refill isn't held;
  - an upgrade holds the new plan's SMS until fulfilled;
  - a renewal and a downgrade create no request;
  - a plan without SMS is `AUTO_APPROVED`;
  - a subscription refund cancels the request;
- **admin emails:**
  - all four builders carry the CC, de-duplicated and without the
    malformed address, which is logged;
  - with an empty `ADMIN_CC_EMAILS`, `ADMIN_EMAIL` alone and no `cc`;
  - the address comes from the environment; a malformed `ADMIN_EMAIL`
    with no fallback sends nothing and throws nothing; the
    `PAYMENTS_ALERT_EMAIL` fallback;
  - start-up logging never throws;
  - the real send carries the CC to Resend;
  - a source scan: no `to: LAUNCH_CONTACT_EMAIL`, no `PAYMENTS_ALERT_EMAIL`
    outside the helper, and exactly these files use the helper.

Changed to match:

- `ticket-14-bought-credits.test.ts`: a purchase's 30 SMS are now
  `processing`, not bought;
- `ticket-14-credits.test.ts`: the SMS balance has `processing` and
  `planOnHold`.

### Revert and fail

Each mutation was applied alone, the new suite run, and the file restored
(hash checked):

| # | Mutation | Failed |
|---|---|---|
| 1 | bought SMS not held | 2 |
| 2 | held lots counted as usable | 1 |
| 3 | the plan hold ignored | 3 |
| 4 | `processing` not shown | 1 |
| 5 | a refusal not marked `processing` | 2 |
| 6 | a credit purchase with SMS auto-approved | 6 |
| 7 | a credit purchase not emailed | 4 |
| 8 | a second request on a webhook redelivery | 1 |
| 9 | mark-replenished releases nothing | 1 |
| 10 | mark-replenished not idempotent | 2 |
| 11 | no row lock (checked by holding the lock; 3 of 3 runs) | 1 |
| 12 | mark-replenished not audited | 2 |
| 13 | an auto-approved request can be marked | 1 |
| 14 | the admin routes open to any signed-in user | 2 |
| 15 | the processing count not filtered by status | 1 |
| 16 | a plan subscribe holds no SMS | 4 |
| 17 | a plan without SMS still held | 1 |
| 18 | the next period held too | 1 |
| 19 | an upgrade makes no request | 1 |
| 20 | who subscribed not recorded | 2 |
| 21 | a credit refund leaves the request PROCESSING | 1 |
| 22 | a subscription refund leaves the request PROCESSING | 1 |
| 23 | the CC dropped | 3 |
| 24 | a malformed CC kept | 2 |
| 25 | the custom plan request to a hard-coded address, no CC | 2 |
| 26 | the vendor restore request without the CC | 1 |
| 27 | payment alerts without the CC | 1 |
| 28 | the email engine drops the CC | 1 |
| 29 | the fulfilment email without the organisation link | 1 |
| 30 | no admin address: falls back to a hard-coded one | 1 |

All 30 caught.

### Drift

`npm run db:check-drift`: no drift (the committed migrations build
`schema.prisma` exactly).

### Full suite

Run from PowerShell on mains power with the PC and screen kept awake
(17 Dec, 09:33 to 09:56, 1,349 s; no sleep or wake events in the System
log during the run; started only after another session's vitest run on
the shared test DB had finished):

- Test files: 1 failed, 209 passed, 2 skipped (212; one more than the
  Round 7 run, the new `ticket-14-sms-fulfilment.test.ts`).
- Tests: 2 failed, 2,211 passed, 10 skipped (2,223).
- The 2 failures are the known db-guard environment ones
  (`tests/auth/db-guard.test.ts`, "refuses to run when DATABASE_URL_TEST
  equals DATABASE_URL" and "... equals DATABASE_URL_DEV": `Invalid URL`
  from the local env), unrelated to this round.

## Open items / next

- **Before deploying:** set `ADMIN_EMAIL` (and `ADMIN_CC_EMAILS` if
  wanted) on Render. Until then the admin emails use
  `PAYMENTS_ALERT_EMAIL` if it is set, and otherwise aren't sent (logged).
- **Round 8:** once-offs (the Event Pass and its SMS top-up) use the same
  requests; they aren't held yet.
- **Frontend round:** the yellow "Processing", the super admin's list and
  button, the dashboard count (below).

### Notes for the frontend

- **Balance:** `GET /api/credits` `sms` gains `processing` (a number: SMS
  shown but not usable yet) and `planOnHold` (true while this period's plan
  SMS is held). Show the yellow "Processing" when `processing > 0` or
  `planOnHold`. `available` is what can be used now. While `planOnHold` is
  true, `unlimited` is false and `planRemaining` 0, even for an unlimited
  plan. Never say why: just "Processing".
- **Refusals:** an SMS shortage may carry `processing: true` (the message
  ends "more are processing"). Show "Processing", not "Buy more credits",
  when it is set.
- **The quote's `after`** (Round 7) still counts bought SMS as available
  after the purchase. After paying, the SMS shows as `processing` until
  released.
- **Super admin:**
  - `GET /api/admin/fulfilment-requests/processing` returns `{ count,
    items }`: every organisation's, newest first, for the dashboard list.
  - `GET /api/admin/tenants/:tenantId/fulfilment-requests[?status=AUTO_APPROVED|PROCESSING|FULFILLED|CANCELLED]`
    lists one organisation's, newest first, on its page.
  - Each item: `{ id, tenantId, tenantName, kind, status, description,
    items, plan, smsInvolved, smsQuantity, periodStart, amountCents,
    currency, paymentRef, boughtBy, createdAt, fulfilledAt, fulfilledBy,
    note, cancelledAt }`. `description` is ready to show ("30 SMS, 100
    emails"; "Celebrate (monthly), with 50 SMS a period").
  - `POST /api/admin/fulfilment-requests/:id/mark-replenished` `{ note? }`
    returns `{ request, alreadyFulfilled }`; 409
    `FULFILMENT_NOT_PROCESSING` for auto-approved or cancelled.
  - `GET /api/admin/stats` adds `fulfilment: { processing }`.
  - The audit log shows `FULFILMENT_REQUEST_FULFILLED`; label it "Marked
    SMS as replenished".
  - The email's button opens `/admin/tenants/:id`.
