# EG-84, activities: Round 1b (backend), who and what may be picked

## Ticket and round

EG-84: activities. Round 1b, backend: the options the frontend shows when
making an activity, adding people and giving money access, from the backend's
own rules. Follows `2026-12-28-1055-eg-84-activities.md`.

## Branch

`feat/eg-84-activity-options`, from `dev` (39d8eca), in the worktree
`.claude/worktrees/eg-84-activity-options`.

## Status

Done; committed on the branch and merged into `dev` (the merge commit is in
Levy's report). No migration.

## Brief

As given by Levy (2026-12-28), in short. Each list built from the same rule
functions Round 1 uses on save, never a copy:

1. `GET /api/activities/create-options` for the current user: the owners they
   may choose and whether one is required; the events they may link (id, name,
   first date; none for vendor admins; `?q=`; capped, for example at 50, most
   recent and upcoming first); the people they may add (no emails). The plan
   gate as on the feed.
2. `GET /api/activities/:id` gains `moneyAccessOptions` for tenant admins:
   every event admin eligible for a grant on it, and whether they have it.
3. `member-options` on an activity keeps working, without those already on it.

## Decisions

2026-12-28, by Claude within the brief:

- **The save's checks became the lists' filters.** Two of them were yes or no
  questions asked beside a separate query. Each is now one filter,
  `linkableEventsWhere` and `ownableSpacesWhere`
  (`activity-access.util.ts`), that the save and the list both query with.
  `addablePeopleWhere` already was. The grant's rule is one function,
  `mayHaveMoneyAccess` (`activity.service.ts`), asked by the grant and the
  options.
- **Every event the save takes is listed**, so drafts, cancelled and past
  ones too; archived ones never.
- **Order:** events not over yet (ending today or later, South African date),
  the soonest first; then past ones, the latest first; then those with no
  days. At most 50, so what is to come is never pushed out by the past.
- **`q` searches the events only**, by name: every word, any case. The other
  lists come whole either way.
- **`moneyAccessOptions` is in every detail**, so also in the answer to a
  change: giving or taking access answers with the new `hasAccess`.

## Changes

`src/modules/activity/`: `activity-access.util.ts`, `activity.repository.ts`,
`activity.service.ts`, `activity.router.ts`, `activity-input.util.ts`
(`readSearch`), `activity.types.ts`. New test file
`tests/activity/activity-options.test.ts`. `STEERING.md`: the index line and
the rule on who sees and manages an activity.

### For the frontend

`GET /api/activities/create-options?q=` (every role; 403
`EVENT_CALENDAR_NOT_ON_PLAN` without the plan):

```
{ owners: [{ type: ORGANISATION | VENDOR, vendorSpaceId, name }],
  ownerRequired,
  linkableEvents: [{ id, name, firstDate }],
  memberOptions: [{ userId, name, role }] }
```

- `owners`: the organisation first (`vendorSpaceId` null), then vendors by
  name. Send the chosen `vendorSpaceId`. `ownerRequired` is true for vendor
  admins: the organisation isn't offered and leaving the owner out is a 422.
  A vendor admin with no vendor gets an empty list and can't make one.
- `linkableEvents`: `firstDate` is `YYYY-MM-DD`, or null with no days. At
  most 50: when 50 come back there may be more, found with `q`.
- `memberOptions`: people are added after the activity is made, with
  `POST /api/activities/:id/members`.

`GET /api/activities/:id`, for tenant admins only (absent otherwise):

```
moneyAccessOptions: [{ userId, name, hasAccess }]
```

`moneyAccess` stays: everyone with a stored grant. Someone who no longer
manages the activity is in it but not in the options, and their grant counts
for nothing.

`GET /api/activities/:id/member-options` is unchanged.

## Tests

New, `tests/activity/activity-options.test.ts` (28 tests):
- For a tenant admin, a locked and an unlocked event admin and a vendor admin:
  each list is exactly theirs, with no email; then every owner, event and
  person there is, in the organisation and out of it, is sent to the save, and
  it accepts exactly those listed. `member-options` is the same people,
  without those already on the activity.
- The events' order, first dates, cap, search, and the South African day.
- `moneyAccessOptions` against the grant itself, for everyone on five sorts of
  activity, with `hasAccess` before, after and once taken back; absent for
  event and vendor admins.
- The plan (403 for every role) and the feature switch (404).

**Revert-and-fail:** 32 changes, each breaking one rule, and all 32 caught:
among them each list, and each save, no longer asking the shared rule.

**Full suite** (2026-12-28, four shards on their own databases, on mains power,
kept awake, no sleep events), on the final code: all 254 files ran, 2,851
passed, 10 skipped (the opt-in performance tests), and only the 2 known
db-guard failures. `npm run db:check-drift`: no drift. Test `.env` with no real
keys, on local databases only.

## Open items / next

- The frontend's copy of `STEERING.md` and this changelog are to be synced
  (this round worked in the backend only).
- Round 2: the frontend, using these options.
