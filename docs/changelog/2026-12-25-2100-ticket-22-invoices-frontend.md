# Ticket 22, custom plan invoices: Round 4 (frontend)

## Ticket and round

Ticket 22: custom plan quotes and monthly invoices. Round 4, frontend: the
super admin's invoice settings and Send invoice, the organisation's
invoices and plan stage, the customer's invoices, invoice page and payment
callback, grace and fallback from `/me`, the no-sign-in pay page, and
vendor-only plans, on the backend's Round 3
(`2026-12-25-1631-ticket-22-invoices.md`, merged into backend `dev` as
fc8986d).

## Branch

`feat/ticket-22-invoices-frontend`, from `dev` (1842f75, Round 2 merged, up
to date with `origin/dev`), in the worktree `eventgenie-front/tmp/t22b`.

## Status

Approved by Levy (2026-12-25), decisions confirmed, with three changes:
the shared prompt's wording without the question mark, the super admin's
custom-tier panel naming the plan underneath, and the weak `toContain`
assertions tightened (see the follow-up below). Then committed and merged
into `dev`.

## Brief

As given (2026-12-25), in short.

**Read first:** the Round 3 changelog on backend dev (routes, error codes,
notes for the frontend). Audit Subscription's custom plan card, the Events
workspace and every create, duplicate and publish entry point, the public
no-sign-in pages pattern (`/v/:name`, firebase.json) and the super admin
organisation page. Stop and report if anything doesn't fit.

**Build:**
1. Super admin invoice settings: MashWare's legal name, registration
   number, address, contact email, optional banking details and footer
   note, and the custom plan grace days (0–30, default 5); the missing
   required fields listed.
2. Super admin organisation page: Send invoice from
   `GET …/custom-plan-invoices/next` (the prefilled period and amount, a
   reason required when the amount changes, `canSend` and its refusal shown
   plainly); the organisation's invoices with PDF, HTML and Void (asks
   first, reason required); the plan's stage (Paid up, Grace until <date>,
   Ended).
3. Customer (tenant admins only): an invoices list and an invoice page under
   Subscriptions & Billing, with Download PDF and Pay when open; the
   callback page (success with the new end date, processing, failed with
   Try again; EG-77 Back handling); billing history "Invoice EVL-INV-… paid".
4. Grace and fallback from `/me`'s `customPlanBilling`: in grace a banner on
   every page (tenant admins: "Your custom plan's payment is overdue. Pay by
   <grace end> to keep it." with Pay; other roles: "Your organisation's plan
   needs attention. Ask your admin." with no button); ended, Subscription's
   card says the plan ended and pay to restore it; the card's "After that
   you're on the Free plan" names the real plan underneath; dates in local
   time.
5. Public pay page `/pay/invoice/:token`: no sign-in, outside the app
   shells, noindex, listed in firebase.json; the organisation's name,
   invoice number, period and amount; Pay starts checkout only when
   clicked; a callback and reconcile; "This invoice is no longer payable."
   when paid or void.
6. Vendor-only plans (`eventsEnabled` false): Create, duplicate and publish
   hidden everywhere; the Events workspace shows the shared upgrade prompt
   with ticket 23's role-aware wording; existing events stay readable;
   Vendors works fully; `EVENTS_NOT_ON_PLAN` shows its message if hit.
7. No VAT anywhere; amounts as "R1,500.00"; dates in local time (SAST).

**Rules:** existing components, Round 2's patterns and the shared wording;
44px tap targets on touch, visible focus; 360, 390 and 1280px with no
sideways scrolling and no console errors.

## Audit summary

Nothing needed a stop. Round 3's routes, codes and frontend notes matched
what the screens need.

**Reused:**
- Round 2's payment pieces: `payment-callback-store.ts` (a new `invoice`
  kind), `PaymentPoller`, `PaymentCallbackView`, `checkout-return.ts`,
  `CheckoutPendingNote`, `onPageRestored`/`openedByHistory` (EG-77),
  `AuthService.leaveForPayment`, the shared checkout toasts.
- The forms library (`field`, `check`, `createForm`, `FieldError`,
  `SubmitButton`) for the settings, Send invoice and Void.
- `ConfirmModal` (caution) for Send invoice and Void, with the form's
  content inside `@if (open)`.
- `formatRand` for every amount; `formatPlanEndDate` and the local-time
  helpers for every date.
- `upgradePromptMessage` (now exported from `tier-gate.service.ts`) and
  `launchUnavailableMessage` for the Events notice, so it says what the
  shell's prompt says.
- `NOINDEX_ROUTE_DATA` and the prod noindex list in `firebase.json` for the
  pay pages.

**What didn't fit, and how it was handled:**
- `/v/:name` is not in `firebase.json`: the vendor page is public and
  indexable, served by the catch-all rewrite. The pay pages are private, so
  they are listed with the prod `noindex` headers (`/pay` and `/pay/**`) as
  well as carrying `NOINDEX_ROUTE_DATA`.
- Subscription's "After that you're on the Free plan" was a fixed string;
  the plan underneath now comes from `/me` (a once-off in force, else the
  subscription tier).
- `formatTierEndDate` read every end date in UTC (manual tiers end at
  23:59:59.999Z, the end of a UTC day). It now reads local time, except for
  that exact sentinel, so manual tiers keep their day and a quote-billed
  plan's moment shows as the local date.

## Decisions

1. **Where the admin's stage comes from:** the `next` preview (Paid up,
   Grace until <date>, Ended, with the plan's name and paid-to date). Before
   a quote-billed plan exists there is no stage.
2. **Send invoice** is offered only while `canSend`; otherwise the refusal
   is shown as a note above the disabled button, with "Open Invoice
   Settings" when the settings are incomplete. The amount is typed in rands
   and sent in cents; the reason field appears, and is required, only while
   the amount differs from the quote's price.
3. **PDF and HTML** (admin and customer) are downloaded as blobs with the
   signed-in user's token, not opened as links, so no token is put in a URL.
4. **The banner's Pay** goes to the open invoice, else to the invoices list.
   It sits in the tenant shell above every page; the ended state shows no
   banner (Subscription says it instead).
5. **Plan underneath:** a once-off in force, else the subscription tier,
   named ("Free", "Elevate"…).
6. **The Invoices menu entry** (Subscriptions & Billing ▸ Invoices) shows
   when `customTiers` is on, tenant admins only. The routes carry
   `featureGuard` then `roleGuard` (`TENANT_ADMIN_ONLY`), so event and vendor
   admins are sent away before any invoice call.
7. **The pay pages** are top-level routes, outside both shells, with the
   callback route first so `callback` is never taken as a token. Opening the
   page fetches the invoice only; checkout starts on Pay.
8. **`CUSTOM_PLAN_INVOICE_NOT_OPEN`** on Pay reloads the invoice and shows
   its new state (Paid, Void) without a separate message.
9. **Vendor-only plans:** `eventsEnabled` from `/me` hides Create (the
   workspace header, the empty state, the dashboard), Duplicate and Publish
   (manage event, the wizard's last step); `/events/new` has
   `eventsEnabledGuard` and sends to Events. The notice is "Events aren't on
   your plan" with the shared prompt's words: tenant admins get "Events
   aren't included in your current plan. Open Subscription to upgrade, or
   buy a once-off for 30 days." with See plans (while payments are on);
   event and vendor admins get "… Ask your organisation's admin to upgrade
   your plan." with no button. Changed at approval: the wording was the
   shell prompt's question ("…or to buy a once-off for 30 days?"); it is now
   a statement, changed once in `upgradePromptMessage`, so the shell's
   prompt and the Events notice both say it. Events granted another way
   keep Publish.
10. **`EVENTS_NOT_ON_PLAN`**, if a create, duplicate, publish or restore
    still hits it, shows the backend's message where the action was (the
    duplicate dialog and the admin's restore dialog stay open with it).
11. **Billing history** shows ZAR amounts with `formatRand` ("R1,500.00").
12. **Admin custom-tier panel:** changed at approval: "Until <date>, then
    <plan>." names the plan underneath with Subscription's own function
    (`planUnderneathName`: a once-off in force, else the subscription's
    tier, else Free), instead of always "then Free".

## Changes

New:
- `core/models/custom-plan-invoice.model.ts` (types, states, codes, wording,
  missing-fields line, stage) and `custom-plan-invoice.testing.ts`
  (fixtures).
- `core/services/custom-plan-invoice.service.ts` (customer: list, get, pay,
  reconcile, PDF; public: by token, pay, reconcile);
  `features/admin/services/custom-plan-invoices.service.ts` (settings, next,
  send, list, void, PDF, HTML).
- `features/admin/custom-plan-billing-settings/` (Invoice Settings, under
  Plans).
- `features/admin/tenant-detail/tenant-custom-plan-invoices.*` (the
  organisation page's panel: stage, Send invoice, invoices, Void).
- `features/tenant-shell/custom-plan-invoices/` (list, invoice page,
  callback).
- `features/tenant-shell/custom-plan-billing-banner/`.
- `features/public/invoice-pay/` (pay page and its callback).
- `core/auth/events-enabled.guard.ts`.

Changed:
- `tenant.model.ts`, `tenant-self.service.ts` (`customPlanBilling`,
  `eventsEnabled`), `custom-tier.model.ts` (`formatTierEndDate` in local
  time), `event.model.ts` (`EVENTS_NOT_ON_PLAN`), `payment-callback-store.ts`
  (`invoice`), `tier-gate.service.ts` (`upgradePromptMessage`, plural
  agreement).
- `tenant-shell.*` (the banner), `subscription.*` (grace, ended, plan
  underneath, See invoices, 44px links), `tenant-shell.routes.ts`,
  `tenant-nav.config.ts`, `billing-history.ts`.
- `admin.routes.ts`, `admin-nav.config.ts`, `tenant-detail.*` (the panel;
  restore's `EVENTS_NOT_ON_PLAN`).
- `events-list.*`, `manage-event.ts`, `dashboard.*`, `events.routes.ts`,
  `event-wizard.ts`, `duplicate-event-modal.ts`.
- `app.routes.ts` (the pay routes), `firebase.json` (prod noindex for
  `/pay` and `/pay/**`).
- `quote-builder.spec.ts` (Round 2's): one test stubs `navigate` (see
  Tests).

## Tests

**Specs** (Vitest, HttpTestingController). New:
`custom-plan-invoice.model.spec.ts`, `custom-plan-billing-settings.spec.ts`,
`tenant-custom-plan-invoices.spec.ts`, `custom-plan-billing-banner.spec.ts`,
`ticket-22-invoices.spec.ts` (routes and roles through the real route
table, nav, the pay routes' noindex and guest access, firebase.json, the
shell banner by role, billing history, the prompt wording),
`custom-plan-invoice-page.spec.ts` (page and list),
`custom-plan-invoice-callback.spec.ts`,
`subscription.ticket-22-invoices.spec.ts`, `invoice-pay.spec.ts` and
`vendor-only-plan.spec.ts`. `tenant-detail.archived.spec.ts` gains two
(restore's `EVENTS_NOT_ON_PLAN`; the panel mounted).

**Revert-and-fail:** 55 mutations, one per item and role, each run against
its specs and the file restored (SHA-256 checked after); all 55 caught.
Four first versions didn't compile (an `@if (false)` narrows types), so
they proved nothing; they were rewritten to compile and caught. One was
missed at first: `/events/new` unguarded passed because
`expect(undefined).toContain(x)` passes in this runner; the test now
checks with `toEqual`, and the mutation is caught. The same weak pattern
is in older specs (listed under open items).

**Full suite** (on mains power, the PC and screen kept awake):
396 files,
4,088 tests passed, 0 failures, 0 errors. The first full run passed every
test but reported one unhandled error, from Round 2's
`quote-builder.spec.ts` (on dev too, checked in a clean worktree on
1842f75): one test let the builder's real navigation to the new quote run
against a router with no routes. That test now stubs `navigate`, as the
test above it does.

**Build and typecheck:** `ng build eventgenie-front --configuration
development` clean (only NG02801, the prerender's `withFetch` notice dev
prints too); `tsc -p tsconfig.app.json --noEmit`
and `tsc -p tsconfig.spec.json --noEmit` clean.

**Real run** against a local backend on dev's code (fc8986d, a detached
backend worktree), a scratch database with dev's 102 migrations, and a test
`.env` with no real keys (the auth emulator answered by a local stand-in).
**Paystack and email were mocked** in the backend process (a `fetch`
preload): Paystack's initialize and verify answered locally, the checkout a
stand-in page (Pay, Fail, Cancel) on 127.0.0.1, every email written to a
file, any other outside host refused. The frontend was the app's real
routes in a harness, signed in as a tenant admin, an event admin, a vendor
admin, a super admin and a guest. Headless Chrome, 335 checks, 330 passed;
the 5 that didn't are dev's own tap targets on Subscription (below).
- Settings: the organisation page said "Complete the billing settings
  first." with Open Invoice Settings and Send invoice disabled; the
  settings listed "Missing: registration number, address, contact email.";
  31 grace days refused; saved; "Everything an invoice needs is set."
- Send invoice: period 25 January to 25 February 2027 prefilled at
  R1,500.00; changing it to R1,400 asked for a reason and refused without
  one (nothing stored); sent as EVL-INV-2026-0002, R1,400.00, listed with
  PDF, HTML and Void.
- The email's pay link (`/pay/invoice/<token>`), signed out: the
  organisation, number, period and R1,400.00, no VAT, outside the shells,
  `robots` noindex, no checkout until Pay; paid on the stand-in checkout;
  the callback "Invoice EVL-INV-2026-0002 paid"; the invoice PAID and the
  tier extended to the invoiced period's end; the link again "This invoice
  is no longer payable."
- Customer: Subscriptions & Billing ▸ Invoices listed both invoices; the
  paid one with Download PDF and no Pay; billing history "Invoice
  EVL-INV-2026-0002 paid", R1,400.00; Subscription "Ends on 25 February
  2027. After that you're on the Free plan."
- Grace (the plan's dates moved in the database, then the backend's own
  sweep run): the admin's stage "Grace until 28 December 2026"; the tenant
  admin's banner "Your custom plan's payment is overdue. Pay by 28 December
  2026 to keep it." with Pay to the open invoice; event and vendor admins
  "Your organisation's plan needs attention. Ask your admin." with no
  button; Subscription "Its paid month ended on 24 December 2026. Pay by 28
  December 2026 to keep it. After that you're on the Free plan." Back from
  the checkout (EG-77) left Pay ready; a failed payment "Payment didn't go
  through" with Try again back to the invoice; paying "Invoice paid. Your
  plan runs to 25 March 2027."; the banner gone.
- Fallback (dates moved past the grace end, Free's seats set to 1, the
  sweep run): the event and vendor admins locked with
  `CUSTOM_PLAN_FALLBACK:<grace end>`; the admin's stage Ended;
  Subscription "Your custom plan ended on 25 December 2026, unpaid, so
  you're on the Free plan. Pay invoice EVL-INV-2026-0004 to restore it.
  Nothing was deleted." with Pay to restore it; no banner. Paying restored
  the plan and unlocked both members.
- Void asked first (nothing changed), was refused without a reason, then
  VOID; its pay link "This invoice is no longer payable."
- Vendor-only plan (a quote with no events): Events showed "Events aren't
  on your plan" with the role's wording (See plans for the tenant admin
  only); no Create, Duplicate or Publish; existing events listed and
  opened; `/events/new` sent to Events; Duplicate, hit for real, showed the
  backend's `EVENTS_NOT_ON_PLAN` message; the API refused create, publish
  and duplicate with it; Vendors opened and a vendor was made.
- Event and vendor admins on the invoice routes were sent to the dashboard
  and their portal, with no invoice call. No screen made a refused call.
- Every page at 1280, 390 and 360: no sideways scrolling, no console
  errors; visible focus on the settings fields, the amount, Pay on the pay
  link and Pay on the invoice. Tap targets: everything this round adds is
  at least 44px. The only small ones are dev's, on Subscription:
  the Monthly/Annual toggle (33px high) and the SMS "Processing" dot
  (18px), as Round 2 found.

Found by the real run and fixed: Subscription's "Pay" link was 25px wide
at 390 (now at least 44px each way).

Screenshots at 1280 and 390: `eventgenie-front/tmp/t22b-shots`.

Cleaned up: the backend and servers stopped, the scratch database dropped,
both scratch worktrees removed.

## Follow-up: approval changes

Levy approved Round 4 with the decisions confirmed and asked for three
changes before committing.

1. **The shared prompt's wording:** "Open Subscription to upgrade, or buy a
   once-off for 30 days." (no question mark), changed in the one shared
   place, `upgradePromptMessage` in `tier-gate.service.ts`; the shell's
   prompt and the Events workspace's notice both read it (nothing else
   writes it). Four specs updated: `tenant-shell.round-8.spec.ts`,
   `tenant-shell.upgrade-prompt.ticket-23.spec.ts`,
   `vendor-only-plan.spec.ts` and `ticket-22-invoices.spec.ts`.
2. **The super admin's custom-tier panel** (`tenant-custom-tier.*`) says
   "Until <date>, then <plan>." with `planUnderneathName`, the function
   Subscription uses. The admin's `GET /api/tenants/:id` sends the
   effective `subscriptionTier` but no `onceOff` (backend dev, fc8986d),
   so until the backend adds it, the panel names the subscription's tier
   (or Free); it names a once-off as soon as one is sent. New spec in
   `tenant-custom-tier.spec.ts`: Elevate, a once-off in force, and Free.
3. **The weak assertions tightened:** each `expect(list).toContain(guard)`
   is now `expect(list).toEqual(expect.arrayContaining([guard]))`, which
   fails on undefined: `tier.guard.spec.ts:241`, `event-templates.spec.ts`
   375 (and 376, the same pattern on `canDeactivate`),
   `tenant-shell.routes.spec.ts` 32 and 33 (one assertion now), 111, 131,
   149 and 150; `buy-credits-page.spec.ts:310` first requires the guard
   list to hold `featureGuard` (what makes the route "behind payments"),
   then keeps `not.toContain(roleGuard)`. Tightening found one test that
   had been checking nothing: `tier.guard.spec.ts`'s Memory Hub wiring test
   looked up `:id/memory-hub`, which is now only a redirect (the Memory Hub
   is Manage event's Memories tab), so it found no guard list and passed.
   It now checks the Memories route's guards and pins the redirect.

**Revert-and-fail:** 13 more mutations, all caught, each file restored
(SHA-256 checked after): the wording back to the question; the panel
always "then Free"; the panel ignoring a once-off; and for each tightened
assertion its guard list removed (the undefined case that used to pass):
the Memory Hub route (twice: `tier.guard` and the routes spec), the
template design page's `canActivate` and `canDeactivate`, vendor-space,
the SMS bundle callback, Browse, Nearby and `/credits`, plus `/credits`
given a role gate.

**Related specs, full suite, build and typechecks:** the related specs (10 files, 166
tests) pass; full suite (on mains power, the PC and screen kept awake) 396
files, 4,089 tests passed, 0 failures, 0 errors; `ng build eventgenie-front
--configuration development` clean (only NG02801); both typechecks clean.

## Open items / next

- Subscription's Monthly/Annual toggle (33px) and the SMS "Processing" dot
  (18px) are under 44px on touch (dev's, untouched here).
- The admin's `GET /api/tenants/:id` sends no `onceOff`, so the
  custom-tier panel can't name a once-off yet (a backend change).
- `/me`'s `onceOff.inForce` is false while a custom tier is current, so
  "the plan underneath" (Subscription and the panel) only names a once-off
  once the custom tier has ended; one bought during the custom tier that
  runs past its end isn't named beforehand. Naming it would mean reading
  the once-off's `endsAt` against the tier's end (a decision for Levy).
- `ADMIN_EMAIL` wasn't set in the real run's `.env`, so the admin copies of
  emails weren't exercised.
