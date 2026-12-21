# Ticket 14, Plans and subscriptions: Round 9 (release preparation)

## Ticket and round

Ticket 14, Plans and subscriptions. Round 9: release preparation.

## Branch

`feat/ticket-14-round-9-release`, from `dev` (9aa7e95: Round 8 and the
Round 7b frontend changelog merged, up to date with `origin/dev`). Merged into `dev`.

## Status

Done, merged into dev. Every choice below was confirmed by Levy (21 Dec). Full suite 2,267 passed, only the 2 known db-guard failures; 24 revert-and-fail mutations all caught; `npm run db:check-drift` passes.

## Brief

As given (2026-12-20), in short.

1. **Two fixes from the Round 7b frontend.**
   - If the only shortage is SMS still processing, the refusal must not end
     "Buy more credits, or send to fewer guests". It says the SMS credits
     are being set up and will be ready soon, and never mentions manual
     buying.
   - In the purchase quote, `availableAfter` counts bought SMS as
     processing (not usable) whenever the purchase will create a held
     request.
2. **Ticket sales and vendors are off for this release.**
   - Audit how paid ticket sales, the vendor space, vendor discovery and the
     public vendor pages are switched on and off.
   - Each is off on production through a setting Levy can turn back on.
   - Where no global switch exists, add a feature flag, off by default.
   - Report each switch and how to confirm it is off.
3. **Existing organisations: `prisma/release-ticket-14.ts`.**
   - It lists every organisation: plan, custom tier, active passes, team
     size, what it becomes, whether anyone is paused.
   - It is a dry run unless `--apply` is given.
   - Today's free organisers move to Free.
   - Ndofire Silent Moves isn't moved: its state is reported, and Levy
     gives it a custom tier matching Spark, with an end date.
   - `--apply` refuses while anyone would be paused, unless
     `--allow-pause`.
   - Every change is audited.
4. **Release checks** in `docs/release/ticket-14.md`:
   - env vars;
   - super admin settings;
   - the switches;
   - migrations in order;
   - `db:status`;
   - rollback.
5. **Tests (revert-and-fail):**
   - the two fixes;
   - each switch off and on;
   - the script's dry run, `--apply`, and its refusal without
     `--allow-pause`.

   Then the full suite and `db:check-drift`. Don't commit.

## Audit summary

**Every switch already exists; no new flag was needed.** Feature flags
(`src/shared/features/feature-flags.ts`):

- A feature is on unless it is named in the comma-separated
  `FEATURES_DISABLED`; an unknown name stops the app at start-up.
- `requireFeature(name)` answers 404 with the global not-found body to
  everyone but a super admin.
- `isFeatureEnabled` guards the services and workers.
- `GET /api/config/features` gives the flags to the frontend.

The two flags this release needs:

- **Paid ticket sales: `ticketing`.** It guards:
  - the routers for ticket types (`/api/events/:id/tickets`), ticket sales
    (`/ticket-sales`), ticket purchases, the public ticket orders
    (`/api/ticket-orders`) and Ticketing Terms;
  - the payout account (`/api/payments/subaccount`);
  - the ticket order and payout account workers.

  `assertPaidTicketingAvailable` refuses making an event paid (422 "Selling
  tickets isn't available yet. Keep this event's ticketing as free to
  continue.") on create, edit and wizard drafts. Public pages, registration,
  RSVP and check-in treat an existing paid event as free. The super admin's
  ticketing controls are super admin only and unaffected.
- **The vendor space, vendor discovery and the public vendor pages:
  `vendors`.**
  - `vendor.router.ts` puts `requireFeature('vendors')` on every route:
    list, `/browse`, `/nearby`, `/discover/:id`, `/mine`, the space CRUD,
    services, products, users and restore requests.
  - The same flag guards the super admin vendor routes, vendor images, the
    vendor role in team invitations and `vendorSpaceLimit`.
  - No vendor route is open without sign-in. The "public listing"
    (`20261214230000_vendor_space_public_listing`) is the in-app browse and
    discovery, so it is behind the same flag.

The plan settings (`paidTicketingEnabled`, `vendorMarketplace`,
`vendorPriorityPlacement`) are per plan, not global, so they are not the
release switch. Production needs `FEATURES_DISABLED` to include
`vendors,ticketing`.

**Existing organisations.**

- Round 2 renamed the old free value to `FREE`, so today's free organisers
  already read as Free.
- Nobody pays yet (Round 2's notes; the live cutover cleared test-mode
  subscriptions).
- What can still need moving is a tier other than Free with no paid
  subscription behind it, which only a hand edit or test data can give.
  The hourly sweep (`needsSettlingOnFree`) leaves such a tier alone,
  because with no period end it never lapses.
- `maxGuestsPerEvent` has limited nothing since Round 7, so no data step
  is needed for it.

## Decisions

My choices, within the brief:

1. **A switched-off route stays the global 404**, as STEERING's feature flag
   rule says, not a new "not available yet" body. The brief's wording was
   for a newly added flag, and none was needed. The one refusal a user sees
   in words is the paid-event 422 above.
2. **The processing-only refusal** (`creditRefusal`):
   - It applies when every shortage is SMS with `processing` (bought SMS
     held, or the plan's SMS held after a subscribe or upgrade).
   - It reads "Not enough SMS credits yet, so nothing was sent: this needs
     …. Your SMS credits are being set up and will be ready soon."
   - The words are the same on a standard plan or a custom tier, with
     payments on or off. They never say how the SMS is set up.
   - The code is the one it would have been: `CREDITS_NOT_IN_PLAN` on a
     plan with no SMS, else `CREDITS_INSUFFICIENT`.
   - A shortage of anything else as well keeps the usual message, since
     buying is still the answer for that part.
3. **The quote's SMS** (`after.sms`):
   - Any purchase with SMS creates a `PROCESSING` request, so bought SMS
     is never usable at once.
   - `boughtAfter` and `availableAfter` stay as they are now.
   - Two new fields, SMS only, give the rest: `processingNow` and
     `processingAfter` (now plus the SMS being bought).
   - Other credit types are unchanged.
4. **What becomes of each organisation** (`releaseActionOf`):
   - The internal organisation and Ndofire are never changed.
   - A live subscription, or a paid period or grace still running, stays.
   - Any other tier but Free moves to Free with `settleOnFree`, the same
     clearing the hourly sweep does for a lapsed plan. So does a Free row
     with billing leftovers the sweep would clear.
   - Otherwise nothing changes.
   - A current custom tier and an active once-off stay on top. "Becomes" is
     computed after the move, as the app resolves the plan.
5. **Ndofire** is matched by name, ignoring case and surrounding spaces.
   It is reported with Spark's seat limit and whether its team fits.
6. **"Would be paused"** uses the seat rule as it applies: the plan after
   the release, `countSeats` against `maxSeats`.
   - Every organisation counts, not only those moved, because the hourly
     job would pause any organisation over its seats anyway.
   - Ndofire counts too, so its custom tier is assigned before `--apply`.
   - `--allow-pause` never pauses Ndofire: the script doesn't change it.
   - "Members paused" is everyone but the creator, as the rule pauses,
     plus its open invitations cancelled.
7. **`--apply` needs `--actor <super admin email>`.** Audit entries need an
   actor; an unknown or non-super-admin email refuses before anything is
   read.
   - Each move is one transaction with its audit entry: the new
     `RELEASE_MOVED_TO_FREE`, with the billing state before (never a
     Paystack code or token).
   - The organisation is read again inside the transaction, and one
     changed since (a checkout just completed) is left alone.
   - Pauses go through `applySeatDrop` with the actor, so they are audited
     as `TEAM_LOCKED_SEAT_DROP`.
8. **Team size:** active, unlocked people in a seat role, the creator
   included. **Seats in use:** as the seat rule counts them. **Active
   passes:** events whose Event Pass is still active (`isEventPassActive`).
9. **The script runs against whatever database `NODE_ENV` selects**, like
   the app. Its steps take an optional `tenantIds`, which only the tests
   pass, so a test never touches another organisation.
10. **The release doc** also says to set seat limits last. Lowering one
    pauses teams at once, without the script's gate. It also says a Render
    rollback is not safe once the migrations have run: the old code doesn't
    know `FREE`. The rollback is the switches, then fixing forward, then a
    Neon restore.

## Changes

- `src/modules/message-credit/message-credit.service.ts`: the
  processing-only refusal (decision 2).
- `src/modules/credit-purchase/credit-purchase.service.ts`: `after.sms`
  keeps bought SMS out of `boughtAfter` and `availableAfter`, and adds
  `processingNow` and `processingAfter` (decision 3).
- `src/modules/admin-audit/admin-audit.types.ts`: `RELEASE_MOVED_TO_FREE`.
- `prisma/release-ticket-14-steps.ts` (new): `releaseActionOf`,
  `planOrganisation`, `planRelease`, `formatReport` and `runRelease`.
- `prisma/release-ticket-14.ts` (new): the command line (`--apply`,
  `--allow-pause`, `--actor`). It exits 1 on a refusal.
- `docs/release/ticket-14.md` (new): the release checklist.
- No migration. No change to any switch's code.

**For the frontend (`evelope-front`):**

- The processing-only refusal's message is now the whole answer. There is
  no "Buy more credits" to replace for it.
- The quote's `after.sms.availableAfter` no longer counts the SMS being
  bought. Show `processingAfter` as "Processing".

## Tests

`tests/plans/ticket-14-release.test.ts` (new, 18 tests). It runs on the real
app, the test database, the fake Paystack and the webhook. It covers:

- **Fix 1:**
  - a processing-only shortage on a plan with no SMS
    (`CREDITS_NOT_IN_PLAN`), on a custom tier with some SMS
    (`CREDITS_INSUFFICIENT`), and on a standard plan with payments on
    (where the old message said to buy more): it says being set up, and
    never buy, fewer guests, upgrade, replenish, manual or by hand;
  - with an email shortage too, and with nothing processing: the usual
    message.
- **Fix 2:**
  - the quote on a 50-SMS plan buying 30: available 50 now and after,
    processing 0 to 30;
  - with 30 already processing, buying 25: processing 30 to 55, while
    email bought is usable at once.
- **Switches:**
  - `vendors`: `/api/vendors`, `/browse`, `/nearby`, `/mine` and
    `POST /api/vendors`;
  - `ticketing`: tickets, ticket sales, ticket purchases, the public order
    quote, Ticketing Terms and the payout account.

  Each route gets a real answer when on and the global 404 body when off.
  `/api/config/features` shows each flag. Making an event paid is a 422
  with the message while off (the event stays free) and not that message
  while on.
- **Script** (FREE, SPARK, CELEBRATE and ELEVATE settings saved and
  restored):
  - the dry run classifies each case, changes no tier and writes no
    audit;
  - `--apply` moves the hand-set tier and the custom-tier organisation,
    audits both by the actor (a case-insensitive email), leaves the
    subscriber's code alone, and moves nothing on a second run;
  - over the seats, `--apply` refuses with nothing changed, and
    `--allow-pause` moves, pauses both members and audits both;
  - Ndofire over its seats is neither moved, paused nor audited;
  - `--apply` with no actor, or a tenant admin's email, is refused.

`tests/plans/ticket-14-bought-credits.test.ts`: the quote assertion for SMS
on an unlimited plan now expects `boughtAfter` 0 and `processingAfter` 24.

**Revert-and-fail:** 24 mutations, all caught by the new file:

- the processing branch removed, and its code forced;
- `availableAfter` adding the SMS, and `processingAfter` ignoring it;
- each of the seven `requireFeature` guards removed (vendors, tickets,
  ticket sales, ticket purchases, ticket orders, Ticketing Terms, the
  payout account);
- the paid-event check made to pass;
- in the script: the dry run applying, no pause refusal, the move
  unaudited or audited under another action, Ndofire not recognised or
  paused, a live subscription moved, any actor accepted, the move doing
  nothing, `--allow-pause` pausing nobody, the pause never predicted, and
  "becomes" ignoring the move.

**Full suite** (on mains power, PC and screen kept awake, no sleep events): 215 files (212 passed, 1 failed, 2 skipped); 2,267 tests passed, 10 skipped, 2 failed, the 2 known db-guard tests only.

**`npm run db:check-drift`:** no drift (no migration this round).

**Dry run on the local (test) database:** 5 organisations. The internal
one is unchanged. Two test tenants stored as Elevate with no subscription
move to Free. Two Free test tenants are unchanged. Nobody is paused. No
Ndofire exists there.

## Open items / next

- Levy works through `docs/release/ticket-14.md`:
  - env vars and `FEATURES_DISABLED=…,vendors,ticketing` on Render;
  - `db:status`;
  - the deploy;
  - plan numbers (seats last) and credit prices;
  - Ndofire's custom tier;
  - the script's dry run, then `--apply`.
- The frontend: show `after.sms.processingAfter` as Processing in the
  calculator's "After this purchase".
- After go-live: drop the `maxGuestsPerEvent` columns (Round 7).
