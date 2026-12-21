# Ticket 14 release checklist (backend)

For Levy, releasing ticket 14 (the Free, Spark, Celebrate and Elevate plans,
credits, once-offs) to production. Work through it in order. Every command
runs from an up-to-date `main` checkout of EventGenie-back, with the
production values in `.env`.

## 1. Before the deploy

1. **Migrations are clean.** `npm run db:check-drift` passes on dev
   (STEERING: before any merge into dev).
2. **Production's migration state.**
   `NODE_ENV=production npm run db:status` (PowerShell:
   `$env:NODE_ENV='production'; npm run db:status`). This is read-only; it
   uses `DATABASE_URL_PROD_DIRECT`. Expect exactly the 20 migrations in
   section 4 listed as not yet applied, and nothing failed or unknown.
   Anything else: stop.
3. **A restore point.** In Neon, create a branch or note the restore
   time of the production database just before the deploy. The rollback
   in section 7 needs it.

## 2. Environment variables on Render (production service)

Set these before the deploy, so the new code starts with them.

| Variable | Value | Why |
|---|---|---|
| `FEATURES_DISABLED` | add `vendors,ticketing` to whatever is there now (keep the names already listed) | Section 3: vendors and paid ticket sales are off for this release |
| `ADMIN_EMAIL` | the admin inbox, e.g. `admin@e-velope.co.za` | Every admin email goes here: SMS fulfilment requests, custom plan requests, payment alerts. If it is unset, the older `PAYMENTS_ALERT_EMAIL` is used; if neither is set, no admin email goes. |
| `ADMIN_CC_EMAILS` | comma-separated, or empty | Copied on every admin email. A malformed address is logged and skipped. |
| `PAYSTACK_PLAN_SPARK_MONTHLY` | live plan code | New plan (R199) |
| `PAYSTACK_PLAN_SPARK_ANNUAL` | live plan code | New plan (R1,990) |
| `PAYSTACK_PLAN_CELEBRATE_MONTHLY` | live plan code | New price (R499), so a new code |
| `PAYSTACK_PLAN_CELEBRATE_ANNUAL` | live plan code | New price (R4,990), so a new code |
| `PAYSTACK_PLAN_ELEVATE_MONTHLY` | live plan code | Unchanged price (R999); set it if it isn't set yet |
| `PAYSTACK_PLAN_ELEVATE_ANNUAL` | live plan code | Unchanged price (R9,990); set it if it isn't set yet |

**Getting the plan codes.** With the live `PAYSTACK_SECRET_KEY` in `.env`,
run `npx tsx prisma/create-subscription-plans.ts --dry-run`. It lists
which plans exist at Paystack. Then run it without `--dry-run`: it creates
the missing ones and prints each variable with its code. A paid plan whose
variable is missing simply isn't offered.

Nothing else is new since ticket 14 began. Once-off prices
(Spark R299, Celebrate R599, Elevate R1,099, for 30 days) are in code.

## 3. The release switches

Both are feature flags. They are off when named in `FEATURES_DISABLED`, and
turned back on by removing the name and saving, which restarts the service.
No code is removed. A super admin still reaches everything, by design.

| What | Switch | Covers when off |
|---|---|---|
| Paid ticket sales | `ticketing` | Ticket types, ticket sales and orders, public checkout (`/api/ticket-orders`), Ticketing Terms, the payout account (`/api/payments/subaccount`) and its worker. Making an event paid is refused (422, "Selling tickets isn't available yet…"), and existing paid events are treated as free in public pages, RSVP and check-in. |
| Vendor space | `vendors` | Every `/api/vendors` route: a tenant's vendor spaces, their services, products and users, and restore requests. Also vendor images, the vendor role in team invitations, and a tenant's vendor space limit. |
| Vendor discovery | `vendors` | `/api/vendors/browse`, `/nearby` and `/discover/:id`. |
| Public vendor pages | `vendors` | The public listing is the in-app browse and discovery above. No vendor route is open without sign-in, so the same switch covers it. |

A switched-off route answers 404 `{"status":"error","message":"Route not found"}`,
the same as a path that doesn't exist (the STEERING rule for switched-off
features). The frontend reads the flags and hides the screens.

**Confirming they are off on production:**

- `GET https://<production API>/api/config/features` (no sign-in) shows
  `"vendors": false` and `"ticketing": false`.
- Signed in as a tenant admin (not a super admin):
  - `GET /api/vendors/browse` returns 404;
  - `GET /api/events/<an event id>/ticket-sales` returns 404;
  - editing an event to paid ticketing returns the 422 message above.

## 4. Migrations, in order

Render's deploy applies them (`prisma migrate deploy`, each in its own
transaction). Nobody runs them by hand. These are not yet on production;
the first five predate ticket 14 but ship with it:

1. `20261206110000_ticket_buyer_guest`
2. `20261206150000_ticket_commission_per_plan`
3. `20261206160000_ticket_sales_legal_checks`
4. `20261206180000_ticket_order_policy_ref`
5. `20261207090000_event_calendar_setting`
6. `20261209170000_ticket_14_round_1`
7. `20261209190000_ticket_14_rename_spark_to_free` (the old free value
   becomes `FREE`)
8. `20261209190100_ticket_14_add_spark`
9. `20261209190200_ticket_14_spark_settings_row` (Spark's settings start as
   a copy of Free's)
10. `20261213120000_vendor_restore_requests_and_media`
11. `20261213130000_vendor_archived_at`
12. `20261214220000_team_invite_vendor_spaces`
13. `20261214230000_vendor_space_public_listing`
14. `20261215200000_ticket_14_round_4_lockout`
15. `20261216093000_ticket_14_round_5_credits`
16. `20261216160500_ticket_14_round_5b_skipped_emails`
17. `20261216172500_ticket_14_round_6_reminders_announcements`
18. `20261216213000_ticket_14_round_7_bought_credits`
19. `20261217085100_ticket_14_round_7b_sms_fulfilment`
20. `20261217170000_ticket_14_round_8_once_offs`

After the deploy, `NODE_ENV=production npm run db:status` must say the
database schema is up to date.

## 5. Super admin settings (after the deploy)

A new setting left empty means **unlimited**, and 0 means none. Until they
are set, every organisation has unlimited seats, email credits, reminder
rounds and announcements.

- **Plans** (super admin, Plans; `PUT /api/subscription-tiers/:tier`), for
  Free, Spark, Celebrate and Elevate:
  - active events (`maxEvents`);
  - SMS credits (`maxSmsPerMonth`);
  - email credits (`emailCredits`);
  - team seats (`maxSeats`);
  - reminder rounds (`reminderRoundsPerPeriod`);
  - announcements (`announcementsPerPeriod`);
  - storage limits, vendor spaces, the switches and the ticket commission,
    as before.

  Free is email only: 0 SMS, 0 reminder rounds, 0 announcements. Spark
  starts as a copy of Free and needs all of its own numbers.
- **Seats: set them last.** Lowering a plan's seat limit pauses, at once,
  every member but the creator in each organisation over it, and cancels
  its invitations. The screen shows how many organisations are affected
  before saving. Read the release script's dry run (section 6) first:
  it shows each team's size.
- **Credit prices** (super admin, Credit prices; `/api/admin/credit-prices`).
  Until saved, the defaults apply:
  - SMS R1.50 each (R1.00 from 1,000), at least 25;
  - email R0.20 each, at least 50;
  - reminder rounds R0.10 per guest, at least R10;
  - announcements R0.05 per guest, at least R15;
  - an order at least R20.

  Save them once, even unchanged, so the numbers are on record.
- **Custom tiers first.** The release script never touches an
  organisation on a current custom tier, and treats everyone else the same
  (Ndofire Silent Moves included: there is no special case). Any
  organisation that should keep more than Free needs its custom tier
  assigned before the script's `--apply` (super admin, the organisation,
  Custom tier).

## 6. Existing organisations: `prisma/release-ticket-14.ts`

Everyone moves to Free, subscriptions included, except:

- organisations on a current custom tier: never touched, even when named
  in `--end-now`;
- the internal organisation: never touched.

Everyone else is treated the same, Ndofire included.

1. **Disable the subscriptions in Paystack.** In the Paystack dashboard,
   disable every subscription that is to end (on production, only your
   own organisation has one). Disabling only stops it at its period end;
   step 3 ends it now on our side. The script never calls Paystack.
2. **Dry run** (changes nothing):
   `NODE_ENV=production npx tsx prisma/release-ticket-14.ts --end-now all-subscribed`
   (PowerShell: `$env:NODE_ENV='production'; npx tsx prisma/release-ticket-14.ts --end-now all-subscribed`).
   - `--end-now` takes `all-subscribed` (every organisation with a
     subscription, but the two exclusions), or a comma-separated list of
     organisation ids.
   - For each organisation it lists:
     - its plan now, its custom tier and any once-off;
     - its active Event Passes and team size;
     - what it becomes: subscription ended now, moves to Free, already on
       Free, or "custom tier, unchanged";
     - whether anyone would be paused.
   - A named id that is excluded, or has nothing to end, is listed as
     `end-now: skipped` with the reason. An id no organisation has is
     refused.
   - **`WARNING: … disable it in the Paystack dashboard first`** means our
     records still show that subscription active at Paystack: Paystack
     hasn't told us it was disabled. Go back to step 1 for it, wait a
     minute for Paystack's webhook, and run the dry run again.
3. **`--end-now` plus `--apply`:**
   `NODE_ENV=production npx tsx prisma/release-ticket-14.ts --end-now all-subscribed --apply --actor <your super admin email>`
   - Each chosen subscription ends at once on our side, with no refund and
     no Paystack call (the refund's end-now path: a plan SMS hold still
     processing is cancelled, and a ledger row records the change). The
     organisation is then settled on Free. Each is audited as
     `RELEASE_SUBSCRIPTION_ENDED` by you, with the billing state before.
   - Organisations on a tier other than Free with no paid subscription
     move to Free, audited as `RELEASE_MOVED_TO_FREE`.
   - Without `--end-now`, running subscriptions are left until they end.
   - It refuses, and changes nothing, while any organisation would have
     members paused. Add `--allow-pause` only if that is intended: the
     pauses are applied and audited as `TEAM_LOCKED_SEAT_DROP`. A custom
     tier organisation over its seats is reported, never paused by the
     script.
   - Running it a second time changes nothing.

## 7. Rollback

- **Something to switch off:** add its name to `FEATURES_DISABLED`. This
  is the first resort, with no deploy. `vendors`, `ticketing`, `payments`
  and `sms` all work this way.
- **A code fault:** fix forward. A Render rollback to the previous
  deploy is **not safe** once the migrations have run. The old code doesn't
  know the `FREE` plan value or the new tables, and would fail reading
  tenants.
- **A full rollback** (the release must be undone): restore production
  from the Neon restore point taken in step 1.3, then roll Render back
  to the previous deploy. Anything written since the restore point is
  lost: sign-ups, purchases, RSVPs. Take it only for data damage.
- **The release script:**
  - Each change's audit entry (`RELEASE_MOVED_TO_FREE`,
    `RELEASE_SUBSCRIPTION_ENDED`) holds the organisation's billing state
    before it. An ended subscription can't be restored by the script: the
    organisation subscribes again, or a super admin gives it a custom tier
    if it needs more.
  - Paused members can be reinstated by any of their organisation's
    tenant admins, or a super admin, once there are seats.
- **After go-live, not now:** the `maxGuestsPerEvent` columns are dropped
  in a later migration.
