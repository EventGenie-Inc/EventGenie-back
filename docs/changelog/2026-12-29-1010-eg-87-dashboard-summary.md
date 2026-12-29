# EG-87, organisation dashboard: Round 1 (backend), one summary scoped by role

## Ticket and round

EG-87: the organisation's dashboard. Round 1, backend: one endpoint with the
organisation's numbers, each role getting only the sections it may see. The
dashboard's screens follow in the frontend.

## Branch

`feat/eg-87-dashboard-summary`, in the worktree
`.claude/worktrees/eg-87-dashboard-summary`, from `dev` at 7ce2db2.

## Status

Done; committed on the branch and merged into `dev` (the merge commit is in
Levy's report).

## Brief

As given by Levy (2026-12-29), in short.

**Decided by Levy:** the dashboard shows organisation-wide numbers: events
(status, upcoming, guests and RSVPs, check-ins), vendors (status, services,
products, page on or off), the team (size, roles, seats against the plan) and
plan usage (SMS, email, reminder rounds, announcements). Website reach is not
on it: it stays in Manage event › Reach, on vendor pages and in the super
admin's Analytics. Each role sees only what it is allowed (the ticket 23 and
EG-84 rules), and finances only with finance access.

**Audit first**, and stop if anything doesn't fit; then build
`GET /api/dashboard/summary`, a section absent, not zero, when not allowed; a
handful of aggregate queries, never one per event, cached about 60 seconds per
user; an additive index migration if the audit shows a need; and the finances
export named `e-velope-finances-<range>.csv`.

**On review (Levy, 2026-12-29):** Round 1 approved, with one change: `guests`
counts everyone expected, not only invites (`invited`, `registered`,
`ticketHolders`, `total`).

## Audit summary

Nothing found that didn't fit the brief.

1. The dashboard today reads only `GET /api/events` and counts four statuses
   in the browser. Everything else had a source to reuse:

| Number | Where it lives |
|---|---|
| Event status | `eventStateWhere` (completed is worked out from the days, not stored) |
| Who sees which events, vendors, activities | `resolveCalendarScope` |
| Guests, RSVPs | `Invite`, with `PLACES_FROM_RSVP` and `GUEST_NOT_AWAITING_APPROVAL` |
| Registrations | `Guest.selfRegisteredAt`, a plus-one's through their host; withdrawn ones left out, as `countSeats` does |
| Ticket holders | valid `IssuedTicket`s of a `CONFIRMED_ORDER` |
| Check-ins | `Attendance` and `TicketCheckIn`, per venue day, as on the door list |
| Vendor status, services, products | `VendorSpace` and its lists |
| Vendor pages | `livePageSlug` with the PAGE audience |
| Seats | `countSeats`; the limit from `resolveTenantPlan` |
| Credits | `messageCreditService` |
| Activities, to-dos | `visibleActivitiesWhere` |
| Finances | `moneyActivitiesWhere`, added up by `moneyTotals` |

2. Cost, measured on a local database holding an organisation of 500 events
   and 50,000 guests (250,000 invites overall): the whole summary, uncached,
   about 370 ms in 40 queries, most of it the check-ins. `Invite` had no index
   on `eventId`: adding one took the RSVP query from 80 to 52 ms and the
   check-ins from 255 to 187 ms. Five other candidate indexes made no real
   difference and were not added. Measured again with the three kinds of
   guest, and 10,000 tickets in that organisation: about 415 ms (the median of
   20) in 42 queries.

## Decisions

Claude, 2026-12-29. Levy confirmed the first and the cache's delay, and decided
the three kinds of guest, the same day.

- **"Plain member"**: there is no such role. It is read as a vendor admin
  linked to no vendor: they get activities and to-dos only.
- **Super admins** are refused (403): they have their own dashboard.
- **Access is never cached.** Role, assignments, vendors, plan and finance
  access are read on every request; only the numbers are kept for 60 seconds,
  in the memory of each running instance. Losing one of several finance grants
  can take up to 60 seconds to show in the totals.
- **Upcoming**: published, with an unfinished day in the next 30 days, by
  first date. `nextDate` is added for an event already under way.
- **Guests**: people, plus-ones included, on published events that aren't over,
  however far ahead, each counted once. `invited`: an organiser's invitations,
  whatever the answer, those not sent yet included (`waiting`). `registered`:
  registered themselves, approved or needing no approval, and not withdrawn
  since. `ticketHolders`: one per valid ticket, as at the door; someone invited
  or registered who holds one is counted here only. `rsvps` are the invited's
  answers alone (registered people were among the yeses before the review).
- **`total`** is the three added up, so it includes the invited who said no
  (`rsvps.no`).
- **Check-ins**: per venue day from 30 days ago to 30 days ahead, invited,
  registered and ticket holders alike, online days left out. Walk-ins are
  apart, so `checkedIn` never passes `expected`.
- **Vendors**: services and products are those of vendors not archived.
- **Team**: `byRole` counts active and paused people (paused: locked by a drop
  in seats); suspended people are apart.
- **To-dos**: `overdue` and `dueThisWeek` never count the same to-do twice.
- **Weeks and months** are South Africa's, Monday to Sunday.
- A section whose feature is off, or whose plan has no Calendar (activities and
  finances), is absent too.

## Changes

**Database** (one additive migration, `20261229110000_eg_87_invite_event_index`):
an index on `Invite.eventId`. It is a plain `CREATE INDEX`, which holds writes
to `Invite` while it builds.

**New:** `src/modules/dashboard/` (router, service, repository, types and
`dashboard-cache.util.ts`).

**Changed:** `app.ts`; `activity.repository.ts` (`countInRange`),
`activity-todo.repository.ts` (`countOpenOf`), `activity-budget.repository.ts`
(`sumMoney`), `money.service.ts` (`canSeeAny`, `getTotals`, the CSV's name),
`message-credit.service.ts` (`getTypeBalances`), `vendor-discovery.ts`
(`countLiveVendorPages`), `registration-approval-gate.util.ts`
(`FROM_REGISTRATION`).

### For the frontend

`GET /api/dashboard/summary` → `{ status: 'ok', data }`. Every section is
optional: show it when it is there.

```ts
{
  events?: {
    byStatus: { DRAFT: number; PUBLISHED: number; COMPLETED: number; CANCELLED: number };
    upcoming: {
      count: number;                       // the next 30 days
      next: Array<{                        // at most 3
        id: string; name: string;
        firstDate: string; nextDate: string; // YYYY-MM-DD
        venue: string | null; isOnline: boolean;
      }>;
    };
  };
  guests?: {
    invited: number;                       // yes + no + waiting
    registered: number;
    ticketHolders: number;                 // one per valid ticket
    total: number;                         // the three together
    rsvps: { yes: number; no: number; waiting: number };
    checkIns: { expected: number; checkedIn: number; walkIns: number };
  };
  vendors?: {
    byStatus: { listed: number; hidden: number; archived: number };
    services: number; products: number; livePages: number;
  };
  team?: {
    byRole: { TENANT_ADMIN: number; EVENT_ADMIN: number; EVENT_VENDOR: number };
    active: number; paused: number; suspended: number;
    seats: { used: number; limit: number | null };   // null: no limit
  };
  credits?: {
    email: Credit; reminderRounds: Credit;
    sms?: Credit & { processing: number };
    announcements?: Credit;
  };
  activities?: {
    week: { from: string; to: string };
    thisWeek: number;
    todos: { open: number; overdue: number; dueThisWeek: number };  // their own
  };
  finances?: {                             // this month, whole cents
    from: string; to: string; currency: 'ZAR';
    totals: Totals;                        // as GET /api/money/summary
  };
}
// Credit: { left: number | null; unlimited: boolean; monthlyAllowance: number | null }
// Totals: { in: { planned, paid, total }, out: { planned, paid, total }, balance, expectedBalance }
```

| Role | Sections |
|---|---|
| Tenant admin | all |
| Event admin | events, guests, activities; finances with a grant |
| Vendor admin | vendors (their own), activities, finances for their vendors |
| Vendor admin with no vendor | activities |
| Super admin | 403 |

`GET /api/money/export` now sends `e-velope-finances-<range>.csv`. The
frontend's rename only touches `e-velope-money-`, so it leaves this name alone
and can be removed.

## Tests

- `tests/dashboard/dashboard-summary.test.ts` (20, new): every section's
  numbers against seeded data; the check-ins against the door lists' own
  counts; each role with exactly its sections and nothing of another
  organisation's; the cache; the same number of queries however many events.
- `tests/activity/activity-budget-access.test.ts`: the CSV's new name.
- `tests/plans/ticket-14-credits.test.ts`: its list of the files that may use
  the credit service gains the dashboard, which may only read balances.

Revert-and-fail: 61 mutations, all caught (42 on the first version, 19 on the
three kinds of guest); the unchanged code passes the same runs.
`db:check-drift` passes. Full suite (261 files, 2,995 tests, on mains, no
sleep; six shards and the API key load test, each on a fresh database): only
the 2 known db-guard failures; 10 tests skipped (the opt-in timing tests).

## Open items / next

- The dashboard's screens (frontend), and the changelog and STEERING copies
  owed there.
- Whether `total` should leave out the invited who said no: today it doesn't.
