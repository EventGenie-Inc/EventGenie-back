# Ticket 14, Plans and subscriptions: Terms of Service pricing wording

## Ticket and round

Ticket 14, Plans and subscriptions. A wording fix to the Terms of Service
page so its pricing matches what ticket 14 built (Rounds 5 to 8): credits,
extra credits, once-offs and the retired Event Passes. Frontend only.

Facts checked against backend dev at the time (`origin/dev`):
`credit-period.util.ts` (plan credits per period from
`Tenant.creditPeriodAnchorAt`, monthly, yearly plans too),
`event-entitlement.util.ts` (`resolveEventPassExpiry`: 30 days after the
event's last day), and the Project rules lines for bought credits and
once-offs.

## Branch

`fix/terms-pricing-wording` (evelope-front), from `dev` at e78b9c5 (Round 8
frontend merged; up to date with `origin/dev`), worked in the worktree
`eventgenie-front/tmp/terms`. Nothing committed. Started 21 Dec, 13:40 SAST.

## Status

Done; decisions confirmed by Levy (21 Dec); committed and merged into dev.
1 new test, 4 updated; revert-and-fail caught by 5; full suite 3,413
passed, 0 failed; build clean.

## Brief

As given (2026-12-21). Work in `evelope-front` only, apart from the backend
sync at the end. Terms of Service: bring the pricing wording in line with
ticket 14. Change only what is now factually wrong; don't rewrite anything
else.

- SMS and other credits: plan credits refill each month from the day the
  subscription started (yearly plans too), and unused plan credits don't
  carry over. Credits bought separately carry over until used.
- Buying extra credits and once-offs (30 days of a plan's limits, paid
  once) exist; describe them in a sentence each.
- Event Passes: no longer sold; passes already bought run until their event
  ends. Remove the per-pass guest numbers.
- Leave anything about ticket sales, refunds for tickets and POPIA
  untouched.

Show Levy the before and after of every changed paragraph. Tests and full
suite as usual; changelog and backend sync as usual. Don't commit.

## Audit summary

The page's text is `terms-of-service-content.html` (shown by the public
page and the Terms screen), pinned word for word by
`terms-of-service.spec.ts`. Four statements were wrong after ticket 14:

- §3 "Payments for plans, Event Passes and SMS are processed by Paystack":
  passes and SMS bundles are no longer sold; plans, once-offs and extra
  credits are.
- §3 said nothing of extra credits or once-offs.
- §4 described the Event Pass as on sale, and "Each pass allows the number
  of guests shown for it on our Pricing page": the pricing page no longer
  shows passes, and passes have no guest cap since Round 7.
- §5 "A plan's SMS allowance resets at the start of each calendar month":
  since Round 5 every plan credit refills per credit period, monthly from
  the anchor (the billing date for a paid plan), yearly plans included.

Nothing about ticket sales, ticket refunds or POPIA was touched; no section
links to the changed anchors from elsewhere.

**Mismatch with the brief:** "passes already bought run until their event
ends". The backend's `resolveEventPassExpiry` ends a pass 30 days after the
event's last day, which is what the page already said, so that sentence was
kept (it isn't wrong). Flagged for Levy.

## Decisions

- 2026-12-21 (Claude, for Levy to confirm): kept "lasts until 30 days after
  the event ends" for passes already bought, as the backend does, rather
  than the brief's "until their event ends".
- 2026-12-21 (Claude, for Levy to confirm): kept §5's "SMS bought for an
  event can be used while that event's Event Pass lasts. It is
  non-refundable once any of its texts has been sent." Still true of
  bundles already bought, and it is a refund term; no bundle is sold now.
- 2026-12-21 (Claude, for Levy to confirm): the "Last updated" date
  (1 December 2026) and the backend's `TERMS_VERSION` (`"2026-12-01"`) are
  unchanged. Changing the words without a new version means people who
  accepted 2026-12-01 accepted the older wording; a new version makes
  everyone accept again. That is Levy's call, and a backend change.
- 2026-12-21 (Levy): approved the wording. The pass wording stays as the
  backend has it (30 days after the event), confirming the first decision
  above. The page's "Last updated" becomes 21 December 2026, replacing the
  third decision above for the date; `TERMS_VERSION` stays `"2026-12-01"`,
  so nobody accepts again for a pricing wording fix. The page's date and
  `TERMS_VERSION` now differ on purpose.

## Changes

`src/app/features/public/terms-of-service/terms-of-service-content.html`:

- §3 Plans & Billing: Paystack processes "plans, once-offs and extra
  credits"; two new bullets: "You can buy extra credits for SMS, email,
  reminder rounds and announcements, on top of those your plan includes."
  and "A once-off is a single payment that gives you a paid plan's limits
  for 30 days."
- §4 Event Passes: "Event Passes are no longer sold. A pass already bought
  was a single payment for one event, and lasts until 30 days after the
  event ends."; the guest-number sentence removed; the rest as it was.
- §5 SMS Messages: "A plan's SMS and other credits refill each month,
  counted from the day your subscription started, yearly plans included.
  Plan credits you don't use can't be carried over to the next month."; a
  new bullet "Credits you buy separately carry over until you use them."

`terms-of-service.html`: "Last updated: 21 December 2026" (was 1 December
2026; Levy, 21 Dec).

`terms-of-service.spec.ts`: the date and the three sections' expected words updated, and
a new test that the page nowhere says "calendar month", "number of guests",
"An Event Pass is a single payment" or "Event Passes and SMS are processed".

## Tests

- `terms-of-service.spec.ts` alone: 15 passed.
- Revert-and-fail: dev's HTML put back under the new spec: 4 failed (Plans
  & Billing, Event Passes, SMS, the new page-wide test), 11 passed; the
  change restored, 15 passed.
- After the date change (21 Dec): the spec 15 passed; with "1 December
  2026" put back, the date test failed (1 failed, 14 passed); restored,
  and the full suite again 340 files, 3,413 tests passed, 0 failed.
- Full suite (`ng test --watch=false`, from PowerShell), first run: 340
  files, 3,413 tests passed, 0 failed, 41.6 s.
- `tsc -p tsconfig.spec.json --noEmit`: clean. `ng build` (production):
  clean, 7 routes prerendered.
- Not checked in a browser: the change is words only in existing list and
  paragraph elements, no new markup or styles.

## Open items / next

- STEERING's "Terms of Service" section still says the page shows the same
  date as `TERMS_VERSION` and to change both together; since this change
  they differ on purpose (Levy, 21 Dec). Left as is; to be reworded in the
  backend copy.
- The round 8 changelog said the lawyer was updating the terms; this
  change may need their review.
