# EG-84, activities: Round 5 (frontend), to-do lists, My to-dos, budgets with proofs, and the Money page

## Ticket and round

EG-84: activities. Round 5, frontend: each activity's to-do list and budget
(with its proofs), the Calendar's to-do badge, Team ▸ My to-dos, Team ▸
Money with its CSV, and the money categories. It completes EG-84, on the
backend's Round 3 (`2026-12-28-1702-eg-84-todos.md`), Round 4
(`2026-12-28-1700-eg-84-budgets.md`) and Round 4b
(`2026-12-28-1829-eg-84-proof-retention.md`). Follows
`2026-12-28-1544-eg-84-activities-frontend.md` (Round 2).

## Branch

`feat/eg-84-todos-budgets-frontend`, from `dev` at b390e39 (up to date with
`origin/dev`), in the worktree `eventgenie-front/tmp/eg84c`. Committed and
merged into `dev`.

## Status

Done (approved by Levy, who confirmed every decision below; merged into `dev`).

## Brief

As given by Levy (2026-12-28), in short.

**Decided by Levy:** every activity has a to-do list and a budget. Whoever
sees the activity sees its to-dos; managers manage them; assignees tick off
their own. Money is seen only by that activity's admins: tenant admins all,
vendor admins their vendors', event admins only with a tenant admin's grant.
Everyone else sees no sign of money at all. This is the start of
accounting. Amounts read "R1,500.00"; VAT is optional per entry and never
worked out.

**Build:** (1) the to-do list on the activity page: title, notes, assignee,
due date and time, overdue in plain words, done by whom and when; managers
add, edit, assign (from assignee-options), reorder (drag, and the keyboard;
`ACTIVITY_TODO_ORDER_STALE` reloads with a short message), delete with Undo
and tick; assignees tick their own (`canTick`); others view; an open/done
filter; the vendor 404 by `ACTIVITY_VENDOR_NOT_FOUND`. (2) The Calendar's
to-do badge (open count, overdue in the warning style), month view and
agenda, from `todoSummary`. (3) My to-dos under Team beside Calendar, with
the same plan rule: "Assigned to me" (open and done; Overdue, Today, This
week, Later, No date) and "On my activities" (`scope=managed`); each links
to its activity; the assignee ticks in place; the total when capped. (4) The
budget, only with `permissions.canSeeMoney`: the planned total; in and out,
planned and paid, balance, expected balance; paid, committed and remaining
against the planned total, with a bar; by category; the entries (date,
direction, category, description, counterparty, amount, VAT, status, linked
to-do, proofs), added, edited, deleted with Undo, marked paid; the
counterparty one of the activity's vendors or typed in; a to-do from the
options. (5) Proofs: PDF, JPG or PNG within the limits through the signed
flow with progress; listed and opened (the 5-minute link fetched on the
click, opened, never kept); removing asks first; errors from the codes.
(6) The Money page (tenant admins, vendor admins, event admins with a
grant; hidden otherwise), under Team or Billing (my call): this month, last
month, this year or custom, and an owner; totals, by month as a chart (the
Reach chart), by category, by activity (linked); Export CSV from
`/api/money/export` with the same filters. (7) Categories (tenant admins):
add, rename, archive and restore their own; the built-in ones can't be
changed; `MONEY_CATEGORY_EXISTS` said plainly. (8) No money route for
anyone who can't see money (no 403 on load), and no money in the Calendar or
My to-dos for them.

**Rules:** the existing components and wording; 44px tap targets, visible
focus, the keyboard throughout; 360, 390 and 1280px with no sideways scroll
and no console errors; amounts typed in rands, sent in cents. **Tests:**
revert-and-fail for each item and role (above all: no money for a member, a
creator, or an event admin without the grant); the full suite with 0
failures on mains power, kept awake; the build and both typechecks; a real
run against a local backend on dev's code with a test `.env` (no real keys,
Cloudinary mocked). **Backend sync** as usual, carrying Rounds 3, 4 and 4b's
STEERING lines. Don't commit.

**Then (Levy, after the audit):** Round 4b merged on backend dev at
da7ac53: `GET /api/tenants/me` has `money { canSeeAny, canManageCategories }`
for every role (super admins: both false); proof links open inline (PDF,
JPG, PNG) for 5 minutes and `?download=true` gives the attachment; `GET
/api/money/categories` only from the entry form (opened from an activity
whose `canSeeMoney` is true) and the categories manager
(`canManageCategories`), never from the Money page, so a vendor admin with
vendors and no activity sees the page's empty state and no 403. Re-read
Round 4b's changelog and carry its STEERING lines.

## Audit summary

(as reported before building, 28 Dec)

1. The activity page held two "coming next" places for the to-do list and
   the budget (Round 2), shown only to people who could use them.
2. `permissions.canSeeMoney` was already on the detail; `canManageTodos`
   comes with the to-do list, `canTick` on each to-do.
3. The Calendar feed and the detail carry `todoSummary`; `budgetSummary` is
   on the detail only for those who see money.
4. The vendor 404 was matched by its message (`'Vendor '`); the backend now
   sends `ACTIVITY_VENDOR_NOT_FOUND`.
5. The shared pieces fit: FormState, the confirm modal (projected forms),
   the toast (no actions, so Undo is a notice on the page), the signed upload
   (`UploadSignature.params`, `cloudinaryUploadForm`, `StorageService.release`),
   `formatRand` and `parseRandsToCents`, and the Reach chart.
6. **The gap (stopped here):** nothing that isn't about money told the
   frontend whether an event admin had a grant: the Money menu and route
   could only be decided by calling a money route (the summary answered 200
   with nothing, categories 403). Round 4b's `/me` flags closed it.

## Decisions

2026-12-28, by Claude within the brief (Levy's are in the brief):

- **My to-dos and Money are both under Team**, after Calendar: vendor and
  event admins have no Billing heading, and money here is the activities',
  not the subscription's.
- **Money is hidden, not locked,** without `money.canSeeAny`: the flag
  already holds the plan. `/money` sends anyone else to the Calendar
  (`moneyGuard`, reading only `/me`), so no money route is asked.
- **The flags are false until `/me` says true** (`TenantSelfService.money`),
  so nothing about money shows on a guess or from an older backend.
- **"On my activities" is offered to all three roles**; it holds what they
  manage, and says so when that is nothing.
- **Done to-dos in My to-dos are one "Done" list**; the groups are for open
  ones. **"This week" runs to Sunday.** A to-do ticked in place stays in the
  group it loaded in, crossed out, until the next load.
- **The filter starts on All**, with the counts on its buttons.
- **Delete is undone from a notice on the page** (the toast has no
  actions), with focus moved to its Undo.
- **Reorder:** drag, and Move up / Move down buttons on each row (the
  keyboard's way, focus kept on the moved to-do). The order is shown at once
  and put back if refused; `ACTIVITY_TODO_ORDER_STALE` reloads the list with
  "The list changed while you were moving that, so here it is again. Try
  the move once more."
- **The entry form uses the budget's own `options`** (categories, vendors,
  to-dos) and never calls `GET /api/money/categories`: the budget answer
  already holds the categories, the backend's limit allows it, and it is one
  request fewer. Only the categories manager calls it.
- **An edit sends only what changed**; a new entry sends everything. A
  category, vendor or to-do no longer offered stays shown on an entry that
  has it.
- **A proof has Open and Download.** Open makes the tab in the click (a
  browser blocks one made later) and sends it to the link once it comes;
  blocked pop-ups are told to use Download. Download uses `?download=true`.
  The link is never kept.
- **A proof is checked in the browser first** (type, 10 MB, 10 per entry),
  and the backend's codes say the rest. An upload that fails or is stopped
  releases its signed file.
- **The chart shows one measure at a time** (money out paid, by default; or
  out planned and paid, in paid, in planned and paid), every month of the
  range, with "Show as a table" holding every figure.
- **The owner filter shows only with more than one owner** (or one chosen).
- **The budget reloads when the page's to-dos change**, so the to-dos an
  entry can name are current.
- **A deleted entry's files removed for good** (`proofsRemovedAt`) are said
  on the entry.
- **Two things the real run found, fixed in this round:**
  - **Cancel on an untouched new to-do or entry closed with "Discard your
    changes?"**: the forms said "changed" whenever there was no saved item,
    and the modal reads that. A new one now counts as changed once anything
    in it differs from how it opened (the form layer's `modified()`), so
    Cancel closes at once until something is put in.
  - **The planned-total figures:** the backend's `committed` is all money
    out, paid included, and `remaining` is the planned total less it. The
    section had read `committed` as "planned, not paid yet", so paid money
    counted twice there and in the bar. It now shows `committed − paid` as
    planned-and-unpaid; the specs' fixtures had made the same mistake and now
    match the backend.

## Changes

New:

- `core/models/activity-todo.model.ts` (+ `.testing.ts`, `.spec.ts`): to-dos,
  the list answer, My to-dos, the groups (Overdue, Today, This week to
  Sunday, Later, No date), the messages and limits.
- `core/models/activity-money.model.ts` (+ `.spec.ts`): budgets, entries,
  proofs, categories, the summary; rands to cents and back; the messages
  from the codes.
- `core/auth/money.guard.ts`: `/money` only with `money.canSeeAny` from
  `/me`; anyone else goes to the Calendar, with no money request.
- `features/events-calendar/services/activity-todo.service.ts`,
  `activity-budget.service.ts`: the to-do, budget, proof, categories,
  summary and export routes.
- `features/events-calendar/todo-list/` (`todo-list`, `todo-form`): the
  activity's to-do list.
- `features/events-calendar/budget/` (`budget-section`, `budget-entry-form`,
  `budget-proofs`): the budget and its proofs.
- `features/events-calendar/my-todos/`: Team ▸ My to-dos.
- `features/events-calendar/money-page/` (`money-page`, `money-month-chart`,
  `money-categories`): Team ▸ Money, its chart, CSV and the categories.
- Specs: `todo-list.spec.ts`, `budget.spec.ts`, `my-todos-page.spec.ts`,
  `money-page.spec.ts`, `tenant-nav.money.spec.ts`,
  `tenant-self.money.spec.ts`.

Changed:

- `core/models/activity.model.ts`: `canManageTodos`, `canSeeMoney`,
  `todoSummary`, `budgetSummary`.
- `core/models/event-calendar.model.ts`: `todoSummary` on the feed's items.
- `core/models/tenant.model.ts`, `core/services/tenant-self.service.ts`:
  `/me`'s `money { canSeeAny, canManageCategories }`, false until it says
  true.
- `features/events-calendar/activity-page/`: the to-do list and budget in
  place of the "coming next" notes; the budget only with `canSeeMoney`.
- `features/events-calendar/activity-form/activity-form.ts`: the vendor 404
  by `ACTIVITY_VENDOR_NOT_FOUND`.
- `features/events-calendar/calendar-page/`: the to-do badge in the month
  view and the agenda.
- `features/tenant-shell/`: `tenant-nav.model.ts` and `tenant-nav.config.ts`
  (My to-dos and Money under Team, Money by `needsMoney`),
  `tenant-shell.ts` (passes the flags), `tenant-shell.routes.ts` (`todos`,
  `money`).
- `firebase.json`, `seo/production/robots.txt`: `/todos` and `/money` kept
  out of search (noindex and disallowed), with `crawl-files.spec.ts`.
- Specs updated for the new fields and menu: `activity-form.spec.ts`,
  `activity-page.spec.ts`, `calendar-page.spec.ts`,
  `eg-84-activity-route.spec.ts`, `tenant-nav.calendar.spec.ts`,
  `ticket-22-invoices.spec.ts`, `ticket-22-quotes.spec.ts`,
  `ticket-23-roles.spec.ts`.

## Tests and checks

- **New specs:** to-do list 14, budget and proofs 24, My to-dos 9, Money page
  and categories 15, the menu and routes 10, the `/me` flags 4, the to-do and
  money models; calendar badge and activity-page role tests added to their
  files. Every `afterEach` that applies checks that no money route was asked.
- **Revert and fail:** 44 mutations, one per item and role, all caught
  (among them: the budget shown to a member, to its creator, to an event
  admin managing without a grant, and to another vendor's admin; the Money
  menu, route and guard; categories called from the Money page or the entry
  form). The two fixes above each have a spec that fails without them.
- **Full suite:** 448 files, 4,746 tests, 0 failures, on mains power, kept
  awake.
- **Builds:** `ng build` (production) passes; `tsc` for the app and the
  specs, both clean.
- **Real run**, against a local backend on dev's code (da7ac53) in a
  worktree, a scratch database, a test `.env` with no real keys, a Firebase
  Auth stand-in, and a Cloudinary stand-in (signed upload checked, inline and
  attachment downloads, link expiry). On a freshly seeded database, every
  phase in one go: 284 passed; the 6 failures were all in the driver (an old
  conflict step that only reordered, which the backend allows by design, and
  two to-dos the driver had not added); fixed, those phases then passed
  (105/105). It covered:
  - the visibility matrix (64 checks): no money request, no 403 and no money
    words for a member, a creator, or an event admin before the grant; the
    Money menu for a tenant admin, vendor admins and the granted event
    admin only; a vendor admin with no activities sees the Money page's
    empty state with no categories call; FREE sees the upgrade;
  - to-dos as a manager (add, edit, assign, filter, move with the keyboard
    and by drag, delete and Undo, tick) and as an assignee (ticks only their
    own; the backend refuses another's); a reorder conflict (a to-do added
    elsewhere: 409, reloaded, the message); both My to-dos tabs, every
    group, ticked in place, Done;
  - a budget with every entry kind (out/in, planned/paid, a vendor, a typed
    name, VAT, a to-do), the planned total, mark paid, edit, delete and Undo,
    the totals and the bar; Cancel on an untouched form closing at once and
    asking after typing;
  - proofs: PDF, JPG and PNG through the signed flow with progress; a .docx
    and an 11 MB PDF refused before asking; a fake PDF refused by Cloudinary
    and its file released; Open inline, Download as an attachment, removal
    asked first;
  - the Money page: each range, custom, the owner filter, the chart (keys and
    the table), by category and activity, the CSV with the same filters, for
    the tenant admin, a vendor admin and the granted event admin;
  - categories: add, the built-in clash (`MONEY_CATEGORY_EXISTS`), rename,
    archive, restore;
  - 360, 390 and 1280 px: no sideways scroll, no console errors, 44px
    targets, visible focus.
- **Screenshots** (390 and 1280): `eventgenie-front/tmp/eg84c-shots`.

## Open items

- **Capped lists** (My to-dos past its limit) are covered by specs only; the
  real run had too few to-dos to reach the cap.
- **Drag** was run in the browser through the CDP's drag events; a real
  mouse and touch drag is worth a look in review. The keyboard buttons are
  the way that is always there.
