# Ticket 18, upcoming events and vendors on the public website: Round 3a (backend), Edit event saves the website switch

## Ticket and round

Ticket 18: e-velope's public website shows upcoming events and vendors.
Round 3a, backend: Edit event saves "Show on e-velope's website" with the
rest of the event, in its one all-or-nothing request.

## Branch

`feat/ticket-18-full-update-website`, from `dev` (2133ce2, up to date with
`origin/dev`), in its own worktree.

## Status

Done. Committed and merged into `dev` from the worktree, as the brief asks.

## Brief

As given (2026-12-26), in short.

1. `PUT /api/events/:id/full` accepts an optional `showOnWebsite` (omitted =
   unchanged). It applies exactly the `PUT /website` rules, in the same
   transaction as the rest of the update, all or nothing: 422
   `EVENT_WEBSITE_PUBLIC_ONLY` when the resulting event is Private; the
   public-events-off refusal; 403 `EVENT_WEBSITE_NOT_ON_PLAN` from the
   organisation's own plan; off always allowed; on creates the share token
   if there is none. Going Private in the same request clears it, as today.
   The rule shared with `PUT /website` (one function), not a copy.
2. The answer includes `showOnWebsite`.

**Tests** (revert-and-fail): on, off and omitted; each refusal, with nothing
else saved; Private plus website on in one request refused; the share token
created once; event admins on their assigned events only; `PUT /website`
unchanged. The full suite (only the 2 known db-guard failures) and `npm run
db:check-drift`. No migration expected; stop and report if one is needed.

## Audit summary

- `PUT /website`'s rule was written inside `eventSwitchesService`, with two
  writes outside any transaction, so it couldn't be shared as it stood.
- The full update checks every part first, then writes in one transaction
  under the event's row lock, with a step right after the event row
  (used for the cover): the switch fits there, after a new visibility.
- The answer is `GET /api/events/:id`'s, which already has `showOnWebsite`.
- No migration needed: the column and the share token exist.

## Decisions

- 2026-12-26 · Levy · The brief's decisions above.
- 2026-12-26 · Claude (for Levy to confirm), details:
  - **Where it goes:** `event.showOnWebsite`, beside `event.visibility`, not
    at the top level of the body, where every key is a whole part. A
    top-level `showOnWebsite` is ignored, like any other unknown key.
  - **`publicWebsite` off:** `PUT /website` is then 404, which can't be the
    answer of the whole form. Here only switching it on is refused (422,
    "Showing events on e-velope's website isn't available yet.", no code, as
    tickets are while `ticketing` is off); off, or the stored value re-sent,
    saves. A super admin is let through, as on `PUT /website`.
  - **On and Private in one request** is refused even when the switch was
    already on: the request asks for both. Left out, or sent as off, going
    Private clears it.
  - **Order:** the visibility's own refusals (plan, ticket sales) come
    before the switch's.

## Changes

- **`src/modules/event/event-switches.service.ts`**: the rule as
  `parseShowOnWebsite`, `planWebsiteSwitch` (checks, writes nothing) and
  `applyWebsiteSwitch` (writes, in a transaction when given one);
  `PUT /website` calls them, its answers the same.
- **`src/modules/event/event.repository.ts`**: `setShowOnWebsite` and
  `ensureShareToken` take an optional transaction.
- **`src/modules/event-full-update/`**: `event.showOnWebsite` in the types;
  the service plans it after the event's own checks and writes it in the
  save's transaction, right after the event row.
- **`STEERING.md`**: the full update's body and rules, a project rule, the
  index line.
- No migration, no new route. `PUT /api/events/:id` still ignores
  `showOnWebsite`.

## Tests

New: `tests/event-full-update/ticket-18-full-update-website.test.ts` (20):

- on with the rest of the edit, the switch alone, off, left out, the stored
  value re-sent (nothing written); off always allowed (off the plan, the
  features off, a private event); a lapsed plan re-sending on saves;
- the visibility the save leaves: public and on together saved; private and
  on together refused (whether it was on or off); going private clears it;
- each refusal compared with `PUT /website`'s own answer on the same event
  (status, code, words), the event, its days and hub row for row unchanged:
  private, `publicEvents` off, the plan (a custom plan; a Large Event Pass
  doesn't give it); not true or false; `publicWebsite` off;
- one transaction: another part refused, a later write failing, and the
  event made private between the check and the write all save nothing;
- the share token made once and kept, a shared one kept, none on off;
- an event admin on their assigned event only, another organisation 404, a
  vendor admin 403; `PUT /api/events/:id` still ignores it.

`PUT /website`'s own tests (`ticket-18-event-switches.test.ts`,
`ticket-18-share-token.test.ts`) pass unchanged.

**Revert-and-fail.** 26 mutations of the source, each alone, in copies of the
tree: 25 caught (each rule dropped or judged on the stored visibility, the
write outside the transaction, the lost race ignored, the switch alone not a
change, no token, a token replaced, who not recorded, left out read as off,
the assignment lock ignored, `PUT /website` writing nothing). One survives
by design: the private check removed, run against `PUT /website`'s tests,
because the write itself also refuses a private event with the same answer
(tested on its own); the full update's tests catch the same mutation.

**Checks.** `npx tsc --noEmit` clean. `npm run db:check-drift`: no drift.
Full suite (2026-12-26, 10:00 to 10:08 SAST, mains power, kept awake, a test
`.env` with no real keys): 240 files, 2,647 tests: 2,635 passed, 10 skipped,
2 failed, the known `tests/auth/db-guard.test.ts` pair. Run as four shards at
once, each on its own freshly migrated database, with
`tests/public-api/api-keys.test.ts` run alone after them: its 600-visitor
load test ran out of connections once beside three other groups, and passes
alone. The one sleep event is the PC leaving standby 2 seconds after the
start.

## Notes for the frontend

- **Request:** `PUT /api/events/:id/full` with
  `{ "event": { ..., "visibility": "PUBLIC", "showOnWebsite": true }, ... }`.
  Optional: leave it out for unchanged.
- **Answer:** `200 { status: 'ok', data }`, `data` exactly `GET
  /api/events/:id`'s, with `data.showOnWebsite` (boolean) and
  `data.visibility`. Re-baseline the form from it.
- **When the organiser picks Private**, send `showOnWebsite: false` or leave
  it out; Private with `true` is refused.
- **Refusals** (nothing is saved): 422 `EVENT_WEBSITE_PUBLIC_ONLY`, 403
  `EVENT_WEBSITE_NOT_ON_PLAN`, 422 `EVENT_WEBSITE_INVALID`, each
  `{ status: 'error', message, code }`; and two 422s with a `message` only
  (public events off; the website feature off).
- Hide the switch while `publicWebsite` is off, as in the control centre.

## Open items / next

- The frontend round: Edit event's switch, saved with the form.
- **Sync:** the frontend's `STEERING.md` copy gets this changelog's index
  line and the new project rule.
