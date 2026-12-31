# Load test (EG-80)

A stadium-sized load test on one laptop: the backend and Postgres in Docker at
production's sizes, k6 outside Docker playing the buyers and scanners, and
fakes for Paystack, Resend and Firebase. Free, and safe to run at any time.

**It can't reach anything real.** The containers sit on an internal Docker
network with no route to the internet, every key is made up, and the k6
scripts refuse any address but `http://127.0.0.1:8088`. The backend's switches
(`LOAD_TEST=1` and the four beside it) stop a deployed server from starting:
`src/shared/load-test/load-test.config.ts`.

## Before the first run

- Docker Desktop, running, with 12 GB or more for it (`docker info`).
- `winget install k6 --source winget`, then open a new terminal.
- The laptop on mains with its lid open. The runner checks the power, keeps
  the laptop awake, and marks a run it slept through, or that lost mains power,
  as one to discard.

## Commands

From the repo's root. Each run starts from a freshly seeded database.

| Command | What it does |
|---|---|
| `node load-test/run.mjs a --size cold` | The on-sale rush, database at 0.25 vCPU / 1 GB |
| `node load-test/run.mjs a --size warm` | The on-sale rush, database at 2 vCPU / 8 GB |
| `node load-test/run.mjs b` | 100 tickets left, 2,000 buyers at once |
| `node load-test/run.mjs c` | The door: 1,000 scans a minute for 20 minutes, and after each green "how many are in?", as the site's scanner asks from Round 3b on |
| `node load-test/run.mjs c-ramp` | The door, raised by 1,000 a minute until it breaks |
| `node load-test/run.mjs roster` | Every heavy page and download of an organiser with 95,000 tickets, one after the other, and one ticket checked in by hand and undone: how long each took, how long it held the server, and how long everyone else waited |
| `node load-test/run.mjs cpu` | The backend's CPU and database statements per request, route by route, one at a time |
| `node load-test/run.mjs up` | Only seed and start, at `http://127.0.0.1:8088` |
| `node load-test/run.mjs down` | Stop, and delete the containers and the database |

- `--size cold` or `--size warm` (the default) works with every one of them.
- **After changing `src/`, add `--build`**, or the last build is what's tested.
- `--env NAME=value` (repeatable) changes a scenario: `BUYERS`, `MINUTES`,
  `FIRST_MINUTE`, `EXTRA_MINUTES`, `MAX_VUS`, `START` (a); `BUYERS`, `START` (b);
  `SCANS_PER_MINUTE`, `MINUTES`, `RAMP_STEP`, `RAMP_MINUTES` (c); `COUNTS=0` (c),
  the scans alone. A short try:
  `node load-test/run.mjs a --env BUYERS=300 --env MINUTES=2 --env FIRST_MINUTE=60`.
- `--env BROWSER=1` (a, b): with the event page, buyers ask for the feature flags,
  as the site does before it shows any tickets.
- `--env START=quote` or `--env START=checkout` begins buyers at that step.
  When the event page is what breaks, it shows what breaks next.
- `--env PAST_FIRST_BREAK=1` (a) carries on until half the requests fail, to
  see what breaks after the first thing does.
- `--env NEVER_RETURNS=1` (a, b): buyers pay and close the tab, so only a
  webhook or the backend's own check with Paystack can give them their tickets.
- `RETRIES=3` (`--env`) is how often a buyer or scanner told "busy" (503 with
  `Retry-After`) tries again before it counts as failed.
- `ROUNDS=10` before `roster` asks for each page ten times instead of three.
- `cpu` takes, before the command, `CPU_ROUTES="event page,quote"` (only
  these), `CPU_DOOR_LIST=0` (skip the door list) and `CPU_PROFILE=1` (write a
  profile too).
- `BACKEND_IMAGE=name:tag` before the command runs another build of the
  backend, to compare before and after.
- `DATABASE_POOL_MAX`, `DATABASE_POOL_WAIT_MS` and `DATABASE_BUSY_AFTER_MS`
  before the command change the backend's database connections.
- `FIREBASE_DOWN=1` before the command: Google stops answering once the server is up.
- `EMAILS=wait` before the command waits for the email queue to empty.
- The fakes are changed with ordinary environment variables before the
  command: `PAY_MIN_MS`, `PAY_MAX_MS`, `WEBHOOK_DELAY_MS`, `WEBHOOK_RETRY_MS`,
  `WEBHOOK_TRIES` (6), `PAYMENT_FAILURE_RATE` (0.03, cards declined),
  `WEBHOOK_LOST_RATE` (0, webhooks never sent), `VERIFY_FAILURE_RATE` (0,
  verifies answered 503), `RESEND_PER_SECOND` (10, Resend's limit for a
  team), `FIREBASE_LOOKUP_MS` (50). `PG_MAJOR` changes Postgres's version
  (17; run `down` first).

## Reading the results

Each run writes `results/<date>-<scenario>-<size>.md` to read, `.json` with
every sample, `.k6.json`, k6's own summary, and `.k6.log`, its warnings. None
is committed.

- **Laptop CPU spare** comes first: near 0%, the laptop was the limit and the
  run says nothing about the server.
- **"failed"** is a 5xx, no answer in 30 seconds, or a refusal nobody expected.
  Sold out (409) is an answer, not a failure, and so is "busy" (503 with
  `Retry-After`) as long as a later try is served: those are counted apart.
- **The times** are what the caller waited, timeouts included (our `took`; k6's
  own `http_req_duration` counts a timed-out request as 0).
- **"requests waiting for one"** is the queue for the backend's database
  connections (20). A queue with idle Postgres CPU means locks or the pool, not a
  small database.
- **Checks** compare the database with itself and with what the fake Paystack
  was paid. Everything named `...Wrong`, `...Twice`, `...Over...` or
  `paidButNotConfirmed` (paid, with neither tickets nor a refund asked for)
  should be 0 (or, for `highestSoldPlusHeldOverStock`,
  not above 0).

## What is different from production

- The database is reached over plain TCP with the `pg` driver, not Neon's
  WebSocket one, and is a fraction of a millisecond away. Both use the
  same pool settings (`src/shared/prisma/database-pool.ts`). Every extra millisecond in production adds to each query,
  and to how long each lock is held.
- Neon keeps its data on remote storage and caches it locally; here it is the
  laptop's disk and the container's page cache.
- A laptop CPU is not Render's. Compare runs with each other first, and confirm
  the absolute numbers on staging.
- PgBouncer runs Neon's published settings (`pgbouncer/pgbouncer.ini`).

## The files

- `run.mjs`: the one command above.
- `docker-compose.yml`, `Dockerfile`: the stack. nginx stands for Render's proxy.
- `backend/preload.mjs`: loaded beside the backend, only here: event-loop
  delay, the connection pool, CPU profiles.
- `fakes/server.mjs`: Paystack (with signed webhooks), Resend, Firebase.
- `seed/seed.mjs`: the organisation "FNB Load Test", "Stadium Night" on sale,
  its copy with 95,000 tickets issued, 5 organisers and 100 scanners.
- `cpu.mjs`: the `cpu` command.
- `k6/`: the scenarios.
