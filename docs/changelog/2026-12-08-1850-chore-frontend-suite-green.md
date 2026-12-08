# Chore: the frontend's full suite green

## Ticket and round

Chore, frontend: make the full `ng test` run pass with no failures. Two
known failures: privacy-policy.spec (still expects Twilio) and
guest-detail-modal.spec (dates a day late after a spec leaves another time
zone behind).

## Branch

`chore/frontend-suite-green`, from `dev` (fd65d2e, up to date with
origin). Worked in a git worktree at `eventgenie-front/tmp/suite-green`
(ignored by the repo, node_modules junctioned in), because other frontend
sessions were open; the main checkout was left on `dev`, clean. Upstream
unset, so a bare push can't reach `dev`. Nothing committed.

## Status

Done, not committed: both known failures fixed. Full suite: run 1 had 5
failures (check-in / online-days timeouts, see Tests), run 2 none; the
timeouts are an open item.

## Brief

As given (2026-12-08), summarised:

- Branch `chore/frontend-suite-green` from an up-to-date dev (a worktree
  under `eventgenie-front/tmp/` if the main checkout is busy). Start this
  changelog and its index line.
- 1. privacy-policy.spec.ts still expects "Twilio:" though the page names
  SMSPortal (733945d). Read the page, update the spec to match it exactly;
  check nothing else in the spec or the page names Twilio. Revert-and-fail:
  Twilio back in the page, the spec fails.
- 2. guest-detail-modal.spec.ts shows dates a day late when other spec
  files leave a different zone set (e.g. Pacific/Auckland). Find every spec
  that changes the zone and how each sets it back; fix at the source (each
  restores after itself, even when a test fails); if the setup allows, pin
  Africa/Johannesburg for the whole suite in the test config. Don't change
  guest-detail-modal's expectations. Prove it: guest-detail-modal right
  after the Auckland spec(s), in the order that failed, now passes;
  revert-and-fail: remove one restore, the failure returns.
- 3. Full suite twice, on mains power with the PC and screen kept awake: 0
  failures both times. Timeouts in check-in, check-in.stats or online-days
  count as failures; if they appear, report how long and why, but don't
  change their timeouts here.
- Sync to the backend by the STEERING rule (a `docs/chore-frontend-suite-green`
  branch from dev, the changelog file and index line, cmp and SHA-256 on
  STEERING.md and every changelog file). Commit in neither repo.

## Audit summary

- **Twilio**: in `src/`, only `privacy-policy.spec.ts` line 178 still named
  it (`'Twilio:'` in the Data Sharing provider list); the page
  (`privacy-policy.html`, section 9) lists `SMSPortal:` second. Nothing in
  the page, `public/`, `seo/`, `scripts/`, `design/`, `firebase.json` or the
  README names Twilio. `terms-of-service.spec.ts` names it only to assert it
  is absent (unchanged).
- **Specs that change the zone**: three, all through `process.env['TZ']`:
  - `core/models/event-display.util.spec.ts`: Johannesburg, Los Angeles,
    Auckland, UTC per test (each test ends on UTC);
  - `features/public/rsvp/guest-tabs.util.spec.ts`: the same four, ending
    on UTC;
  - `features/public/rsvp/program-tab/program-tab.spec.ts`: UTC, then Los
    Angeles, Johannesburg, **Auckland** (ends on Auckland: the leak in the
    brief).
  Each saved `process.env['TZ']` at describe time and, in `afterEach`,
  deleted `TZ` when it had been unset (always, in a normal run) or assigned
  it back otherwise. No spec mocks `Intl` or the zone any other way;
  `vi.useFakeTimers` / `setSystemTime` / `Date.now` spies (many specs) move
  the clock, not the zone. `scheduled-reminders` and
  `private-control-center.scheduled` pass `timeZone` as response data only.
- **Root cause: deleting `TZ` doesn't put the zone back.** On this machine
  (Node 24.22.0, Windows), `delete process.env.TZ` after
  `process.env.TZ = 'Pacific/Auckland'` leaves the process in Auckland
  (`Intl` resolved zone and `getTimezoneOffset` both still Auckland);
  assigning a zone by name does switch it. So the three `afterEach`
  restores looked right and did nothing. The Angular vitest runner sets
  `isolate: false` (`@angular/build` unit-test runner, `plugins.js`), so
  spec files share a worker, and the next file ran in whatever zone the last
  one ended on.
- **The test config allows a pin**: the `@ngx-env/builder:unit-test` target
  takes `setupFiles`, run before every spec file (confirmed below: it
  re-runs per file under `isolate: false`).
- **Reproduced before the fix**: `program-tab.spec` then
  `guest-detail-modal.spec` in one worker (a temporary ordered vitest config
  in the ignored `tmp/`): 6 of guest-detail-modal's 9 tests failed, each a
  day late ("Accepted on 23 Oct" for 22 Oct; "31 Dec 2025" for 30 Dec 2025).

## Decisions

- 2026-12-08 (Claude, within the brief): restore by assigning the zone that
  was in force before the test, by name (`Intl…resolvedOptions().timeZone`,
  captured in `beforeEach`), never by deleting `TZ`, in one shared helper
  used by all three specs, rather than patching each file's own copy.
- 2026-12-08 (Claude, within the brief): pin the suite to
  Africa/Johannesburg in a setup file (`src/test-setup.ts`, angular.json
  `test.options.setupFiles`); it runs before every spec file, so a file
  starts in South African time whatever ran before it.
- 2026-12-08 (Claude): privacy-policy.spec also asserts the page names
  Twilio nowhere (as terms-of-service.spec already does), so a stray
  mention outside the provider list fails too.

## Changes

- `src/app/features/public/privacy-policy/privacy-policy.spec.ts`: the Data
  Sharing provider list expects `'SMSPortal:'` where it expected
  `'Twilio:'` (the page's order and wording); the same test now ends with
  `expect(text()).not.toMatch(/twilio/i)`.
- `src/app/core/testing/time-zone.testing.ts` (new, tests only):
  `SUITE_TIME_ZONE = 'Africa/Johannesburg'`; `setTimeZone(zone)`;
  `restoreTimeZoneAfterEach()`, which saves the zone in force before each
  test and assigns it back after each, passed or failed.
- `event-display.util.spec.ts`, `guest-tabs.util.spec.ts`,
  `program-tab.spec.ts`: `restoreTimeZoneAfterEach()` in place of the
  delete-or-assign `afterEach`; `setTimeZone(zone)` in place of assigning
  `process.env['TZ']`; their local `declare const process` removed. Their
  assertions are unchanged.
- `src/test-setup.ts` (new): `process.env['TZ'] = SUITE_TIME_ZONE`.
- `angular.json`: `test.options.setupFiles: ["src/test-setup.ts"]`.
- `tsconfig.spec.json`: includes `src/test-setup.ts`; `tsconfig.app.json`:
  excludes it.
- `guest-detail-modal.spec.ts` and every page: unchanged.

## Tests

`tsc -p tsconfig.spec.json --noEmit` and `tsc -p tsconfig.app.json
--noEmit`: clean.

privacy-policy.spec (alone):

| Run | Result |
|---|---|
| Fixed | 17 passed |
| R1: page's `<strong>SMSPortal:</strong>` back to `Twilio:` | 1 failed, 16 passed: the provider list (expected `SMSPortal:`, received `Twilio:`) |
| R2: list left as SMSPortal, "Twilio." added to the page's last Data Sharing paragraph | 1 failed, 16 passed: `not.toMatch(/twilio/i)` |

The page restored with `git checkout` after each; `git status` clean of it.

Time zone, `program-tab.spec` then `guest-detail-modal.spec`, one worker,
that order (temporary ordered vitest config in the ignored `tmp/`,
`maxWorkers: 1`, `fileParallelism: false`, a sequencer taking the order
given):

| Run | Suite pin | program-tab restore | Result |
|---|---|---|---|
| Before the fix (dev's code) | none | delete-`TZ` restore | 6 failed, 8 passed (guest-detail-modal a day late) |
| Fixed | on | on | 14 passed |
| A | off (`setupFiles: []`) | on | 14 passed: the restore alone fixes it |
| B (revert-and-fail) | off | removed | 6 failed, 8 passed: the same six, a day late |
| C | on | removed | 14 passed: the pin alone fixes it too |

angular.json and program-tab.spec put back after A–C; no proof marker left.

Full suite (`ng test --watch=false --reporters=verbose`, from PowerShell,
twice, one after the other). Mains power checked first: the laptop was on
battery (46%, then 32%) and the run waited until Levy plugged the charger in
(power line Online, charging, 44%). Each run went in a PowerShell process
holding `SetThreadExecutionState(ES_CONTINUOUS | ES_SYSTEM_REQUIRED |
ES_DISPLAY_REQUIRED)` for its whole length; power read Online at start and
end of both.

| Run | Started (SAST) | Wall | Result |
|---|---|---|---|
| 1 | 19:59:49 | 54 s (vitest 36.3 s) | **5 failed**, 2927 passed (2932), 3 of 275 files |
| 2 | 20:01:55 | 44 s (vitest 26.9 s) | **0 failed**, 2932 passed, 275 of 275 files |

privacy-policy.spec (17) and guest-detail-modal.spec passed in both runs.

Run 1's five failures, all timeouts in the files the brief names:

| Test | Run 1 | Alone | Run 2 |
|---|---|---|---|
| online-days.organiser: the day picker says "Online" … | 5012 ms (test timeout, 5 s) | 502 ms | 205 ms |
| online-days.organiser: the banner of a one-day online event says "Online" | 5016 ms (test timeout) | 256 ms | 221 ms |
| check-in: collapsed: no panel … | 10014 ms (beforeEach hook timeout, 10 s) | 522 ms | 302 ms |
| check-in.stats: the numbers are unchanged … | 10015 ms (beforeEach hook timeout) | 563 ms | 228 ms |
| check-in.stats: the headline reads "3 arrived · 2 expected" | 2 ms (failed after the hook timeout above) | 247 ms | 234 ms |

Why: each time it is the wait for `CheckIn`'s first render
(`await fixture.whenStable()`, in the spec's `beforeEach` or its
`checkIn()` helper) that never finishes, not a slow test: the same tests take
0.2–0.6 s alone (the three files together, 13 passed, 3.2 s) and in run 2,
and every other test in those files took 0–2.3 s in run 1. The services are
stubbed with `of(...)` and nothing else in `CheckIn`'s first render is
asynchronous, so the likeliest cause is state left in the shared worker by an
earlier spec file (`isolate: false`), for example timers still faked, which
`whenStable()` would wait on for ever. Not traced to a file in this chore;
their timeouts unchanged, as the brief says.

## Open items / next

- **The brief's "0 failures both times" was not met**: run 1 had the five
  check-in / online-days timeouts above; run 2 was fully green. Next: find
  which spec file leaves the worker in a state where `CheckIn`'s
  `whenStable()` never settles (log `vi.isFakeTimers()` and the file order
  per worker at the start of these three files, then run the suspect before
  them in one worker, as the time zone proof did); fix that file's cleanup,
  not these timeouts.
- privacy-policy and the time zone leak: no failures left.
