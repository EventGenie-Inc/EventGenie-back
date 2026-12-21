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

Committed by Levy (f2b2403), merged into dev (f69f863). Follow-up (below,
2026-12-08): the check-in hang found and fixed, with a second leak the runs
turned up; three full runs green. Done, not committed.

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
  (2026-12-08, follow-up: found and fixed; it was a real network request,
  not a leaking file. See Follow-ups.)
- privacy-policy and the time zone leak: no failures left.

## Follow-ups

### 2026-12-08, 20:30: the check-in hang

**Brief** (as given, summarised): on `chore/frontend-suite-green`, with
origin dev pulled in first. 1. Find the leaking spec: run the check-in spec
with each spec file that runs before it in the same worker (bisect if
needed) until the hang reproduces reliably; name the file and what it leaves
behind. 2. Fix at the source: that spec restores what it changed after each
test, even on failure; and a safety net in `src/test-setup.ts` that, after
every test, restores real timers and clears pending timers and mocks, as
long as no spec relies on carrying them across tests (check, report any).
3. Prove it: the reproducing order passes; revert-and-fail by removing the
fix and the safety net, the hang returns. 4. Full suite three times, on
mains power, PC and screen awake: 0 failures in all three. A follow-ups
section here, synced to the backend on `docs/chore-frontend-suite-green-followup`
from dev. Commit in neither repo.

**Branch**: `chore/frontend-suite-green`, fast-forwarded to origin/dev
(f69f863, which merges f2b2403, this round's commit); same worktree. Backend
`dev` at 469c201.

**Mismatch with the brief**: the check-in hang was not a leaking spec.
Logging, per worker, every spec file in order and what each left behind
(fake timers, swapped timer or browser globals, visibility) over a run where
the hang happened (10 failures, three workers): every file ended with real
timers and nothing swapped that matters, and no spec file ran before the
check-in files in all three workers. So no one file's leftovers could
explain it, and bisecting the order had nothing to find.

**The cause**: the three specs that hang render `CheckIn` with an event that
has no `plan`, so `CheckIn.loadTenantPlan()` asks `TenantSelfService.ensureLoaded()`,
which sends a **real** `GET https://dev.api.e-velope.co.za/api/tenants/me`
from jsdom: `HttpClient` is `providedIn: 'root'` in Angular 21, so with no
`provideHttpClient` in the test it still resolves, with the real XHR backend.
The app is zoneless, an HTTP request counts toward stability, and
`fixture.whenStable()` waits for it. Logged over a full run: those three
files made all 10 of the suite's real requests (nothing else made any), each
failing with status 0 after 196 to 736 ms (the first in a file slowest:
DNS, TLS). On a loaded machine, or with slow DNS, one takes longer than the
5 s test timeout (`checkIn()` helper, online-days) or the 10 s hook timeout
(`beforeEach`, check-in, check-in.stats): the hang. Which run it hit depended
on the network, not the file order; `check-in.scan-option.spec`, which stubs
`TenantSelfService`, never hung.

**Reproduced reliably**: a diagnostic setup file (temporary, in the ignored
`tmp/`) that holds back a request to the API for 12 s, as a slow network
would: check-in, check-in.stats and online-days run alone fail 10 of 13
every time, the same tests and timeouts as the full runs (5 s, 10 s).

**A second leak the runs turned up**: the first set of three full runs
(f1 to f3, after the hang fix) had run f3 fail 12 tests: 11 in
`subscription.custom-tier.spec`, 1 in `team-page.spec`. That one is a
leaking spec. **`subscription.payments.spec`** leaves sessionStorage behind:
its `start()` clears it before each test but nothing clears it after, and
its last test presses "Update Card", which stores the card-return mark
(`eg.cardUpdateReturn`, `markCardUpdateStarted`). sessionStorage belongs to
the worker's jsdom, so the next spec file in that worker inherits it: the
next Subscription page takes the mark and posts `/api/subscriptions/verify`,
which `subscription.custom-tier.spec` doesn't expect; its bare
`afterEach(() => http.verify())` throws, TestBed is never reset, and every
later test in that file, and the first of the next file (`team-page`), fails
"Cannot configure the test module when the test module has already been
instantiated". Reproduced every time: payments, then custom-tier, then
team-page, in one worker (ordered vitest config in `tmp/`): 12 failed, the
same 12.

**Decisions**

- 2026-12-08 (Claude): fix the real cause (a test reaching the network)
  rather than a leaking file, as STEERING's "verify, don't assume" asks; the
  brief's prescribed timer and mock safety net added as well, as it asked.
- 2026-12-08 (Claude): the three specs stub `TenantSelfService`
  (`ensureLoaded: () => of(null)`), as `check-in.scan-option.spec` does;
  `null` is "plan not known", what these tests already got when the real
  request failed, so their assertions are unchanged.
- 2026-12-08 (Claude, beyond the brief's list, same purpose): the safety
  net also refuses real network requests (a test that sends one fails,
  naming it) and empties sessionStorage and localStorage after every test,
  since those were the two things that actually leaked.
- 2026-12-08 (Claude): `subscription.custom-tier.spec` uses
  `verifyThenReset` like the rest, so one open request fails one test, not a
  file and a half.

**Changes**

- `check-in/check-in.spec.ts`, `check-in/check-in.stats.spec.ts`,
  `online-days.organiser.spec.ts`: `{ provide: TenantSelfService, useValue:
  { ensureLoaded: () => of(null) } }` beside the `CheckInService` stub.
- `tenant-shell/subscription/subscription.payments.spec.ts`: `afterEach` is
  `verifyThenReset(http, { cleanup })`, the cleanup (always run, even when
  verify throws) destroying the fixture, putting real timers back and
  `sessionStorage.clear()`.
- `tenant-shell/subscription/subscription.custom-tier.spec.ts`:
  `afterEach(() => verifyThenReset(http))` in place of `http.verify()`.
- `src/test-setup.ts`, after every test (it runs after the spec's own
  `afterEach`): `vi.clearAllTimers()`, `vi.useRealTimers()`,
  `vi.clearAllMocks()`, `vi.restoreAllMocks()`, sessionStorage and
  localStorage emptied. And a network guard, installed once per worker: an
  XHR `send` or a `fetch` to anything but a `data:` or `blob:` URL is
  refused at once (it throws / rejects, so nothing waits on it), and the
  test that sent it fails: "This test reached the real network (GET …).
  Stub the service, or provide HttpClientTesting."

**Did any spec rely on carrying timers, mocks or storage across tests?**
None. Checked first: no spec sets fake timers or a `vi.spyOn` spy in
`beforeAll` or at module level; 14 specs share a `vi.fn()` across their
tests (toast, reporter, leave), whose implementations clearing keeps; two
stub `localStorage` in `beforeAll` (guest-rsvp-page.reveal, .theme). Then
a full run with the net on: 2932 passed, 0 failed; and three more below.
No spec other than the three above reached the network.

**Tests**

`tsc -p tsconfig.spec.json --noEmit` and `tsc -p tsconfig.app.json
--noEmit`: clean.

The check-in hang: check-in, check-in.stats, online-days, with the request
to the API held back 12 s (slow network):

| Run | Spec fix | Safety net | Result |
|---|---|---|---|
| Before | none | none | 10 failed, 3 passed: 5 s and 10 s timeouts; 10 real requests |
| Fixed | on | on | 13 passed; 0 real requests |
| R1 (revert-and-fail) | removed | removed | 10 failed: the hang, 5 s and 10 s timeouts |
| R2 | removed | on | 10 failed in 6–474 ms, each "This test reached the real network (GET https://dev.api.e-velope.co.za/api/tenants/me)" (run without the 12 s hold: the hold sat outside the guard) |
| R3 | on | removed | 13 passed, even with the slow network; 0 real requests |

The sessionStorage leak: subscription.payments, then
subscription.custom-tier, then team-page, one worker:

| Run | Spec fix (payments cleanup, custom-tier `verifyThenReset`) | Storage clearing in the net | Result |
|---|---|---|---|
| S1 (revert-and-fail) | removed | removed | 12 failed (11 custom-tier, 1 team-page): open `POST …/subscriptions/verify`, then "already instantiated" |
| S2 | removed | on | 44 passed |
| Fixed / S3 | on | on / removed | 44 passed / 44 passed |

All files put back after each run and checked byte for byte against a copy
of the fix; no proof marker left.

Full suite (`ng test --watch=false --reporters=verbose`), each in a process
holding `SetThreadExecutionState(ES_CONTINUOUS | ES_SYSTEM_REQUIRED |
ES_DISPLAY_REQUIRED)`, power line Online at start and end of every run:

| Run | Code | Started (SAST) | Wall | Result |
|---|---|---|---|---|
| Diagnostic d2 | before the fix, logging on | not recorded | vitest 62.7 s | 10 failed: the check-in hang (three workers) |
| Diagnostic d3, d4 | before the fix, network logging | not recorded | vitest 33.7 s, 36.0 s | 0 failed (the network was quick) |
| Check | hang fix + timer/mock net | 20:41:26 | 52 s | 0 failed, 2932 passed |
| f1, f2, f3 | same | 20:45:44, 20:46:52, 20:47:52 | 68, 60, 54 s | 0, 0, **12 failed** (the sessionStorage leak, above) |
| **g1** | final | 20:53:00 | 55 s | **0 failed**, 2932 passed, 275 files |
| **g2** | final | 20:53:55 | 54 s | **0 failed**, 2932 passed, 275 files |
| **g3** | final | 20:54:50 | 54 s | **0 failed**, 2932 passed, 275 files |

**Open items / next**

- Other things a spec file can still leave in the shared worker and the net
  doesn't put back: DOM nodes added to `document.body`, `window.matchMedia`
  (guest-rsvp-page.reveal.spec left it replaced in the logged runs, harmless
  so far), the router's and `history`'s URL. Not seen to fail anything.
- The vitest hook timeout (10 s) and test timeout (5 s): unchanged.
