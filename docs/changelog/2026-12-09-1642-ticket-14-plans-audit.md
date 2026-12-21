# Ticket 14, Plans and subscriptions: Round 0 (audit)

## Ticket and round

Ticket 14, Plans and subscriptions. Round 0: read-only audit and proposal.
No code, no migrations.

## Branch

`docs/ticket-14-plans-audit`, from `dev` (c2c0072). Only this file and its
index line in `STEERING.md` are changed.

## Status

Done (audit and proposal), not committed. Build rounds wait on the open
decisions below.

## Brief

As given (2026-12-09), in short: the business model now targets event
management teams. Ticket 14 is built additively (nothing about how the
system works changes), reuses what exists, and has one rule for many
cases. The build only provides settings; Levy makes every business
decision (numbers, which features each plan gets, prices) in the super
admin. The existing on/off feature settings stay exactly as they are; the
new settings are numbers beside them and start at values that change
nothing on release.

- Part A, seats and active events: `maxSeats` per plan (tenant admins and
  event admins plus pending team invitations; never super admins or the
  account's creator); adding or inviting at the limit is refused with the
  usual upgrade message. The active-event limit counts only published
  events that are not finished or cancelled (the existing finished status);
  drafts never count.
- Part B, lockout: whenever an organisation drops to a lower tier for any
  reason, every other team member is locked out (not removed, assignments
  kept) until reinstated up to the new seat limit. The creator is never
  locked out and reinstates the team. A locked member can't sign in and is
  told to ask their admin.
- Part C, invitation credits: the per-event guest limit stays, set to "no
  limit", unused; the 5,000-guest cap stays. New settings: email credits,
  SMS credits (the SMS allowance becomes the SMS share), reminder rounds and
  announcements per billing period. Credit use, free reminder rounds and
  announcements by email, no credits for ticket confirmations and account
  emails, refill on each billing date with no carry-over, bought credits
  that roll over and are used after plan credits, and "buy more credits"
  when out (adding guests never stops).
- Part D, Free plan and once-off subscriptions: a Free plan (R0) where every
  organisation starts; plans become Free, Spark, Celebrate, Elevate. Free is
  email only. 0 means none, empty means unlimited, across the new settings.
  Custom tiers get the new settings. Once-off subscriptions replace Event
  Passes (Subscriptions page, one-time payment, a tier's full limits for 30
  days, then Part B). Event Pass screens disappear for organisers; active
  passes work until their event ends. Migration: free organisers to Free,
  Ndofire Silent Moves to paid Spark with notice, confirmed by Levy before
  release.

## Decisions

All decided by Levy, 8 and 9 Dec 2026, as given in the brief:

- 2026-12-08/09 (Levy): Ticket 14 is additive: nothing about how the system
  works changes; reuse what exists; one rule for many cases.
- 2026-12-08/09 (Levy): The build only provides settings. Levy makes every
  business decision (numbers, which features each plan gets, prices) in the
  super admin.
- 2026-12-08/09 (Levy): The existing on/off feature settings stay exactly as
  they are and keep controlling feature access per plan; the new settings
  are numbers beside them.
- 2026-12-08/09 (Levy): New settings start at values that change nothing on
  release; no other defaults are proposed.
- 2026-12-08/09 (Levy): A seat is a tenant admin or event admin, plus
  pending invitations to join the team. Super admins never count, nor does
  the account's creator.
- 2026-12-08/09 (Levy): At the seat limit, adding or inviting a team member
  is refused with the upgrade message the other limits use.
- 2026-12-08/09 (Levy): The active-event limit counts only events that are
  published and not finished or cancelled, using the existing finished
  status. Drafts never count.
- 2026-12-08/09 (Levy): Whenever an organisation drops to a lower tier for
  any reason (plan lowered, once-off ends, custom tier changed), every other
  team member is locked out, not removed, keeping their event assignments,
  until reinstated up to the new seat limit.
- 2026-12-08/09 (Levy): The account's creator is never locked out; they
  reinstate the team, including when a once-off ends and no one made the
  change.
- 2026-12-08/09 (Levy): A locked member can't sign in and is told to ask
  their admin.
- 2026-12-08/09 (Levy): The per-event guest limit stays in place set to "no
  limit" and goes unused. The 5,000-guest safety cap stays.
- 2026-12-08/09 (Levy): New settings: email credits, SMS credits (the
  existing SMS allowance becomes the SMS share), reminder rounds per billing
  period, announcements per billing period.
- 2026-12-08/09 (Levy): One credit of its type is used by each invitation
  sent by email or SMS, each resend, each e-velope sent after an import or
  after "Respond on their behalf", and each email sent through public
  registration.
- 2026-12-08/09 (Levy): Reminder rounds and announcements sent by email are
  free up to the plan's numbers per billing period; sent by SMS they use SMS
  credits.
- 2026-12-08/09 (Levy): Ticket confirmations and account emails (receipts,
  password resets) never use credits.
- 2026-12-08/09 (Levy): Plan credits refill to the plan's amount on each
  billing date (counted from the subscription date), with no carry-over.
- 2026-12-08/09 (Levy): Bought credits (the existing SMS top-up as the
  model, plus an email equivalent) roll over until used, survive plan
  changes, and are used after plan credits.
- 2026-12-08/09 (Levy): Out of credits, sending stops with a "buy more
  credits" message; adding guests never does.
- 2026-12-08/09 (Levy): A Free plan (R0) is where every organisation
  starts: a subscription like any other, separate from the Free trial
  custom tier. The plans become Free, Spark, Celebrate and Elevate; the last
  three are paid.
- 2026-12-08/09 (Levy): Free is email only: 0 SMS credits, 0 reminder
  rounds, 0 announcements; Levy sets its other limits.
- 2026-12-08/09 (Levy): 0 always means "none" and empty means "unlimited",
  across all the new settings. At 0, the feature shows the upgrade message
  instead of failing.
- 2026-12-08/09 (Levy): Custom tiers work as today and get all the new
  settings.
- 2026-12-08/09 (Levy): Once-off subscriptions replace Event Passes: bought
  on the Subscriptions page as a one-time payment, each matched to a tier
  (Spark, Celebrate or Elevate), giving that tier's full limits (seats,
  active events, invitation credits, commission) for 30 days from the day of
  purchase. When it ends, the organisation drops back to its plan and Part B
  applies.
- 2026-12-08/09 (Levy): Reuse the existing Event Pass purchase and payment
  flow, moved onto the Subscriptions page. Event Pass screens disappear for
  organisers; the Event Pass settings table stays in place unused. Active
  Event Passes keep working until their event ends.
- 2026-12-08/09 (Levy): Migration: no organisation is paying yet. Today's
  free organisers move to Free; Ndofire Silent Moves moves to paid Spark
  with notice. Levy confirms the migration before release.

## Audit summary

### 1. Plan settings

**Where they live.**

- Standard tiers: `SubscriptionTierConfig`, one row per `SubscriptionTier`
  (`prisma/schema.prisma`, model at about line 2039).
- Custom tiers: `CustomTier` (about line 2133), the same columns, plus
  `name`, `description` and `isActive`. Its `ticketCommissionBps` is
  nullable, meaning "the base plan's rate".
- Numeric limits, all nullable: `maxEvents`, `maxGuestsPerEvent`,
  `maxSmsPerMonth`, `maxVendorSpaces`, `maxMemoryHubBytesPerEvent` (BigInt),
  `maxDocumentBytesPerEvent` (BigInt), `maxDocumentBytesPerFile`.
- On/off settings: `emailEnabled`, `smsEnabled`, `vendorMarketplace`,
  `memoryHubEnabled`, `dragDropBuilder` (not resolved anywhere),
  `guestExportEnabled`, `publicEventsEnabled`, `paidTicketingEnabled`,
  `customRsvpFieldsEnabled`, `vendorPriorityPlacement`, `qrCheckInEnabled`,
  `invitationDesignsEnabled`, `eventCalendarEnabled`.
- Others: `ticketCommissionBps` (0 to 1000, CHECK) and `isAvailable` (the
  standard tier only; Spark's row gates registration,
  `src/modules/auth/auth.service.ts:137`).
- `EventPassTierConfig` holds only `ticketCommissionBps` per pass tier.

**How 0 and empty are treated today.**

- Empty (null) means unlimited everywhere.
  `src/modules/subscription-tier-config/tier-limit-validation.util.ts` stores
  blank as null and accepts any whole number of 0 or more (except
  `maxDocumentBytesPerFile`, 1 to the ceiling).
- Every enforcement point uses `count >= limit`, so 0 already means "none"
  and refuses with the plan's upgrade wording:
  - events: `event-tier-enforcement.util.ts`, `assertWithinEventLimit`;
  - guests: `guest-tier-enforcement.util.ts`;
  - SMS: `sms-tier-enforcement.util.ts`;
  - vendor spaces: `vendor-tier-enforcement.util.ts`.
- One precedent to keep in mind: seeded Spark has `maxSmsPerMonth: null`
  (unlimited) with `smsEnabled: false`, so the switch, not the number, is
  what blocks SMS.

**Resolution: one place.**
`src/modules/subscription-tier-config/effective-plan.util.ts`.

- `PLAN_LIMIT_KEYS` and `PLAN_SWITCH_KEYS` list every setting. Custom tier
  validation (`custom-tier.service.ts`), `planValuesFromConfig`,
  `planValuesFromCustomTier` and `mostGenerousPlanValues` all iterate these
  keys, so a new numeric key added there reaches standard tiers, custom
  tiers, grants and passes in one change.
- `resolvePlanIdentity` (pure): a custom tier while assigned and before
  `customTierEndsAt`; otherwise `resolveEffectiveTier` (billing state).
- `resolveTenantPlan`: tenant-scoped checks (event limit, vendors, events
  calendar, `/me`).
- `resolveEventPlan`: event-scoped checks.
  - A standard tier with only an active Event Pass keeps the old whole-tier
    rule (`resolveEventEntitlement`).
  - A custom tier or a granted event (`EventGrant`) merges per setting,
    "most generous wins".
  - Commission is the lowest rate among the plans that apply.
- A standard tier with no row falls back to: limits unlimited, switches off,
  and the capabilities to their old in-code rule
  (`tier-capabilities.util.ts`, `DEFAULT_WITHOUT_CONFIG`, keyed on `'SPARK'`).

**Super admin editing and audit.**

- Standard tiers: `subscription-tier-config.router.ts` (SUPER_ADMIN only),
  `PUT /:tier` and `PUT /:tier/availability`.
  `subscription-tier-config.service.ts` validates the input and writes
  `AdminAuditEntry` rows `TIER_CONFIG_UPDATED` (before/after),
  `TICKET_COMMISSION_CHANGED` and `TIER_AVAILABILITY_CHANGED`.
- Custom tiers: `custom-tier.router.ts` and `custom-tier.service.ts`
  (create, update, assign, unassign, each audited).
- Event Pass tiers: `/api/admin/event-pass-tiers`.

**Sent to the frontend.**

- `GET /api/tenants/me` carries `planSettings`
  (`plan-settings.util.ts` `planSettingsFromValues`, from
  `tenant.service.ts:108`). It drops settings whose feature flag is off.
- An event's own plan view comes from `event-plan-view.util.ts` and the
  guest limit from `resolveGuestLimit`.
- Refusal wording: `tier-refusal-wording.util.ts`.
  - With `payments` off, the free-trial wording is used.
  - On a custom tier, the plan's own name is used.
  - `DISPLAY_NAMES` turns codes into names (SPARK becomes Spark).

### 2. Limits

**Event limit (`maxEvents`).**

- `assertWithinEventLimit` (`event-tier-enforcement.util.ts`) counts
  `eventRepository.countActive` (`src/modules/event/event.repository.ts:148`):
  every non-archived event with no Event Pass and no grant.
- So today "active" means not archived. Drafts, completed and cancelled
  events all count.
- It runs at create (`event.service.ts:340/354`), wizard materialize
  (`event-draft.service.ts:253/270`) and duplicate
  (`event-duplicate.service.ts:310/430`), under a per-tenant advisory lock
  (`lockEventCreation`), and at restore (`assertEventRestorable`).
- It is not checked at publish (`event.service.ts` about line 546).
- Refusal: 403 `EVENT_LIMIT_REACHED`.
- "Finished" is derived, never stored: `resolveEffectiveStatus` /
  `eventFinishesAt` (`src/modules/event/event-status.util.ts`). A PUBLISHED
  event whose last day's end (or the end of that day, UTC) has passed is
  COMPLETED. A published event with no days never finishes. CANCELLED is
  stored.

**Per-event guest limit (`maxGuestsPerEvent`).**

- `resolveGuestLimit` and `assertGuestsCreatable`
  (`guest-tier-enforcement.util.ts`): the event's plan (pass left out),
  raised by an active pass's own `EVENT_PASS_GUEST_CAP` (50/150/300).
- It counts guests on the event under the event's row lock.
- It is called by manual add, import and public registration.
- After it, `assertWithinGuestCeiling` (`src/modules/guest/guest-ceiling.util.ts`,
  `MAX_GUESTS_PER_EVENT = 5000`, plus-ones included) always applies.

### 3. Team

**Roles.** `PlatformRole`: SUPER_ADMIN (no tenant), TENANT_ADMIN,
EVENT_ADMIN, EVENT_VENDOR. An EVENT_ADMIN may be locked to assigned events
(`EventAssignment`; none means every event).

**Adding members.**

- By team invitation: `TeamInvite`, `src/modules/user/user-invite.service.ts`.
  - Invitable roles: TENANT_ADMIN and EVENT_ADMIN.
  - "Open" means not accepted and not revoked. Expiry is not filtered in
    `findOpenForTenant`.
  - A partial unique index allows one open invitation per tenant and email.
  - Accepting creates the User and the assignments in one transaction.
- Directly by `POST /api/users` (`user.service.ts` `create`).
- Both are behind the `teamMembers` flag (`user.router.ts`).

**Locked or suspended state.**

- No "locked" state exists. "Suspend" (`user.service.ts` `archive`) sets
  `isArchived: true, isActive: false`, disables the Firebase account and
  revokes refresh and device tokens (`firebase-account-status.util.ts`).
- `reactivate` reverses it.
- Rules: a member can't suspend themselves, and the tenant keeps one active
  TENANT_ADMIN, checked under `withTenantTeamLock` (a Tenant row lock).
- The team view shows `status: 'SUSPENDED' | 'ACTIVE'`.
- Tenant-wide suspension (`tenant.service.ts` `suspend`/`reactivate`) sets
  every user archived, and reactivation un-archives every archived user of
  the tenant, including members suspended one by one.

**What signing in checks.**

- `src/shared/middleware/auth.middleware.ts`, on every request: Firebase
  token with `checkRevoked`, the session JWT, the User row, then
  `isActive && !isArchived` (otherwise 403 "Account is inactive or has been
  archived"), then Terms.
- `auth.service.ts` makes the same check at `requestOtp`, `verifyOtp`,
  session exchange (about line 302), device sign-in (about line 405) and
  forgot-password.
- A disabled Firebase account surfaces as `auth/user-disabled` before the
  backend can give its own message.

**Is the creator stored?** No.

- `registerTenantAndAdmin` (`src/modules/auth/auth.repository.ts:41`) creates
  the Tenant (`email` = the signup email, unique) and its first TENANT_ADMIN
  with that same email in one transaction.
- `User.email` is never updated after creation (only username and role are
  written), so "the TENANT_ADMIN whose email equals `Tenant.email`" finds
  the creator for self-registered tenants.
- Seed tenants and tenants whose first user was added by a super admin may
  have no such user.

**Proposal (additive).**

- A nullable `Tenant.creatorUserId` (FK to User, unique), set by
  `registerTenantAndAdmin`.
- Backfilled in its migration as the tenant user whose email equals
  `Tenant.email`, else the earliest-created TENANT_ADMIN, else null.
- The super admin can set or change it (audited) for tenants left null.
- The internal tenant stays null.

### 4. Billing

**Where things are.** `src/modules/subscription/`:

- `subscription.service.ts`: subscribe, change tier, cancel, verify,
  webhooks;
- `effective-tier.util.ts`;
- `subscription-state.util.ts`;
- `subscription-sync.service.ts`;
- `subscription-plans.config.ts`.

**Plans and prices.**

- Paystack Plans exist only for Celebrate and Elevate (Monthly and Annual),
  created once by `prisma/create-subscription-plans.ts` and referenced
  through `PAYSTACK_PLAN_*` environment variables.
- Prices are constants: `SUBSCRIPTION_PRICES_CENTS`, with SPARK at 0.
  Every charge's amount is checked against them.

**Billing dates.**

- `Tenant.subscriptionCurrentPeriodEnd` comes from Paystack's
  `next_payment_date`; it is never computed.
- Renewals arrive as webhooks (`charge.success`, `invoice.update`,
  `invoice.payment_failed`).
- An hourly maintenance job (`payment-maintenance.service.ts`, started by
  `server.ts`) sweeps stale checkouts, syncs flagged tenants and settles
  ended plans (`settleEnded`). A daily run reconciles and syncs.

**Upgrades** (`changeTier`): disable the old Paystack subscription, then
create a new one on the current card (immediate).

**Downgrades and cancellations.**

- Both disable the subscription at Paystack and set
  `subscriptionCancelAtPeriodEnd`.
- `subscriptionPendingTierAfterPeriodEnd` is display only. At period end the
  tenant falls to SPARK, and `settleOnSpark` clears the fields with a
  `SUBSCRIPTION_SYNC_CORRECTED` ledger row.

**Failed renewals.**

- `subscriptionGraceStartedAt` gives 5 days of unchanged access, then SPARK.
- A hard stop applies when the period end is more than 5 days past with no
  renewal (unless `subscriptionNeedsSync`).
- All of it is derived at read time in `resolveEffectiveTier`.

**Refunds and reversals.** `payment-adjustment.service.ts` takes a
subscription back to SPARK.

**Free trial.**

- The custom tier `custom_free_trial` ("Free trial", seeded with
  Celebrate's values by `20261118090000_custom_tiers`).
- Assigned by the super admin with an optional end date. A 7-day "ending"
  email is sent (`custom-tier-ending.service.ts`).
- After the end, the tenant is on its billing tier.
- Subscribing takes a tenant off its custom tier.

**SPARK as "free" in code.** About 30 non-test places hard-code SPARK as the
free, lowest, no-subscription tier:

- `effective-tier.util.ts` (5);
- `subscription-state.util.ts` (4);
- `subscription.service.ts` (5);
- `subscription.repository.ts` (4);
- `subscription-sync.service.ts` (2);
- `payment-adjustment.service.ts` (2);
- `custom-tier.repository.ts:93`;
- `auth.repository.ts:50` and `auth.service.ts:137`;
- `tier-capabilities.util.ts` (4);
- `event-grant.service.ts:73`;
- `ticket-sales/ticket-commission-public.ts:26`;
- `TIER_RANK` twice, `TIER_LABEL` twice, `isPaidTier` and
  `PaidSubscriptionTier`.

### 5. SMS and email

**The SMS allowance.**

- `maxSmsPerMonth`, behind `smsEnabled` and the `sms` flag. It is a
  tenant-wide pool that resets each calendar month, using the server's
  `new Date(y, m, 1)` (server time zone), not the billing date.
- `smsSendLogRepository.countForTenantThisMonth` counts SMS parts
  (`SmsSendLog.parts`, source QUOTA) plus queued texts (`EmailSendItem`,
  channel SMS, QUEUED or SENDING), at one part each.
- The check is `assertSmsSendable`
  (`subscription-tier-config/sms-tier-enforcement.util.ts`). It is
  all-or-nothing per batch and takes no lock.

**The top-up.**

- `EventSmsBundlePurchase` is per event and can only be bought while the
  event has an active Event Pass (`event-pass.service.ts`,
  `purchaseSmsBundle`).
- Price: `SMS_BUNDLE_UNIT_PRICE_CENTS = 222` per text, 1 to 5,000.
- It never resets. The balance is PAID purchases minus BUNDLE-source parts
  and queued texts.
- An event with an active pass draws only from its bundle and never from
  the monthly pool ("never pooled").

**Where each message is sent.**

- Invitations (bulk), resends and reminders go through
  `src/modules/invite/invite-dispatch.service.ts` (`sendBulk`, `resend`,
  `remindBulk`) into the queue (`email-send.service.ts`, `enqueueLocked`;
  worker `email-send.worker.ts`).
  - Each press is one `EmailSend` (kind INVITATION or REMINDER) with one
    `EmailSendItem` per email or text.
- Scheduled reminders: `reminder-schedule.worker.ts` calls `enqueueLocked`.
  Each fire is one REMINDER `EmailSend`.
- There is no backend send after an import or an organiser-recorded reply.
  Those e-velopes go through `POST /api/events/:eventId/invites/send` and
  `/:id/resend`, so they share the same single choke point.
- Announcements: `announcement.service.ts`, then
  `inviteDispatchService.sendGuestMessages`. They are email only and sent in
  the request. One `Announcement` row is written per send, with one
  `AnnouncementDelivery` per guest.
- Cancellation email: the same path, kind CANCELLATION, never limited.
- Public registration: `event-public.service.ts`, then
  `sendRegistrationEmail` (REGISTRATION and REGISTRATION_RESEND), sent in
  the request. Approval (`registration-approval.service.ts`) sends the same
  email or the declined email.
- Team invitations: `user-invite.service.ts` `sendInviteEmail`.
- Ticket emails, OTPs, password resets and receipts have their own paths.

**Is email counted today?** Only as safety limits, per event.

- `EventEmailClaim` (`src/modules/invite/event-email-limit.util.ts`):
  invitation and reminder emails claimed before sending, with a rolling
  24-hour limit of 2,000 per event, under the event's lock.
- Announcements: 5 per event in a rolling 24 hours.
- Registration: per address and per event elsewhere.
- No tenant-wide or billing-period email count exists.
- `InviteReminderLog` records each reminder attempt.

### 6. Event Passes

**What they are.**

- `EventPass` is one per event (`@unique eventId`), with `passTier` SMALL,
  STANDARD or LARGE.
- `EventPassPurchase` is one row per attempt: PENDING, then PAID, FAILED,
  REFUNDED, REVERSED or UNDER_REVIEW, with references prefixed `pass_`.
- Prices are constants (`event-pass-plans.config.ts`:
  R399/R799/R1,299).
- Upgrades pay the difference.

**Purchase flow.**

- `event-pass.service.ts` `purchasePass`, then Paystack
  `initializeTransaction` (card and EFT).
- Confirmed by the webhook (`payment-webhook.service.ts:95`, by reference),
  the verify/reconcile route and the hourly stale sweep.
- Refunds and reversals: `payment-adjustment.service.ts`.
- Ledger entries: `EVENT_PASS_PURCHASE_*`.
- Routes: `/api/events/:eventId/pass` (behind `payments`; SMS bundle also
  behind `sms`) and `/api/event-passes/signal`.

**What a pass unlocks.**

- `EVENT_PASS_GRANTED_TIER` maps Small and Standard to Celebrate and Large
  to Elevate, for that event only (`resolveEventPlan`).
- Its own guest cap.
- Its own commission (`EventPassTierConfig`).
- An event with a pass is not counted towards `maxEvents`.
- It never unlocks the events calendar.

**How it ends.** Derived: 30 days after the event's last day
(`event-entitlement.util.ts`, `resolveEventPassExpiry`). A pass on an event
with no days never expires.

**Fit with once-off subscriptions.** `EventPassPurchase.eventId` is
required, so the table can't hold a tenant-level purchase without changing
an existing column. The flow (claim, ledger, initialize, webhook, sweep,
reconcile, adjustment) is the part to reuse.

### 7. The plan enum (adding FREE)

**Postgres.**

- `ALTER TYPE "SubscriptionTier" ADD VALUE 'FREE'` must be committed before
  any statement uses it. `prisma migrate deploy` runs each migration as one
  transaction, so this needs two migrations: the enum value first, then the
  rows and data that use it.
- Columns typed `SubscriptionTier` that pick up the value:
  - `Tenant.subscriptionTier` (default SPARK);
  - `subscriptionPendingTier`;
  - `subscriptionPendingTierAfterPeriodEnd`;
  - `SubscriptionTierConfig.tier`;
  - `EventGrant.grantedTier`.

**Code.**

- Every `Record<SubscriptionTier, …>` fails to compile until FREE is added:
  - `TIER_RANK` (twice);
  - `TIER_LABEL` (`subscription.service.ts` and
    `payment-ledger/billing-history-presenter.util.ts`);
  - `SUBSCRIPTION_PRICES_CENTS` (also `subscription.types.ts`
    `prices`).
- Other places, untyped, that need updating:
  - `DISPLAY_NAMES` and its `TIER_CODE` regex (`FREE` as a whole
    upper-case word);
  - `DEFAULT_WITHOUT_CONFIG`;
  - `STANDARD_TIERS` in grants;
  - `PLAN_ORDER` in the public commission list;
  - `EVENT_PASS_GRANTED_TIER` (unchanged).
- The roughly 30 SPARK-as-free places in section 4 must move to FREE.
- Spark becoming paid also needs:
  - `isPaidTier`, `PaidSubscriptionTier` and `PLAN_ENV_VAR` gain SPARK;
  - Spark Paystack Plans, created by the script, with env vars;
  - Spark prices in `SUBSCRIPTION_PRICES_CENTS`;
  - `parsePlanChoice` accepting SPARK.

**Seeds.** `prisma/seed.ts` `TIER_CONFIGS` needs a FREE row.

**Tests.** 42 test files mention SPARK, most of them as "the free or lowest
tier" (for example `tests/admin-console/admin-console.test.ts`). Tests that
expect the fallback to SPARK must expect FREE.

**Frontend.** Not audited in this round (backend only). It must add FREE to
its `SubscriptionTier` type, its plan names and its pricing and plan cards.
It must also stop treating Spark as the free tier.

## Proposal

Every new numeric setting goes on both `SubscriptionTierConfig` and
`CustomTier` as a nullable Int (null means unlimited, 0 means none), is
added to `PLAN_LIMIT_KEYS` with a label in `TIER_LIMIT_LABELS`, and is
released as null (unlimited). Nothing changes on release. Names below are
proposals.

### Part A: seats and active events

**Reuses.**

- `PLAN_LIMIT_KEYS` and `normalizeTierLimits`.
- `resolveTenantPlan`.
- `tierRefusalMessage` and `launchLimitMessage` (the upgrade wording).
- `withTenantTeamLock`.
- `resolveEffectiveStatus` and `eventFinishesAt`.
- `lockEventCreation`.
- `EVENT_LIMIT_REACHED`.

**Adds (additive only).**

- `maxSeats` on both plan tables.
- A seat count: TENANT_ADMIN and EVENT_ADMIN users of the tenant that are
  active (not suspended, not locked), excluding the creator, plus open team
  invitations.
- `assertWithinSeatLimit`, under the team lock, at:
  - invitation create;
  - direct create (`POST /api/users`);
  - reactivate;
  - a role change that turns a non-seat into a seat;
  - reinstate.
- 403 with a new code, `SEAT_LIMIT_REACHED`.
- A new `countActive` rule: non-archived, PUBLISHED, not finished. Today's
  pass and grant exclusions stay.
- The check also runs at publish, under the same lock.

**Risks.**

- Publish has never had a plan check: an organiser at the limit now sees the
  refusal at publish, not create (open decision 3).
- "Not finished" is derived from EventDays, so the count is a small
  in-code filter or a join, not a plain `count`.
- Open invitations count, which can block reinstatement after a drop.

### Part B: lockout

**Reuses.**

- The User status checks in `auth.middleware.ts` and `auth.service.ts`.
- `revokeRefreshTokens` and device-token revocation.
- `withTenantTeamLock`.
- The hourly maintenance job.
- The settle paths: `settleWithin`, custom tier assign, unassign and
  update, `payment-adjustment`.
- `resolvePlanIdentity`.

**Adds (additive only).**

- `User.lockedAt` (DateTime?) and `lockedReason` (String?), kept separate
  from suspension. Locking does not disable Firebase, so the backend can
  answer with its own message: a 403 with code `SEAT_LOCKED` and "ask your
  admin" wording at requestOtp, verifyOtp, session exchange, device sign-in
  and in the middleware.
- Assignments are untouched.
- `Tenant.creatorUserId` (section 3). The creator is never locked.
- A drop is detected by comparing the tenant's resolved seat limit with a
  stored snapshot (`Tenant.seatLimitSnapshot`, null meaning unlimited).
- The comparison runs:
  - hourly, which covers drops nobody caused (period end, grace lapse,
    once-off end, custom tier end date);
  - inline in the paths that cause a drop.
- On a drop, every seat member except the creator is locked in one
  transaction under the team lock, audited, and the creator is emailed.
- `POST /api/users/:id/reinstate` (creator, and the tenant admins the
  creator reinstates), checked against `maxSeats`.
- Tenant reactivation must not clear `lockedAt`.

**Risks.**

- Drops are derived at read time, so up to an hour can pass between a drop
  and the lockout unless sign-in also checks the snapshot (proposed: check
  at requestOtp and session exchange too).
- Tenant-wide reactivation today wakes every archived user; it must leave
  locked ones locked.
- What counts as "lower" for custom tiers (open decision 6).
- Lowering a standard tier's `maxSeats` in the super admin would lock every
  team on that tier (open decision 7).

### Part C: invitation credits

**Reuses.**

- The send choke points: `enqueueLocked` (invitations, resends, reminders,
  manual and scheduled), `sendRegistrationEmail`, `sendGuestMessages`.
- `assertSmsSendable` (SMS) and `maxSmsPerMonth`, which becomes the SMS
  share.
- `EventEmailClaim` and the 2,000-a-day and 5-a-day limits, which stay as
  safety limits.
- `EventSmsBundlePurchase` and its purchase, webhook, sweep, reconcile and
  adjustment flow (the model for bought credits).
- `subscriptionCurrentPeriodEnd`.
- The "sum at read time" convention.

**Adds (additive only).**

- New plan settings: `maxEmailCreditsPerPeriod`,
  `maxReminderRoundsPerPeriod` and `maxAnnouncementsPerPeriod`.
  `maxSmsPerMonth` is kept and relabelled "SMS credits per period", so
  existing values carry over.
- `Tenant.creditPeriodAnchorAt`, set at:
  - signup;
  - first subscription charge;
  - custom tier assignment;
  - once-off purchase;
  - backfilled to `createdAt`.
- A pure `resolveCreditPeriod(anchor, now)`.
- An append-only `MessageCreditUse` table: tenant, event, channel,
  plan-or-bought, kind (invitation, resend, registration, reminder,
  announcement), count, send item, time. It is claimed before sending under
  a tenant-level advisory lock; plan credits are used first, then bought.
- A tenant-level `TenantCreditPurchase` (EMAIL or SMS, count, `crd_`
  references), modelled on the SMS bundle, with handlers in the webhook,
  sweep and adjustment.
- Reminder rounds counted from REMINDER `EmailSend` rows per period;
  announcements from ANNOUNCEMENT rows per period.
- A "buy more credits" refusal (403, `CREDITS_EXHAUSTED`).
- Guests are never refused on credits.

**Risks.**

- The SMS pool changes from calendar month to billing period.
- An event with an active pass still draws SMS from its own bundle until the
  pass ends.
- Registration emails are sent in the request: out of credits, the
  registrant is saved but gets no email (open decision 11).
- Credit claims need a tenant-wide lock; today's locks are per event.
- `maxGuestsPerEvent` must be set to null as a data step at release, which
  raises every plan's per-event limit to unlimited (the 5,000 cap stays).

### Part D: Free plan and once-off subscriptions

**Reuses.**

- The SubscriptionTier enum and config rows.
- `resolvePlanIdentity`.
- `resolveEffectiveTier`.
- The Event Pass purchase flow (claim, `initializeTransaction`, webhook by
  reference prefix, sweep, reconcile, adjustment, ledger).
- `tierRefusalMessage`.
- The settle job.

**Adds (additive only).**

- The FREE enum value (its own migration).
- A FREE `SubscriptionTierConfig` row copying Spark's current values, so a
  tenant moved to Free sees no change.
- FREE becomes the fallback in every SPARK-as-free place.
- New registrations go on FREE; the availability check reads FREE.
- SPARK becomes paid:
  - `isPaidTier`;
  - Paystack plans and env vars;
  - prices.
- A `OnceOffSubscription` purchase table: tenant, tier, amount, `once_`
  reference, status, `startsAt`/`endsAt` = purchase + 30 days, using the
  Event Pass flow's code.
- In `resolvePlanIdentity`, an active once-off counts as the plan when it
  outranks the billing tier (open decision 13). Its end is a drop (Part B)
  caught by the hourly job.
- Event Pass purchase and upgrade routes refuse new purchases for
  organisers. Read routes and existing passes keep working until their
  events end. `EventPassTierConfig` is left unused.
- A one-off data script for the release migration, which Levy confirms.

**Risks.**

- About 30 SPARK-as-free code paths and about 42 test files.
- A two-step enum migration.
- Spark Paystack plans must exist in test and live before Spark can be sold.
- A lapsed paid tenant falls to FREE: today's Spark settings, then Levy's
  Free settings.
- `DISPLAY_NAMES` matching the upper-case word "FREE" in refusal messages.
- Grants: whether FREE can be a granted tier.

### Proposed backend rounds

Each round is behind what exists, keeps the full suite green, and changes
nothing visible until Levy sets the numbers.

1. **Round 1, settings only.**
   - The new nullable columns on both plan tables: `maxSeats`,
     `maxEmailCreditsPerPeriod`, `maxReminderRoundsPerPeriod`,
     `maxAnnouncementsPerPeriod`.
   - `PLAN_LIMIT_KEYS`, labels, validation, audit and `planSettings`.
   - `Tenant.creatorUserId`, with its backfill and its setting at signup.
   - `Tenant.creditPeriodAnchorAt`, backfilled.
   - No enforcement.
2. **Round 2, Free plan.**
   - The FREE enum migration, then the FREE config row (Spark's values).
   - The SPARK-as-free code moved to FREE; signup on FREE.
   - Spark made sellable: config, Paystack plan script, env vars, prices.
   - Tests updated.
   - No tenant data moved.
3. **Round 3, Part A.** The seat count and limit at every entry point; the
   new active-event count and the check at publish.
4. **Round 4, Part B.**
   - Lock state and sign-in message.
   - Creator rule and reinstate.
   - Drop detection: inline and hourly.
   - Tenant reactivation that respects locks.
5. **Round 5, Part C plan credits.**
   - Credit period.
   - `MessageCreditUse` claims at the send choke points (email and SMS
     share).
   - Registration emails.
6. **Round 6, Part C rounds and announcements.** Reminder rounds and
   announcements per period (email free up to the number; SMS reminders on
   SMS credits).
7. **Round 7, Part C bought credits.** `TenantCreditPurchase` for email and
   SMS, with its purchase, webhook, sweep, reconcile and refund paths.
8. **Round 8, Part D once-off subscriptions.** Purchase on Subscriptions;
   plan identity; end as a drop; Event Pass purchases closed to organisers.
9. **Round 9, release migration (data).** Free organisers to FREE, Ndofire
   Silent Moves to Spark, `maxGuestsPerEvent` to null; run only after Levy
   confirms.

Frontend rounds follow each backend round.

## Changes

None to code or migrations. This changelog and its `STEERING.md` index line
only.

## Tests

None run. This is a read-only audit with no code changed.

## Open items / next

Decisions still needed from Levy:

1. **Spark as "free" in the code.** Confirm FREE replaces SPARK as the
   fallback everywhere (lapsed, cancelled, refunded, custom tier ended), and
   that the FREE row starts as a copy of Spark's current settings so the
   move changes nothing.
2. **Seats.**
   - Do suspended members count as seats? Proposed: no, with reactivating
     checked against the limit.
   - Do expired (never accepted, not revoked) invitations count? Proposed:
     no.
   - Is EVENT_VENDOR never a seat?
3. **Active-event limit, where it is checked.** Drafts no longer count, so
   the refusal moves to publish. Should creating a draft at the limit still
   be refused? Proposed: check at publish only, keeping today's code
   `EVENT_LIMIT_REACHED`. Do events with an Event Pass or a grant stay
   uncounted? Proposed: yes.
4. **Lockout when the team still fits.** "Every other team member is locked
   out" on a drop: even when the team fits the new seat limit? Proposed:
   lock only when the active seats exceed the new limit. Otherwise, as
   written, lock everyone else.
5. **Pending invitations on a drop.** Revoke them, keep them counting, or
   leave them to the creator?
6. **What "drops to a lower tier" means.** For custom tiers and once-offs,
   should it be judged by the seat limit going down (one rule for every
   case)?
7. **Super admin edits.** If Levy lowers `maxSeats` on a standard or custom
   tier, does that lock out every team on it?
8. **The creator.**
   - May another tenant admin suspend or demote the creator?
   - What happens for tenants with no identifiable creator (seed, or set up
     by a super admin)? Proposed: Levy sets it in the super admin.
9. **Billing period for annual plans, Free and custom tiers.**
   - Annual plans: credits refill monthly on the subscription's
     day-of-month, or once a year?
   - Free and custom tiers have no Paystack date: anchor on signup or
     assignment date?
   - An upgrade mid-period: refill at once to the new plan's amount, or at
     the next billing date?
10. **What a credit is.**
    - Does a failed or skipped send give its credit back?
    - Is one SMS credit one text, or one SMS part (SMSPortal bills parts)?
11. **Registration and other emails.**
    - Out of email credits at public registration: save the registrant
      without an email, or refuse the registration?
    - Do the declined-registration email, the cancellation email and team
      invitations use credits? Proposed: no; they are treated as account or
      system emails.
12. **Reminder rounds.**
    - Is a round one press of Remind (or one scheduled reminder firing),
      however many guests?
    - Does an SMS-only round use a round as well as SMS credits?
    - Announcements are email-only today; announcements by SMS would be a
      new feature. Confirm it is out of scope.
13. **Once-off subscriptions.**
    - Can one be bought when the plan already gives an equal or higher tier,
      or on a custom tier?
    - Does a once-off count as the plan, or merge "most generous wins" as
      custom tiers and passes do?
    - Can a second once-off extend or stack?
    - What are their prices? Constants like today's, or super admin
      settings?
14. **Prices as settings.** Subscription prices must match the Paystack
    Plans, so they can't be free-form settings. Keep prices as constants,
    with Levy giving the numbers? That covers Spark monthly and annual,
    once-off per tier, and the price per email and SMS credit.
15. **The existing per-event SMS bundles.** Proposed: they keep working for
    events with an active pass, and new bundle purchases close with Event
    Pass purchases.
16. **Ndofire Silent Moves to paid Spark.** They must pay through Paystack
    to be on a paid tier. Should they subscribe themselves after notice,
    stay on a custom tier until then, or something else? And what notice
    period?
17. **`maxGuestsPerEvent` to "no limit".** Set by the release migration, or
    by Levy in the super admin?

Answered by Levy on 9 Dec: see `2026-12-09-1709-ticket-14-round-1.md`, Decisions.
