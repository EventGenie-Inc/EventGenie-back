# EG-87, organisation dashboard: Round 2 (frontend), the organisation's numbers from one summary

## Ticket and round

EG-87: organisation dashboard analytics (events, guests, vendors, team and
credits). Round 2, frontend: the dashboard shows the organisation's numbers
from the backend's new summary (Round 1,
`2026-12-29-1010-eg-87-dashboard-summary.md`, merged on backend `dev` at
63a616c). Each card links to the screen behind it.

## Branch

`feat/eg-87-dashboard-frontend`, from `dev` at 9ff48d0 (up to date with
`origin/dev`), in the worktree `eventgenie-front/tmp/eg87`. Built
uncommitted for Levy's review. After his approval, a follow-up (below) was
added before committing. The branch was then merged into `dev`.

## Status

Done. Approved by Levy and merged into `dev` (29 Dec).

## Brief

As given by Levy (2026-12-29), in short.

**Decided by Levy:**
- Today's dashboard ("Welcome back, Levy", four event counts and Upcoming
  Events) undersells e-velope. It should show organisation-wide numbers:
  events, guests, vendors, team, credits, activities and to-dos, and
  finances for those allowed.
- Website reach is not on it. It stays in Manage event › Reach, on the
  vendor pages and in the super admin's Analytics.
- Each role sees only the sections the backend returns. A missing section
  means not allowed, never zero.
- Guests "expected" are the people likely to come: the total less the
  invited who said no (total − rsvps.no). The backend's total is the plain
  sum, and the frontend works out "expected".

**Build:**
1. One call: `GET /api/dashboard/summary` only (no more `GET /api/events`),
   with a loading skeleton, and a calm error with Try again.
2. Keep "Welcome back, <name>" and the organisation's name. Then a grid of
   cards, in this order, each only when its section is there:
   - Events: the status counts and the next three, linked, with "See all
     events".
   - Guests: "Expected" with its parts, the RSVPs as a bar labelled as
     invitations, and the check-ins.
   - Activities and to-dos, linking to Calendar and To-dos, with overdue in
     the warning style.
   - Vendors, linking to Vendors.
   - Team: by role and by state, and the seats as a meter (none without a
     limit), linking to Users.
   - Credits, with SMS processing, unlimited and the monthly allowances
     shown plainly, linking to buying credits.
   - Finances: this month's money in, money out and balance, linking to
     Finances.

   Numbers formatted for South Africa ("12,345", "R1,500.00").
3. A new organisation sees prompts instead of zeros, each with its button,
   only for actions the person may take.
4. No calls beyond the summary (no 403s on load).
5. No nested links; keyboard usable, with visible focus.

**Rules:** existing components and the shared wording; 44px tap targets;
360, 390 and 1280px with no sideways scrolling and no console errors; one
column on phones.

**Tests:** revert-and-fail for each card, "expected", the empty states and
each role; the full suite with 0 failures on mains power, kept awake, lid
open; the build, both typechecks and `npm run check:keyframes` clean.

## Audit summary

What fitted:
- The dashboard (`features/tenant-shell/dashboard/`) read only
  `GET /api/events` and counted statuses in the browser.
- `Badge` with `STATUS_BADGE_VARIANT`, `Skeleton`, `InlineRetry`,
  `groupThousands` and `formatRand` were there to reuse.
- Every link target exists, and its guards agree with the backend's
  sections.

What didn't fit, reported before building, and Levy's answers (29 Dec):
1. `/dashboard` is for tenant and event admins only. Vendor admins land on
   their portal, and their menu has no Dashboard (ticket 23). The backend
   gives vendor admins sections too.
2. There is no organisation-wide guests screen. Guests live in each event.
3. `/credits` sits behind `payments`, which is off for the free pilot.
4. There is no shared card, meter or empty-state component.

The Reach chart and the monthly money chart don't suit a single RSVP bar.

## Decisions

- 2026-12-29 (Levy): vendor admins stay on their portal this round. The
  `/dashboard` route, their landing page and their menu are unchanged, and
  the ticket 23 rule stands. The page is driven by the sections it gets, so
  vendor sections would render if the summary ever reached a vendor admin.
  Those sections are covered at component level.
- 2026-12-29 (Levy): the Guests card links to Events ("See all events"). It
  has no screen of its own.
- 2026-12-29 (Levy): the Credits link goes to `/credits` when `payments` is
  on. Otherwise it goes to Subscription's Credits section
  (`/subscription#credits`) when `customTiers` is on (tenant admins, as that
  route). With both off there is no link.
- 2026-12-29 (Levy): the card, the meter and the empty prompt are built
  inside the dashboard folder with the existing colour tokens, not as shared
  components. The RSVP bar is a plain bar in the card.
- 2026-12-29 (Claude, within the brief): the invitations' answers are named
  as the guest table names them: "Accepted", "Declined", and "Waiting" for
  the rest (not sent yet, or no answer).
- 2026-12-29 (Claude, within the brief): the "Invited" part of "Expected"
  is invited less those who said no, so the three parts add up to the
  headline. A short line under them says so ("Invited counts those who
  haven't said no. Plus-ones included.").
- 2026-12-29 (Claude, within the brief): when a card is empty, these are the
  prompts and their buttons:
  - Events: "Create your first event", unless the plan has no events
    (`eventsEnabled` false).
  - Guests: "See all events".
  - Activities and to-dos: "Plan an activity" (the Calendar).
  - Vendors: "Add your first vendor", for tenant admins only, with the
    `vendors` feature on and the plan including `vendorMarketplace`.
  - Team: "Invite your team" (Users), for tenant admins only, with
    `teamMembers` on. A team counts as empty when no seat is used, so only
    the account's creator and no open invitation, and nobody is paused or
    suspended.
  - Finances: "No money in or out this month.", with no button of its own,
    since its card already links to Finances.
  - Credits never shows a prompt.
- 2026-12-29 (Claude, within the brief): the cards' own links are inside
  them, and no card is itself a link. Each upcoming event is one link to its
  page (`/events/:id/manage`) showing its next day still to end (`nextDate`).
- 2026-12-29 (Claude, within the brief): the Vendors card links to
  `/vendor-space` for a tenant admin and to `/vendor-portal` for a vendor
  admin. Other roles get no link.
- 2026-12-29 (Claude, within the brief): a super admin never asks for the
  summary (the backend refuses them). An answer with no sections at all
  says "Nothing to show here yet."
- 2026-12-29 (Claude, within the brief): the dashboard reads
  `eventsEnabled` and `planSettings` from the tenant the shell already
  loaded, and the feature flags from the app's own load, so the summary is
  its only call.

- 2026-12-29 (Levy, on approving): the three decisions above made within the
  brief are confirmed. Before committing: a real run against a local
  backend; `/subscription#credits` must land on the Credits section; and
  the frontend's finances CSV rename is removed.
- 2026-12-29 (Claude, within the follow-up): Subscription scrolls to its
  Credits section once, after both the plan and the credits have loaded
  and the page has drawn them. The router's own anchor scrolling fires
  before that, while the page still shows its loading state. It scrolls
  only when the address asks for `#credits`. A later reload (Retry, a
  refresh) leaves the page where the person is.

## Changes

**New, in `src/app/features/tenant-shell/dashboard/`:**
- `dashboard-summary.model.ts`: the summary's types, as the backend's
  `dashboard.types.ts`. Also its pure helpers: `expectedGuests`,
  `invitedNotDeclined`, `rsvpShares`, the empty-card rules, and the words
  (`count`, `creditLeft`, `creditAllowance`, `dayLabel`, `upcomingVenue`).
- `dashboard.service.ts`: `GET /api/dashboard/summary`.
- `dash-card.ts`, `dash-meter.ts`, `dash-prompt.ts`: the card (a titled
  section with its links at the foot), the seats meter (`role="meter"`,
  full and worded "over your plan" past the limit) and the empty prompt (a
  line and a button-styled link).
- `dashboard.eg-87.spec.ts`.

**Changed:**
- `dashboard.ts`, `dashboard.html` and `dashboard.css` are rewritten: the
  summary alone, the seven cards in Levy's order, and a grid of
  `minmax(min(100%, 320px), 1fr)` columns (one column on phones, two at
  1280 beside the menu). The cards use 44px links with visible focus
  rings, and overdue to-dos use `--eg-warning`. The RSVP bar uses
  `--eg-success`, `--eg-btn-coral` and `--eg-line-strong`, with a worded
  legend and an accessible name. No new colours.
- `features/events/locked-member.spec.ts` and `vendor-only-plan.spec.ts`:
  their dashboard tests now answer the summary instead of the events list.
  "Create your first event" replaces "Create Your First Event".

- `features/tenant-shell/subscription/subscription.ts` (follow-up): scrolls
  to `#credits` once both its loads are done (above). New
  `subscription.eg-87.spec.ts`.
- `features/events-calendar/services/activity-budget.service.ts`
  (follow-up): the finances CSV keeps the backend's file name
  (`e-velope-finances-<range>.csv`) and no longer renames
  `e-velope-money-`. A missing or unsafe name still falls back to one built
  from the dates. Its test in `money-page.spec.ts` now says so.

No route, menu or landing-page change.

## Tests

- `dashboard.eg-87.spec.ts` (38 tests, new):
  - one call, and never the events list;
  - the greeting and the organisation's name;
  - the error state and Try Again;
  - the card order, and no nested links;
  - every card's numbers, words and links;
  - "expected" and its parts;
  - the RSVP bar's widths and name;
  - the meter, with no limit and over the limit;
  - credits with processing, unlimited and allowances, and the Credits
    link's three cases;
  - money in rands;
  - a missing section showing no card;
  - each empty prompt and when its button is offered;
  - each role: tenant admin, event admin with and without finances, vendor
    admin with and without a vendor, and super admin never asking.

  With the two updated specs: 61 tests, all passing.
- Revert-and-fail: 40 mutations, all caught. A script edited the real
  source, ran the dashboard spec and the two updated specs, and restored
  each file by its bytes (checked with SHA-256). The mutations cover:
  - each of the seven cards made absent;
  - "expected" without the noes, and the invited part without them;
  - the RSVP bar's shares swapped;
  - each empty prompt switched off, and "nothing to show" switched off;
  - each prompt button's rule: events on the plan, tenant admin only for
    vendors and team, and the plan for vendors;
  - the Credits link's two conditions;
  - the vendor admin's portal link, and super admins asking;
  - the error state;
  - money and thousands formatting, the credit words, the team-empty rule
    and "Online";
  - the event links, the next date, the overdue style, the SMS processing
    line, the meter with no limit and its value, the create button and the
    card links.

  Seven of them first used `false && …`, which doesn't compile, so they
  proved nothing. They were rewritten to compile and run again, and all
  seven were caught.
- Browser check (a throwaway harness in the scratch worktree
  `eventgenie-front/tmp/eg87-shots`, with the real `TenantShell` and
  Dashboard, mocked answers and headless Chrome):
  - setup: full, new-organisation, event-admin and error answers, each at
    360, 390 and 1280px;
  - no sideways scrolling, nothing past the screen's edge, and one column
    at 360 and 390;
  - no nested links, and every tab stop shows a focus ring;
  - no console errors;
  - the dashboard's only call is the summary. The shell still asks for
    `/api/tenants/me`, and for tenant admins `/api/subscriptions`, as it
    always has;
  - every link and button is at least 44px. The one exception is the shared
    status dot, which is 18px drawn and has a 44px tap area;
  - the finance labels wrapped at 360 ("Money / in"). They now stay on one
    line and the amounts wrap instead.
- Full suite (`ng test --watch=false`, on mains power and kept awake, with
  the lid open): 454 files and 4,902 tests, 0 failures, first run (63 s).
- `ng build` (production): clean, no warnings. Both typechecks
  (`tsconfig.app.json`, `tsconfig.spec.json`): clean.
  `npm run check:keyframes`: clean.

**Follow-up, after Levy's approval:**
- `subscription.eg-87.spec.ts` (2 tests, new):
  - with `#credits`, it scrolls once, only after both loads, and not again
    after a later credits reload;
  - without it, it never scrolls.
- `money-page.spec.ts`: the CSV test now checks that the backend's name is
  kept (finances, and an old money name as given), and that a missing or
  unsafe name falls back to one built from the dates.
- Revert-and-fail: 5 more mutations, all caught: no scroll; scrolling
  without `#credits`; scrolling before the plan has loaded; scrolling
  more than once; and the rename put back.
- Related specs (Subscription, Finances, Dashboard): all passing.
- Real run, against a local backend on `dev`'s code (63a616c):
  - setup: a test `.env` with no real keys, a scratch database, the
    production build served as the live site's address, and a Firebase
    sign-in stand-in. Headless Chrome drove the pages as each person;
  - seeded organisation (Elevate plan, 10 seats). Events: 1 draft, 4
    published, 1 completed and 1 cancelled, with three upcoming (one with a
    venue, one online, one with no venue). The Gala's guests: invites (5
    accepted, 3 declined, 2 waiting), 4 approved registrations and 3 ticket
    holders, some checked in. Also vendors (3 listed, 1 hidden, 1
    archived), a team with paused and suspended members, activities and
    to-dos (some overdue), and money in and out this month;
  - people:
    - a tenant admin;
    - two event admins on the Gala, one with a finance grant on its
      activity;
    - a vendor admin with no vendor;
    - the sole admin of a new organisation;
  - every card's numbers matched the seed. For the tenant admin, Guests
    showed 15 expected (19 in total less 4 declined), with Invited 8 (12
    less 4), Registered 4 and Ticket holders 3. Also Accepted 6, Declined 4
    and Waiting 2, and checked in 4 of 12. Finances showed R1,500.00 paid,
    R500.00 planned; R650.50 paid, R200.00 planned; balance R849.50. The
    seats meter showed "4 of 10 seats used";
  - the event admins saw only Events, Guests and Activities, and their own
    numbers: 14 expected (17 less 3). The one with the finance grant also
    saw Finances, with a balance of -R125.00;
  - the vendor admin landed on their portal, with no summary call;
  - the new organisation saw every prompt with its button, and no zeros
    passed off as numbers;
  - each person's only dashboard call was the summary, and no call failed;
  - every link landed on its screen. An upcoming event opens its Manage
    page (on its Guests tab, that page's default);
  - with `payments` off in the backend, the Credits card linked to
    `/subscription#credits`. Clicking it opened Subscription scrolled to
    Credits (the section's top at the top of the view);
  - at 360, 390 and 1280px: no sideways scrolling, nothing past the edge,
    one column on phones and two at 1280, no nested links, no console
    errors.
- Full suite again, on mains power, kept awake, lid open: 455 files and
  4,904 tests, 0 failures, first run.
- `ng build` (production), both typechecks and `npm run check:keyframes`:
  clean on the final code.

## Open items / next

- Vendor admins: show their activities, to-dos and finances at the top of
  the vendor portal (backlog).
