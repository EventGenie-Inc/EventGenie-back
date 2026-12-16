# Ticket 14, Plans and subscriptions: Round 6 (frontend)

## Ticket and round

Ticket 14, Plans and subscriptions. Round 6 frontend: reminder rounds,
announcements, skipped registration emails, and the plan screens cleaned
up. The frontend half of:

- `2026-12-16-1725-ticket-14-round-6-reminders-announcements.md`;
- `2026-12-16-1602-ticket-14-round-5b-skipped-emails.md`;
- the open items of `2026-12-16-1659-ticket-14-round-5-credits-frontend.md`.

Backend dev at 0701891 has Round 6 merged.

## Branch

`feat/ticket-14-round-6-frontend` (evelope-front), from `origin/dev` at
47c2c79 (up to date), worked in the worktree `eventgenie-front/tmp/r6`.
Nothing committed.

## Status

Done, not committed. About 60 new tests; 22 revert-and-fail mutations,
all caught; the build and the spec typecheck are clean; the browser check
at 360px, 390px and 1280px is done. Full suite on mains power: 3,296
passed, 0 failed (322 files). Nothing committed.

## Brief

As given (2026-12-16). Work only in `evelope-front`, apart from the backend
docs sync at the end. Read the backend Round 5b and Round 6 changelogs and
the Round 5 frontend open items first. Audit the reminder, schedule,
announcement, approval and plan screens. Stop and report if anything
doesn't fit.

1. **Balance.** Subscriptions and the credits indicator add reminder
   rounds and announcements: allowance, used, remaining, bought, refill
   date, "Unlimited".
2. **Reminders.**
   - Before a manual reminder, quote with `action: 'REMIND'` and show
     "This uses 1 reminder round (N left)", plus SMS credits for any texts.
     Texts only, or nobody to remind: no round.
   - A plan with 0 rounds can't schedule: show the upgrade message and
     disable scheduling rather than let it fail.
   - The schedule list shows the `NO_REMINDER_ROUNDS` and
     `REMINDER_ROUNDS_NOT_IN_PLAN` skips in plain words, with "Buy more
     credits" or "See plans".
3. **Announcements.** Before sending, `POST
   /api/events/:eventId/announcements/credit-quote` with the preview body;
   show "This uses 1 announcement (N left)".
4. **Refusals.** The one place that handles credit refusals reads each
   shortage's `type` (`EMAIL`, `SMS`, `REMINDER_ROUND`, `ANNOUNCEMENT`).
   Rounds and announcements say "this needs 1 reminder round" or "1
   announcement", without "send to fewer guests". No more "a month left"
   SMS wording.
5. **Skipped registration emails.**
   - Where `registrationEmailsSkipped` is above 0: "N registration emails
     weren't sent because you ran out of email credits", linking to the
     events that have them.
   - On the event, list `GET .../registration-emails/skipped`; guests with
     no email are shown but can't be selected.
   - Quote, then `POST .../send-skipped` for all or the selected guests.
   - A retry for the guests in `failed`; 409 `EVENT_CANCELLED` and
     `EVENT_FINISHED`; 422 for too many or invalid.
6. **Approvals out of email credits** go through with a warning
   ("Approved. Their email will be sent when you have credits"), never
   blocked.
7. **Remove "Max guests / event"** ("Guests per event", "up to N guests")
   from both super admin tier editors, the plan summary, the Subscriptions
   plan cards, the public pricing page, the Event Pass panel and the pass
   purchase cards. Neither shown nor sent by the editors. The 5,000 safety
   cap stays.
8. **The Event Pass panel's SMS line** no longer says "monthly allowance".
   Tier editor hints for reminder rounds and announcements: "Applied per
   billing period. Empty means unlimited; 0 means none."

Rules: existing components and the shared wording; 44px tap targets and
visible focus; 360px, 390px and 1280px with no sideways scrolling and no
console errors.

Tests: revert-and-fail for each item; the full suite with 0 failures, on
mains power with the PC and screen awake; the build and the spec typecheck
clean.

Backend sync: `docs/ticket-14-round-6-frontend` from an up-to-date backend
dev, in a worktree under `EventGenie-back/.claude/worktrees/`; this
changelog and its STEERING index line; cmp and SHA-256 in both repos. Don't
commit.

## Audit summary

Read on `origin/dev` at 47c2c79, against backend dev at 0701891. Three
things didn't fit; I stopped and asked before building them.

- **No route names the events that owe skipped emails.** `GET
  /api/credits` gives one count for the organisation
  (`registrationEmailsSkipped`); the list is per event. Nothing maps the
  count to events.
- **The pass purchase screen chose a pass by guest count.** It fetched the
  guest list and preselected the smallest pass whose "up to N guests" fit.
  With the caps gone, nothing is left to choose by. Small and Standard
  then differ only by price (flagged for Round 8).
- **The custom plan request form asked "Guests per event, roughly"**
  (`expectedGuests`, optional in the backend). Not on the brief's list.

Checked in the backend and fine:

- an approval out of credits is saved with a shortfall
  (`chargeRegistration` → `createShortfall`), so item 6 is a wording
  change;
- `GET /api/credits` is open to event admins (`requireEventAdmin`);
- a tier `PUT` leaves omitted fields unchanged, so not sending
  `maxGuestsPerEvent` keeps the stored value;
- pass guest caps are information only (the limit is null since Round 5).

"A month left" was the backend's wording; the frontend had none. It did
have "your monthly SMS allowance" in three places (the reminder confirm,
the Event Pass panel and the SMS bundle purchase), now gone.

## Decisions

**Levy, 16 Dec, in reply to the stop and report:**

- **Skipped emails, which events:** probe the organisation's public events
  (only public events take registrations). Subscriptions asks each one's
  skipped list, only while the count is above 0, and links those with
  guests owed.
- **Pass purchase:** drop the guest question and the preselection. The
  question reads "Choose a pass" and nothing is preselected.
- **Custom plan request:** remove the "Guests per event, roughly" field.

**Choices made in the round:**

- **Refusals stay in `creditRefusal(err)`** (`core/models/credits.model.ts`).
  Each shortage gets a `type` (from `channel` when missing); unknown types
  are dropped. `missingLine` words them:
  - per sending (rounds, announcements): "This needs 1 reminder round, and
    you have none left." (or "your plan includes none");
  - per guest (email, SMS): "Missing: X and Y.", as in Round 5.
- **"See plans" names the right feature**: `planFeatureFor(types)` gives
  "Reminder rounds", "Announcements" or "Invitation credits", used by the
  send-blocked dialog, the quote note and the new `CreditRefusalActions`
  (the announcement composer's banner).
- **The quotes** reuse `CreditQuoteNote` inside the confirm, as in Round 5:
  "Checking your credits…", then the line; the confirm button is off while
  it loads and when it doesn't fit.
  - Reminder: "This uses 1 reminder round (4 left) and 2 SMS credits (10
    left)." An unlimited type has no count; an active pass's texts read as
    the event's texts. No round when `reminderRound.needed` is 0.
  - Announcement: "This uses 1 announcement (4 left)."
  - Skipped emails: the email line of the invitation quote.
- **No rounds in the plan** (`planAllowance` 0 and none bought, from the
  balance): Scheduled reminders shows "Your plan doesn't include reminder
  rounds, so reminders can't be scheduled." with "See plans", and the
  presets and Custom are off and described by it. A 403 from scheduling
  is shown the same way.
- **"You can schedule N more"** is hidden while the plan has no rounds
  (found in the browser check: it contradicted the message).
- **The schedule skips**: "Not sent: you had no reminder rounds left when
  it was due." with "Buy more credits"; "Not sent: your plan doesn't
  include reminder rounds." with "See plans".
- **Approvals**: the Approve button is never disabled for credits. The
  quote line out of credits reads "You're out of email credits. You can
  still approve: their email will be sent when you have credits.", and
  the toast "Thandi approved. Their email will be sent when you have
  credits." (an information toast, not an error).
- **The skipped list** (`SkippedRegistrationEmails`) sits on the public
  event's control center, under the registrations, and reloads with it.
  It shows nothing while nobody is owed.
  - Ticks for guests with an email; "No email address, so it can't be
    sent" for the others (shown, not selectable).
  - "Send all (n)" and "Send selected (n)", each quoted first; more than
    500 asks the organiser to tick fewer.
  - After a send: "N registration emails sent." and, for `failed`, "N
    email(s) couldn't be sent. Try again for them below.", with the
    guests marked and "Try again" for just them.
  - 409 `EVENT_CANCELLED` or `EVENT_FINISHED`: the list stays, sending is
    off, the server's words shown. 422 and credit refusals: the server's
    words, with "Buy more credits".
- **The indicator** reads "120 email · 40 SMS · 3 reminder rounds · 7
  announcements" (announcements only with the flag on); its label is
  "Credits: …".
- **Subscriptions** calls the section "Credits", adds "Reminder rounds" and
  (flag on) "Announcements" cards with the same rows, and an intro line on
  what one counts as.
- **Guests per event removed** from the editors' forms, lists and
  payloads, the plan summary, the pricing cards ("1 event", "5 events",
  "Unlimited events"), the pass cards and purchase, and the custom plan
  request (form and super admin list). The 5,000 cap is untouched.
- **SMS wording**: the Event Pass panel reads "SMS for this event use your
  account's SMS credits, not a bundle." (or without the bundle clause); the
  bundle purchase "on top of your account's SMS credits"; the reminder
  confirm "X by email and Y by SMS." The `smsFromBundle` input that fed the
  old phrase is gone from the control center.

## Changes

All under `eventgenie-front/src/app/`.

**Models and services**

- `core/models/credits.model.ts`: `CreditType` and the shortage `type`;
  the balance's `reminderRounds` and `announcements`; the `REMIND` quote
  and `reminderRound`; `AnnouncementCreditQuote`; `missingLine` per type;
  `remindQuoteLines`, `announcementQuoteLines`; the approval warning,
  `approvedWithoutCredits`, `skippedRegistrationEmailsLine`.
- `core/models/credits.testing.ts`: rounds and announcements in the
  balance fixture.
- `core/models/registration-email.model.ts` (new): the skipped list, quote
  and send result, the 409 and 422 codes, the 500 cap.
- `features/events/services/registration-emails.service.ts` (new):
  `skipped`, `quote`, `send`. An answer without a list reads as nobody
  owed.
- `features/events/services/announcements.service.ts`: `creditQuote`.
- `core/models/reminder-schedule.model.ts`: the two skip reasons, their
  words and actions, the no-rounds message.
- `core/models/subscription-tier.model.ts`: the hints; no
  `maxGuestsPerEvent` in the payload.
- `core/models/custom-tier.model.ts`: no `maxGuestsPerEvent` in the
  payload, no `expectedGuests` in the request.
- `core/models/plan-summary.util.ts`: no "Guests per event" line.

**Shared**

- `shared/components/credits/credit-refusal-actions.ts` (new) and
  `planFeatureFor`.
- `shared/components/credits/credit-quote-note.ts`: "See plans" when not in
  the plan; `planFeature` input.
- `features/events/control-center/send-blocked-modal/`: "See plans" names
  the feature.

**Screens**

- `features/tenant-shell/subscription/subscription.*`: the new cards, the
  intro, the skipped note with its event links.
- `features/tenant-shell/credits-indicator/credits-indicator.ts`.
- `features/events/control-center/private-control-center/private-control-center.*`:
  the remind quote and refusals.
- `features/events/manage-event/guests-tab/guests-tab.html`,
  `updates-tab/updates-tab.ts`: no `smsFromBundle` binding.
- `features/events/control-center/scheduled-reminders/scheduled-reminders.*`.
- `features/events/control-center/announcements/announcement-compose-modal.*`.
- `features/events/control-center/public-control-center/skipped-registration-emails/`
  (new) and `public-control-center.*` (placed, reloaded).
- `features/events/control-center/public-control-center/pending-registrations/pending-registrations.*`.
- `features/admin/subscription-tiers/subscription-tiers.*`,
  `features/admin/custom-tiers/custom-tiers.*`,
  `features/admin/custom-tier-requests/custom-tier-requests.html`.
- `features/public/pricing-page/pricing-page.*`.
- `features/events/event-pass/event-pass-panel/event-pass-panel.ts`,
  `pass-purchase/pass-purchase.*`, `sms-bundle-purchase/sms-bundle-purchase.html`.
- `features/tenant-shell/subscription/custom-plan-request-modal.*`.
- `features/public/marketing/marketing-pages.spec.ts`: the pricing lines
  without guests.

## Tests

About 60 new tests: 50 in six new spec files, the rest added to existing
specs, whose wording assertions were brought up to date.

New spec files:

- `core/models/credits.model.round-6.spec.ts` (16): shortage types, the
  per-sending and per-guest missing lines, the REMIND, announcement and
  approval quote lines, the skipped-emails line.
- `private-control-center.reminders.spec.ts` (8): the REMIND quote for
  everyone and for the selected guests, no round for texts only, Send off
  when it doesn't fit, the refusal dialog, no monthly SMS wording.
- `skipped-registration-emails.spec.ts` (11): the list, the no-email guest
  shown but not selectable, the quote, all or selected, the retry for
  `failed`, 409 and 422, the credit refusal.
- `scheduled-reminders.rounds.spec.ts` (6): no rounds in the plan, bought
  or used-up rounds still allowed, the skips, a 403 from scheduling.
- `subscription.round-6.spec.ts` (6): the cards, "Unlimited", no
  announcements card with the flag off, the skipped note and its event
  links, no event asked while nothing is owed.
- `pass-purchase.round-6.spec.ts` (3): no guest numbers, nothing
  preselected, the upgrade rules kept.

Added to: `announcements-panel.spec.ts` (announcements used),
`credits-indicator.spec.ts`, `tier-editors.round-5.spec.ts` (the hints;
Max guests gone from the list, the form and the PUT),
`custom-tiers.spec.ts`, `custom-tier-requests.spec.ts`,
`custom-plan-request-modal.spec.ts`, `pending-registrations.credits.spec.ts`
(a warning, not a block), `event-pass-panel.spec.ts` (the SMS line),
`pricing-page.ticket-14.spec.ts`, `plan-summary.util.spec.ts`,
`credits.model.spec.ts`.

### Revert and fail

22 mutations, one at a time: each applied, its specs run, the file
restored and its SHA-256 checked. All caught.

| Item | Reverted | Failed |
| --- | --- | --- |
| 1 | rounds dropped from the indicator | 4 |
| 1 | the Reminder rounds card dropped | 3 |
| 2 | no REMIND quote before a reminder | 8 |
| 2 | no-rounds check always false | 1 |
| 2 | the "no rounds left" skip wording dropped | 1 |
| 2 | "You can schedule N more" shown without rounds | 1 |
| 3 | no announcement quote | 3 |
| 4 | rounds and announcements worded per guest | 9 |
| 5 | the skipped note dropped | 2 |
| 5 | the no-email guest selectable | 1 |
| 5 | 409 not closing sending | 2 |
| 5 | the retry sending to everyone | 1 |
| 5 | "Send selected" sending to everyone | 1 |
| 6 | the approval toast as an error | 1 |
| 6 | the approval quote as a block | 2 |
| 7 | "Guests per event" back in the plan summary | 2 |
| 7 | `maxGuestsPerEvent` sent by the custom tier editor | 2 |
| 7 | `maxGuestsPerEvent` sent by the standard tier editor | 1 |
| 7 | "up to 50 guests" on the pricing page | 1 |
| 7 | the pass question about guests | 1 |
| 8 | "monthly allowance" in the Event Pass panel | 1 |
| 8 | the reminder rounds hint dropped | 2 |

The 409 mutation first stopped the build (a narrowed comparison) and so
proved nothing; it was rerun with one that compiles.

### Build and typecheck

`ng build`: no errors or warnings. `tsc -p tsconfig.spec.json --noEmit`:
clean.

### Browser check

A temporary harness in a scratch worktree (removed): mocked responses,
headless Chrome at 360px, 390px and 1280px. Pages: Subscriptions in the
app shell (cards, skipped note, indicator), Scheduled reminders (with
skips, and with no rounds in the plan), the skipped list and its confirm,
the reminder confirm, the announcement confirm, both tier editors open,
the pass purchase and the pricing page.

- No sideways scrolling and no console errors on any of them.
- New tap targets are 44px: the skipped-list rows are 44px labels (the
  20px checkbox inside), the event links on Subscriptions have
  `min-height: 44px`, and buttons are the shared `app-button`. Focus rings
  on the new links and checkboxes.
- The top-bar indicator ("0 email · 70 SMS · 3 reminder rounds · 7
  announcements") fits at 1280px beside a long email address.
- Found and fixed: Scheduled reminders said "You can schedule 4 more" under
  the no-rounds message; that line is now hidden then.
- Small targets reported were all in screens this round didn't touch (the
  tier editors' toggles, the site header and footer, "Back to Manage
  Event").

### Full suite

On mains power, with the PC and screen kept awake
(`SetThreadExecutionState`), no sleep or power events in the run.

- First run: 3,294 passed, 2 failed, both in
  `features/public/marketing/marketing-pages.spec.ts`. It still expected
  the pricing lines with guests ("1 event, 50 guests per event", "Up to 50
  guests"), which this round removes on purpose. Updated to the new lines,
  with a check that no guest number is shown.
- Second run: **3,296 passed, 0 failed** (322 files), no unhandled errors.

## Open items / next

- **Pricing copy** still says "100 SMS a month" and "1,000 SMS a month",
  and "Unlimited email invitations" for Free; the terms of service have a
  monthly SMS line. Not in this brief; worth a copy pass with the plan
  numbers Levy sets.
- **Small and Standard passes** now differ only by price (Round 8).
- **`ManageEvent.smsFromBundle`** is now read only by its own spec; it can
  go when that spec is next touched.
- **Round 7:** "Buy more credits" still goes to Subscriptions.
