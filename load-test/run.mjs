// The load test's one command (EG-80; README.md). Seeds the database, starts
// the stack at the chosen size, runs k6, watches everything while it runs,
// checks the database afterwards and writes load-test/results/<run>.{json,md}.
//
//   node load-test/run.mjs a --size cold      the on-sale rush
//   node load-test/run.mjs a --size warm
//   node load-test/run.mjs b                  the last 100 tickets
//   node load-test/run.mjs c                  the door, 20 minutes
//   node load-test/run.mjs c-ramp             the door, raised until it breaks
//   node load-test/run.mjs roster             the door list opened, then one ticket ticked by hand
//   node load-test/run.mjs cpu                the backend's CPU per request, route by route
//   node load-test/run.mjs up | down          only start (seeded) or remove it
// Any k6 setting: --env BUYERS=500 (repeatable). --build rebuilds the backend.
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createHmac, createSign, generateKeyPairSync } from 'node:crypto';
import http from 'node:http';
import path from 'node:path';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';
import { measureCpu } from './cpu.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const scenario = args[0];
const option = (name) => (args.includes(`--${name}`) ? args[args.indexOf(`--${name}`) + 1] : undefined);
const k6Env = args.flatMap((a, i) => (a === '--env' ? [args[i + 1]] : []));
const size = option('size') ?? 'warm';

// Neon: 0.25 CU is 0.25 vCPU and 1 GB; 2 CU is 2 vCPU and 8 GB.
const SIZES = {
  cold: { PG_CPUS: '0.25', PG_MEM: '1g', PG_EFFECTIVE_CACHE: '768MB' },
  warm: { PG_CPUS: '2', PG_MEM: '8g', PG_EFFECTIVE_CACHE: '6GB' },
};
const SEEDING = { PG_CPUS: '4', PG_MEM: '8g', PG_EFFECTIVE_CACHE: '6GB' };
const SCRIPTS = { a: 'a-on-sale.js', b: 'b-sell-out.js', c: 'c-door.js', 'c-ramp': 'c-door.js' };
if (![...Object.keys(SCRIPTS), 'roster', 'cpu', 'up', 'down'].includes(scenario) || !SIZES[size]) {
  console.error(readFileSync(fileURLToPath(import.meta.url), 'utf8').split('\nimport')[0]);
  process.exit(1);
}

// Stands for Google's signing key: made for this run, its public half served
// by the fake Firebase.
const googleKey = generateKeyPairSync('rsa', { modulusLength: 2048 });
process.env.FIREBASE_SIGNING_KEY = Buffer.from(googleKey.publicKey.export({ type: 'spki', format: 'pem' })).toString('base64');

const t0 = Date.now();
const log = (m) => console.log(`[${((Date.now() - t0) / 1000).toFixed(0).padStart(4)}s] ${m}`);
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const compose = (sub, env = {}, stdio = ['ignore', 'ignore', 'pipe']) =>
  execFileSync('docker', ['compose', '-f', path.join(here, 'docker-compose.yml'), ...sub], { env: { ...process.env, ...env }, stdio });
const BASE = 'http://127.0.0.1:8088';
const get = async (url, ms = 10_000, init = {}) => {
  const res = await fetch(BASE + url, { ...init, signal: AbortSignal.timeout(ms) });
  if (!res.ok) throw new Error(`${url}: ${res.status}`);
  return res.json();
};
const PG = 'evelope-load-test-postgres-1';
const sql = (text) => execFileSync('docker', ['exec', '-i', PG, 'psql', '-U', 'postgres', '-d', 'evelope', '-At', '-v', 'ON_ERROR_STOP=1'], { input: text, maxBuffer: 1 << 28 }).toString().trim();

if (scenario === 'down') { compose(['--profile', 'tools', 'down', '-v'], {}, 'inherit'); process.exit(0); }

// ── Before anything: mains power, k6, and the laptop kept awake ──
const powershell = (command) => execFileSync('powershell.exe', ['-NoProfile', '-Command', command]).toString().trim();
const power = powershell('Add-Type -A System.Windows.Forms; [System.Windows.Forms.SystemInformation]::PowerStatus.PowerLineStatus');
if (power !== 'Online') { console.error(`Plug the laptop in first (PowerLineStatus: ${power}).`); process.exit(1); }
const k6 = [process.env.K6, 'C:\\Program Files\\k6\\k6.exe'].find((p) => p && existsSync(p)) ?? 'k6';
if (SCRIPTS[scenario]) {
  try { execFileSync(k6, ['version'], { stdio: 'pipe' }); } catch { console.error('k6 is not installed. Run: winget install k6 --source winget'); process.exit(1); }
}
const children = [];
// Cleared, then set again, every 20 seconds: after a flicker of the mains or a
// moment's standby, Windows ignores a request that is only repeated.
const awake = spawn('powershell.exe', ['-NoProfile', '-Command',
  `$t = Add-Type -PassThru -Name P -Namespace W -MemberDefinition '[DllImport("kernel32.dll")] public static extern uint SetThreadExecutionState(uint f);'; while ($true) { foreach ($f in 2147483648, 2147483651, 3) { [void]$t::SetThreadExecutionState([uint32]$f) }; if (-not (Get-Process -Id ${process.pid} -ErrorAction SilentlyContinue)) { exit }; Start-Sleep 20 }`], { stdio: 'ignore' });
children.push(awake);
process.on('exit', () => children.forEach((c) => c.kill()));
const startedAt = new Date();

// ── The stack, from scratch ──
if (args.includes('--build')) { log('building the backend'); compose(['build', '--quiet', 'backend', 'pgbouncer']); }
log(`seeding (${scenario === 'b' ? '100 tickets left' : 'nothing sold yet'})`);
compose(['stop', '-t', '2', 'nginx', 'backend', 'fakes', 'pgbouncer']);
compose(['up', '-d', '--wait', 'postgres'], SEEDING);
compose(['run', '--rm', '--no-deps', 'seed'], { ...SEEDING, SEED_SOLD: scenario === 'b' ? '100-left' : 'none' }, 'inherit');
log(`starting at ${size}: Postgres ${SIZES[size].PG_CPUS} vCPU / ${SIZES[size].PG_MEM}, the backend 1 CPU / 2 GB`);
compose(['up', '-d', '--force-recreate', 'postgres', 'pgbouncer', 'fakes', 'backend', 'nginx'], SIZES[size]);
for (let i = 0; ; i++) {
  try { await get('/health', 2000); break; } catch (err) { if (i > 40) { compose(['ps', '-a'], {}, 'inherit'); compose(['logs', '--tail', '8', 'nginx', 'backend', 'pgbouncer'], {}, 'inherit'); throw err; } await wait(1000); }
}
// Code compiled and connections open, as on a server that has been up a while.
for (let i = 0; i < 40; i++) await get(`/api/public-events/${'a'.repeat(64)}`, 30_000);
sql('SELECT pg_stat_statements_reset(); SELECT pg_stat_reset();');
await get('/__lt/fakes/reset', 5000, { method: 'POST' });
log('ready');
if (process.env.FIREBASE_DOWN === '1') {
  // After the start: a server that has never reached Google has no keys.
  await get('/__lt/fakes/config', 5000, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ firebaseDown: true }) });
  log('Google no longer answers');
}
if (scenario === 'up') { log(`${BASE}; node load-test/run.mjs down to remove it`); process.exit(0); }

// A signed-in member: the Firebase ID token, signed as Google signs them, and
// the session token the backend gives after 2FA.
const part = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
const signIn = (uid, email, role) => {
  const now = Math.floor(Date.now() / 1000) - 10;
  const session = `${part({ alg: 'HS256', typ: 'JWT' })}.${part({ userId: uid, firebaseUid: uid, email, role, tenantId: 'ltorgfnb0000000000000000', iat: now, exp: now + 6 * 3600 })}`;
  const firebase = `${part({ alg: 'RS256', kid: 'load-test-key', typ: 'JWT' })}.${part({ iss: 'https://securetoken.google.com/evelope-load-test', aud: 'evelope-load-test', sub: uid, user_id: uid, email, auth_time: now, iat: now, exp: now + 6 * 3600, firebase: { identities: {}, sign_in_provider: 'password' } })}`;
  return {
    authorization: `Bearer ${firebase}.${createSign('RSA-SHA256').update(firebase).sign(googleKey.privateKey, 'base64url')}`,
    'x-session-token': `${session}.${createHmac('sha256', 'load-test-session-secret-not-a-real-one').update(session).digest('base64url')}`,
  };
};
const qrCode = (key, n) => { const id = `ltk${key}${String(n).padStart(17, '0')}`; return `EVT1.${id}.${createHmac('sha256', 'load-test-checkin-qr-secret-not-a-real-one').update(`EVT1|TICKET|${id}`).digest('base64url')}`; };

if (scenario === 'cpu') {
  const results = await measureCpu({ base: BASE, get, sql, signIn, qrCode, log });
  mkdirSync(path.join(here, 'results'), { recursive: true });
  const file = path.join(here, 'results', `${new Date(Date.now() + 2 * 3600e3).toISOString().slice(0, 16).replace(/[-:]/g, '').replace('T', '-')}-cpu.json`);
  writeFileSync(file, JSON.stringify(results, null, 1));
  const { profiles, ...figures } = results;
  console.table(figures);
  for (const [route, p] of Object.entries(profiles ?? {})) {
    console.log(`\n${route}`);
    for (const view of ['byOwner', 'byAppFile', 'byFunction']) console.log(`  ${view}: ${p[view].slice(0, 14).map((x) => `${x.name} ${x.percent}`).join(' | ')}`);
  }
  log(`written to ${file}`);
  process.exit(0);
}

// ── Watching ──
const samples = { containers: {}, backend: [], postgres: [], laptop: [], profiles: [] };
const at = () => Math.round((Date.now() - watchStart) / 100) / 10;
let watchStart = Date.now();
let watching = true;

const NAMES = ['backend', 'postgres', 'pgbouncer', 'nginx', 'fakes'];
const streams = NAMES.map((name) => {
  samples.containers[name] = [];
  const req = http.get({ socketPath: '//./pipe/dockerDesktopLinuxEngine', path: `/containers/evelope-load-test-${name}-1/stats?stream=true` }, (res) => {
    readline.createInterface({ input: res }).on('error', () => {}).on('line', (line) => {
      const s = JSON.parse(line);
      const cpu = s.cpu_stats.cpu_usage.total_usage - s.precpu_stats.cpu_usage.total_usage;
      const system = s.cpu_stats.system_cpu_usage - (s.precpu_stats.system_cpu_usage ?? 0);
      if (!s.precpu_stats.system_cpu_usage || system <= 0) return;
      samples.containers[name].push({ t: at(), cpus: Math.round((cpu / system) * s.cpu_stats.online_cpus * 1000) / 1000, memMb: Math.round((s.memory_stats.usage - (s.memory_stats.stats?.inactive_file ?? 0)) / 1048576) });
    });
  });
  req.on('error', () => {});
  return req;
});

const psql = spawn('docker', ['exec', '-i', PG, 'psql', '-U', 'postgres', '-d', 'evelope', '-At'], { stdio: ['pipe', 'pipe', 'ignore'] });
children.push(psql);
readline.createInterface({ input: psql.stdout }).on('line', (line) => { if (line.startsWith('{')) samples.postgres.push({ t: at(), ...JSON.parse(line) }); });
const PG_SAMPLE = `SELECT json_build_object('connections', count(*), 'active', count(*) FILTER (WHERE state = 'active'), 'idleInTransaction', count(*) FILTER (WHERE state LIKE 'idle in%'),
  'waitingOnLocks', count(*) FILTER (WHERE wait_event_type = 'Lock'),
  'oldestTransactionMs', coalesce(round(1000 * extract(epoch FROM max(clock_timestamp() - xact_start)))::int, 0),
  'waits', (SELECT json_object_agg(w, n) FROM (SELECT coalesce(wait_event_type || ':' || wait_event, 'running') w, count(*) n FROM pg_stat_activity WHERE state = 'active' AND backend_type = 'client backend' AND pid <> pg_backend_pid() GROUP BY 1) x),
  'stock', (SELECT json_object_agg(id, json_build_array("soldCount", "heldCount", "totalQuantity")) FROM "Ticket" WHERE "eventId" LIKE 'lteventsale%'),
  'days', (SELECT json_object_agg(d.id, json_build_array(c."soldCount", c."heldCount", d.capacity)) FROM "EventDayTicketCount" c JOIN "EventDay" d ON d.id = c."eventDayId" WHERE d."eventId" LIKE 'lteventsale%'),
  'emailsWaiting', (SELECT count(*) FROM "TicketOrderJob" WHERE status IN ('QUEUED', 'SENDING')))
  FROM pg_stat_activity WHERE backend_type = 'client backend' AND pid <> pg_backend_pid();`.replace(/\n\s*/g, ' ');
const every = (ms, fn) => { const loop = async () => { while (watching) { const s = Date.now(); await fn().catch(() => {}); await wait(Math.max(50, ms - (Date.now() - s))); } }; void loop(); };
every(2000, async () => { psql.stdin.write(PG_SAMPLE + '\n'); });
if (scenario !== 'roster') every(2000, async () => { const asked = Date.now(); const t = at(); const m = await get('/__lt/backend/metrics', 30_000); samples.backend.push({ t, answeredInMs: Date.now() - asked, ...m }); });

// The laptop itself: the hypervisor's own total counts Windows and Docker's
// VM together, which Task Manager's figure doesn't.
const typeperf = spawn('typeperf', ['\\Hyper-V Hypervisor Logical Processor(_Total)\\% Total Run Time', '-si', '1'], { stdio: ['ignore', 'pipe', 'ignore'] });
children.push(typeperf);
readline.createInterface({ input: typeperf.stdout }).on('line', (line) => { const m = /","([\d.]+)"/.exec(line); if (m) samples.laptop.push({ t: at(), busy: Math.round(Number(m[1]) * 10) / 10 }); });

const profile = async (seconds, label) => { const t = at(); const p = await get(`/__lt/backend/profile?seconds=${seconds}`, 120_000).catch(() => null); if (p) samples.profiles.push({ t, label, ...p }); };

// ── The run ──
await wait(3000);
watchStart = Date.now();
for (const list of [...Object.values(samples.containers), samples.backend, samples.postgres, samples.laptop]) list.length = 0;
const stamp = new Date(Date.now() + 2 * 3600e3).toISOString().slice(0, 16).replace(/[-:]/g, '').replace('T', '-');
const from = k6Env.find((e) => e.startsWith('START='))?.slice(6);
const name = `${stamp}-${scenario}-${size}${from ? `-from-${from}` : ''}${k6Env.includes('PAST_FIRST_BREAK=1') ? '-past-first-break' : ''}${process.env.WEBHOOK_LOST_RATE ? '-webhooks-lost' : ''}`;
mkdirSync(path.join(here, 'results'), { recursive: true });
const out = path.join(here, 'results', `${name}.k6.json`);
const leadIn = scenario === 'b' ? 15 : 0; // B's buyers connecting before they start
let k6Exit = null;
let k6Cpu = null;
let roster = null;

if (scenario === 'roster') {
  // Every page and button an organiser has for a 95,000-ticket event, one
  // after the other, while a health check is made every 20 ms: how long is
  // everyone else kept waiting, and what is the longest the event loop was
  // held? (Nothing else reads /metrics meanwhile: reading it starts it afresh.)
  const headers = { ...signIn('ltorganiser0000000000001', 'organiser1@loadtest.invalid', 'TENANT_ADMIN'), 'content-type': 'application/json' };
  let longest = 0;
  let done = false;
  const others = (async () => { while (!done) { const s = Date.now(); await fetch(`${BASE}/health`, { signal: AbortSignal.timeout(180_000) }).catch(() => {}); longest = Math.max(longest, Date.now() - s); await wait(20); } })();
  const event = `/api/events/${'lteventdoor'.padEnd(24, '0')}`;
  const day = `${event}/check-in/days/${'ltdaydoor'.padEnd(24, '0')}`;
  const ticketId = `ltkdoor${'5'.padStart(17, '0')}`;
  roster = {};
  const time = async (what, path, init = {}) => {
    const rounds = [];
    for (let i = 0; i < (init.method ? 1 : Number(process.env.ROUNDS ?? 3)); i++) {
      await get('/__lt/backend/metrics');
      longest = 0;
      const s = Date.now();
      const res = await fetch(BASE + path, { headers, signal: AbortSignal.timeout(180_000), ...init }).catch((err) => ({ status: 0, arrayBuffer: async () => Buffer.from(String(err)) }));
      const body = Buffer.from(await res.arrayBuffer().catch((err) => Buffer.from(String(err))));
      const tookMs = Date.now() - s;
      await wait(100); // the health check that was waiting is answered
      const { eventLoop, memory } = await get('/__lt/backend/metrics', 60_000);
      rounds.push({ status: res.status, tookMs, othersWaitedMs: longest, longestBlockMs: eventLoop.max, rssMb: memory.rssMb, bodyMb: Math.round(body.length / 104857.6) / 10, body });
      if (res.status >= 300 || !res.status) console.log(what, res.status, body.toString().slice(0, 300));
    }
    // The first is the coldest; each figure is its worst.
    const { body, ...last } = rounds.at(-1);
    roster[what] = { ...last, ...Object.fromEntries(['tookMs', 'othersWaitedMs', 'longestBlockMs', 'rssMb'].map((k) => [k, Math.max(...rounds.map((r) => r[k]))])), blocksMs: rounds.map((r) => r.longestBlockMs) };
    log(`${what}: ${JSON.stringify(roster[what])}`);
    return body;
  };
  const first = JSON.parse(await time('door list, first page', day));
  const next = first.data?.paging;
  if (next) {
    await time('door list, next page', `${day}?ticketsAfter=${encodeURIComponent(next.ticketsNext)}`);
    await time('door list, a search', `${day}?search=buyer%2037`);
    await time('door list, a ticket number', `${day}?search=TK-door-37000-1`);
    await time('door list, not arrived', `${day}?status=out`);
  }
  await time('one ticket checked in by hand', day, { method: 'POST', body: JSON.stringify({ ticketId }) });
  await time('and undone', `${day}/tickets/${ticketId}`, { method: 'DELETE' });
  await time('guest list', `${event}/guests`);
  await time('guest list export', `${event}/guests/export`);
  await time('sales summary', `${event}/ticket-sales/summary`);
  await time('orders', `${event}/ticket-sales/orders`);
  await time('payout statement', `${event}/ticket-sales/statement`);
  await time('payout statement, CSV', `${event}/ticket-sales/statement/export`);
  await time('dashboard', '/api/dashboard/summary');
  done = true;
  await others;
} else {
  const env = { ...(scenario === 'c-ramp' ? { RAMP: '1', MINUTES: '1' } : {}), ...Object.fromEntries(k6Env.map((e) => e.split(/=(.*)/s).slice(0, 2))), OUT: out };
  if (scenario.startsWith('c')) {
    const file = path.join(here, 'results', 'scanners.json');
    writeFileSync(file, JSON.stringify(Array.from({ length: 100 }, (_, i) => signIn(`ltscanner${String(i + 1).padStart(15, '0')}`, `scanner${i + 1}@loadtest.invalid`, 'EVENT_ADMIN'))));
    env.SCANNERS = file;
  }
  log(`k6 run ${SCRIPTS[scenario]} ${JSON.stringify({ ...env, OUT: undefined, SCANNERS: undefined })}`);
  const run = spawn(k6, ['run', '--quiet', '--log-output', `file=${out.replace(/\.json$/, '.log')}`, '--no-usage-report', '--address', '', ...Object.entries(env).flatMap(([k, v]) => ['-e', `${k}=${v}`]), path.join(here, 'k6', SCRIPTS[scenario])], { stdio: ['ignore', 'inherit', 'inherit'] });
  const cpuStart = Date.now();
  // Where the backend's CPU goes, ten seconds in every minute.
  void (async () => { await wait(scenario === 'b' ? leadIn * 1000 + 3000 : 40_000); while (watching) { await profile(10, 'during'); await wait(50_000); } })();
  const cpuOf = () => { try { return Number(powershell(`(Get-Process -Id ${run.pid}).CPU`).replace(',', '.')); } catch { return null; } };
  const k6Watch = setInterval(() => { const v = cpuOf(); if (v) k6Cpu = { averageCpus: Math.round((v / ((Date.now() - cpuStart) / 1000)) * 100) / 100 }; }, 20_000);
  k6Exit = await new Promise((r) => run.on('exit', r));
  clearInterval(k6Watch);
}
const ranFor = at();
if (k6Exit !== null && ![0, 99, 108].includes(k6Exit)) console.log(readFileSync(out.replace(/\.json$/, '.log'), 'utf8').slice(0, 3000));
log(`load finished after ${ranFor}s${k6Exit === null ? '' : ` (k6 exit ${k6Exit}: 0 every threshold met, 99 or 108 one crossed)`}`);

// Payments already made finish arriving before the books are checked: the
// webhooks and their retries, then the backend's own sweep, which first asks
// about an order three minutes after its checkout.
const SALE = 'lteventsale'.padEnd(24, '0');
const paidWithoutAnAnswer = async () => {
  const answered = new Set(sql(`SELECT p.reference FROM "TicketOrderPayment" p JOIN "TicketOrder" o ON o.id = p."orderId" WHERE o."eventId" = '${SALE}' AND p.status = 'SUCCEEDED'`).split('\n'));
  return (await get('/__lt/fakes/paid', 30_000)).filter((p) => !answered.has(p.reference));
};
let settledIn = null;
let unansweredAfterWebhooks = null;
let sweptIn = null;
if (['a', 'b'].includes(scenario)) {
  for (let i = 0; i < 90; i++) {
    const s = await get('/__lt/fakes/stats', 30_000).catch(() => null);
    if (s && s.webhooksPending === 0 && s.stillPaying === 0) { settledIn = Math.round(at() - ranFor); break; }
    await wait(2000);
  }
  log(settledIn === null ? 'webhooks still outstanding after 3 minutes' : `every webhook settled ${settledIn}s later`);
  unansweredAfterWebhooks = (await paidWithoutAnAnswer()).length;
  for (let i = 0; i < 120; i++) {
    if ((await paidWithoutAnAnswer()).length === 0) { sweptIn = Math.round(at() - ranFor); break; }
    await wait(5000);
  }
  log(`${unansweredAfterWebhooks} paid orders the webhooks left unanswered; ${sweptIn === null ? 'NOT all found by the sweep in 10 minutes' : `every payment has its tickets or its refund alert ${sweptIn}s after the load`}`);
  if (process.env.EMAILS === 'wait') for (let i = 0; i < 200 && Number(sql(`SELECT count(*) FROM "TicketOrderJob" WHERE status IN ('QUEUED', 'SENDING')`)) > 0; i++) await wait(3000);
}
watching = false;
streams.forEach((s) => s.destroy());

// ── The books ──
const fakes = await get('/__lt/fakes/stats', 30_000);
const statements = JSON.parse(sql(`SELECT coalesce(json_agg(x), '[]') FROM (SELECT left(regexp_replace(query, '\\s+', ' ', 'g'), 220) q, calls, round(total_exec_time)::int total_ms, round(mean_exec_time::numeric, 2) mean_ms, round(max_exec_time)::int max_ms, rows,
  round((100 * total_exec_time / sum(total_exec_time) OVER ())::numeric, 1) percent FROM pg_stat_statements WHERE query NOT LIKE '%pg_stat_activity%' ORDER BY total_exec_time DESC LIMIT 12) x`));
const checks = {};
if (['a', 'b'].includes(scenario)) {
  const E = 'lteventsale'.padEnd(24, '0');
  checks.database = JSON.parse(sql(`SELECT json_build_object(
    'typesOverStock', (SELECT count(*) FROM "Ticket" WHERE "eventId" = '${E}' AND "soldCount" + "heldCount" > "totalQuantity"),
    'soldCountsWrong', (SELECT count(*) FROM "Ticket" t WHERE t."eventId" = '${E}' AND t."soldCount" <> (SELECT count(*) FROM "IssuedTicket" i WHERE i."ticketTypeId" = t.id AND i.status = 'VALID')),
    'heldCountsWrong', (SELECT count(*) FROM "Ticket" t WHERE t."eventId" = '${E}' AND t."heldCount" <> (SELECT coalesce(sum(i.quantity), 0) FROM "TicketOrderItem" i JOIN "TicketOrder" o ON o.id = i."orderId" WHERE i."ticketTypeId" = t.id AND o."holdReleasedAt" IS NULL)),
    'dayOverCapacity', (SELECT greatest(0, (SELECT count(*) FROM "IssuedTicket" WHERE "eventId" = '${E}' AND status = 'VALID') - d.capacity) FROM "EventDay" d WHERE d."eventId" = '${E}'),
    'paidOrdersWithWrongTickets', (SELECT count(*) FROM "TicketOrder" o WHERE o."eventId" = '${E}' AND o.status = 'PAID' AND (SELECT count(*) FROM "IssuedTicket" i WHERE i."orderId" = o.id) <> (SELECT sum(quantity) FROM "TicketOrderItem" i WHERE i."orderId" = o.id)),
    'ticketsIssuedTwice', (SELECT count(*) FROM (SELECT 1 FROM "IssuedTicket" WHERE "eventId" = '${E}' GROUP BY "orderId", "indexInOrder" HAVING count(*) > 1) x),
    'unpaidOrdersWithTickets', (SELECT count(*) FROM "TicketOrder" o WHERE o."eventId" = '${E}' AND o.status <> 'PAID' AND EXISTS (SELECT 1 FROM "IssuedTicket" i WHERE i."orderId" = o.id)),
    'buyersWithTwoOrders', (SELECT count(*) FROM (SELECT 1 FROM "TicketOrder" WHERE "eventId" = '${E}' AND "paidReference" NOT LIKE 'seed%' GROUP BY "buyerEmail" HAVING count(*) > 1) x),
    'dayCountsWrong', (SELECT count(*) FROM "EventDayTicketCount" c JOIN "EventDay" d ON d.id = c."eventDayId" WHERE d."eventId" = '${E}' AND (c."soldCount", c."heldCount") <> ((SELECT count(*) FROM "IssuedTicket" WHERE "eventId" = '${E}' AND status = 'VALID'),
      (SELECT coalesce(sum(i.quantity), 0) FROM "TicketOrderItem" i JOIN "TicketOrder" o ON o.id = i."orderId" WHERE o."eventId" = '${E}' AND o."holdReleasedAt" IS NULL))),
    'refundsDue', (SELECT count(*) FROM "TicketOrder" WHERE "eventId" = '${E}' AND "reviewReason" = 'SOLD_OUT'),
    'refundsDueWithoutAlert', (SELECT count(*) FROM "TicketOrder" o WHERE "eventId" = '${E}' AND "reviewReason" = 'SOLD_OUT' AND NOT EXISTS (SELECT 1 FROM "TicketOrderJob" j WHERE j."orderId" = o.id AND j.kind = 'SOLD_OUT_REFUND_ALERT' AND j.status <> 'FAILED')),
    'paidOrdersWithoutEmailJob', (SELECT count(*) FROM "TicketOrder" o WHERE "eventId" = '${E}' AND status = 'PAID' AND "idempotencyKey" NOT LIKE 'seed%' AND NOT EXISTS (SELECT 1 FROM "TicketOrderJob" j WHERE j."orderId" = o.id AND j.kind = 'CONFIRMATION_EMAIL')))`));
  // From Paystack taking the money to the tickets existing, in seconds.
  checks.paidToTicketsSeconds = JSON.parse(sql(`SELECT json_build_object('p50', round((percentile_cont(0.5) WITHIN GROUP (ORDER BY s))::numeric, 1), 'p95', round((percentile_cont(0.95) WITHIN GROUP (ORDER BY s))::numeric, 1), 'max', round(max(s)::numeric, 1)) FROM (SELECT extract(epoch FROM min(i."createdAt") - o."paidAt") s FROM "TicketOrder" o JOIN "IssuedTicket" i ON i."orderId" = o.id WHERE o."eventId" = '${E}' AND o."idempotencyKey" NOT LIKE 'seed%' GROUP BY o.id) x`));
  checks.unansweredAfterWebhooks = unansweredAfterWebhooks;
  checks.everyPaymentAnsweredIn = sweptIn;
  checks.jobs = JSON.parse(sql(`SELECT json_object_agg(k, n) FROM (SELECT kind || ' ' || status k, count(*) n FROM "TicketOrderJob" GROUP BY 1) x`) || '{}');
  checks.orders = JSON.parse(sql(`SELECT json_object_agg(status, n) FROM (SELECT status, count(*) n FROM "TicketOrder" WHERE "eventId" = '${E}' AND "idempotencyKey" NOT LIKE 'seed%' GROUP BY 1) x`) || '{}');
  checks.ticketsSoldInRun = Number(sql(`SELECT count(*) FROM "IssuedTicket" i JOIN "TicketOrder" o ON o.id = i."orderId" WHERE i."eventId" = '${E}' AND o."idempotencyKey" NOT LIKE 'seed%'`));
  checks.emails = JSON.parse(sql(`SELECT json_build_object('sent', count(*) FILTER (WHERE "confirmationEmailSentAt" IS NOT NULL), 'waiting', count(*) FILTER (WHERE "confirmationEmailSentAt" IS NULL)) FROM "TicketOrder" WHERE "eventId" = '${E}' AND status = 'PAID' AND "idempotencyKey" NOT LIKE 'seed%'`));
  const confirmed = new Set(sql(`SELECT "paidReference" FROM "TicketOrder" WHERE "eventId" = '${E}' AND status = 'PAID'`).split('\n'));
  const paid = await get('/__lt/fakes/paid', 30_000);
  checks.paidAtPaystack = paid.length;
  const toRefund = new Set(sql(`SELECT "paidReference" FROM "TicketOrder" WHERE "eventId" = '${E}' AND "reviewReason" = 'SOLD_OUT'`).split('\n'));
  // Paid, with neither tickets nor a refund asked for: must be 0.
  checks.paidButNotConfirmed = paid.filter((p) => !confirmed.has(p.reference) && !toRefund.has(p.reference)).length;
  // Sold plus held at every look, not only at the end.
  checks.highestSoldPlusHeldOverStock = Math.max(...samples.postgres.flatMap((s) => Object.values(s.stock ?? {}).map(([sold, held, total]) => sold + held - total)));
  checks.highestSoldPlusHeldOverDay = Math.max(...samples.postgres.flatMap((s) => Object.values(s.days ?? {}).map(([sold, held, total]) => sold + held - total)));
  checks.mostEmailsWaiting = Math.max(...samples.postgres.map((s) => s.emailsWaiting ?? 0));
} else if (scenario !== 'roster') {
  checks.checkIns = Number(sql('SELECT count(*) FROM "TicketCheckIn"'));
  // What a phone asking now is told, against the check-ins themselves.
  if (!k6Env.includes('COUNTS=0')) {
    const { data } = await get(`/api/events/${'lteventdoor'.padEnd(24, '0')}/check-in/days/${'ltdaydoor'.padEnd(24, '0')}/counts`, 30_000, { headers: signIn('ltorganiser0000000000001', 'organiser1@loadtest.invalid', 'TENANT_ADMIN') });
    checks.doorCounts = data;
    checks.doorCountsWrong = Math.abs(data.arrived - checks.checkIns);
  }
  checks.otherEventCheckIns = Number(sql(`SELECT count(*) FROM "TicketCheckIn" c JOIN "IssuedTicket" i ON i.id = c."issuedTicketId" WHERE i."eventId" <> '${'lteventdoor'.padEnd(24, '0')}'`));
}
// Every day's counters against a full count, attending guests included.
checks.dayCountersWrong = Number(sql(`SELECT count(*) FROM "EventDayTicketCount" c JOIN "EventDay" d ON d.id = c."eventDayId" WHERE (c."soldCount", c."heldCount", c."attendingCount") IS DISTINCT FROM (
  (SELECT count(*) FROM "IssuedTicket" t JOIN "TicketOrderItem" i ON i.id = t."orderItemId" WHERE t."eventId" = d."eventId" AND t.status = 'VALID' AND (i."admitsAllDays" OR d.id = ANY(i."admittedDayIds"))),
  (SELECT coalesce(sum(i.quantity), 0) FROM "TicketOrderItem" i JOIN "TicketOrder" o ON o.id = i."orderId" WHERE o."eventId" = d."eventId" AND o."holdReleasedAt" IS NULL AND (i."admitsAllDays" OR d.id = ANY(i."admittedDayIds"))),
  (SELECT count(*) FROM "Attendance" a JOIN "Invite" i ON i.id = a."inviteId" AND NOT i."isArchived" AND i.status = 'ACCEPTED' JOIN "Guest" g ON g.id = i."guestId" AND NOT g."pendingApproval" AND g.source IS NULL WHERE a."eventDayId" = d.id
    AND NOT EXISTS (SELECT 1 FROM "IssuedTicket" t JOIN "TicketOrder" o ON o.id = t."orderId" WHERE o."guestId" = g.id AND t.status = 'VALID')))`));
checks.deadlocks = Number(sql(`SELECT deadlocks FROM pg_stat_database WHERE datname = 'evelope'`));
const logs = execFileSync('docker', ['logs', 'evelope-load-test-backend-1'], { stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 1 << 28 }).toString().split('\n');
const errLogs = spawnErr('evelope-load-test-backend-1');
function spawnErr(container) { const r = execFileSync('powershell.exe', ['-NoProfile', '-Command', `cmd /c "docker logs ${container} 2>&1 1>nul"`], { maxBuffer: 1 << 28 }); return r.toString().split('\n'); }
const errorKinds = {};
for (const line of [...logs, ...errLogs]) {
  const kind = line.replace(/[a-z0-9]{24,}/g, '<id>').replace(/\d{2,}/g, '#').trim().slice(0, 160);
  if (/error|fail|not sent|timeout|unable|expired|reject|P20|heap/i.test(kind)) errorKinds[kind] = (errorKinds[kind] ?? 0) + 1;
}
const container = JSON.parse(execFileSync('docker', ['inspect', 'evelope-load-test-backend-1']).toString())[0];
const sleeps = powershell(`(Get-WinEvent -FilterHashtable @{LogName='System'; Id=42,506,507; StartTime=[datetime]'${new Date(startedAt.getTime() + 2 * 3600e3).toISOString().slice(0, 19)}'} -ErrorAction SilentlyContinue | Measure-Object).Count`);

// On battery this laptop's processor drops below its rated speed.
const unplugged = Number(powershell(`(Get-WinEvent -FilterHashtable @{LogName='System'; ProviderName='Microsoft-Windows-Kernel-Power'; Id=105; StartTime=[datetime]'${new Date(startedAt.getTime() + 2 * 3600e3).toISOString().slice(0, 19)}'} -ErrorAction SilentlyContinue | Measure-Object).Count`));

// ── The report ──
const stats = (list) => { const s = list.filter((v) => typeof v === 'number' && !Number.isNaN(v)).sort((a, b) => a - b); return s.length ? { avg: Math.round((s.reduce((a, b) => a + b, 0) / s.length) * 100) / 100, p95: s[Math.min(s.length - 1, Math.floor(s.length * 0.95))], max: s.at(-1) } : { avg: null, p95: null, max: null }; };
const k = existsSync(out) ? JSON.parse(readFileSync(out, 'utf8')) : null;
const during = (list) => list.filter((s) => s.t >= leadIn && s.t <= ranFor);
const usage = {
  ...Object.fromEntries(NAMES.map((n) => [n, { cpus: stats(during(samples.containers[n]).map((s) => s.cpus)), memMb: stats(during(samples.containers[n]).map((s) => s.memMb)) }])),
  eventLoopP99Ms: stats(during(samples.backend).map((s) => s.eventLoop.p99)), eventLoopMaxMs: stats(during(samples.backend).map((s) => s.eventLoop.max)), eventLoopUtilisation: stats(during(samples.backend).map((s) => s.eventLoop.utilisation)),
  poolInUse: stats(during(samples.backend).map((s) => (s.pools[0] ? s.pools[0].total - s.pools[0].idle : 0))), poolWaiting: stats(during(samples.backend).map((s) => s.pools[0]?.waiting ?? 0)),
  postgresConnections: stats(during(samples.postgres).map((s) => s.connections)), postgresActive: stats(during(samples.postgres).map((s) => s.active)), idleInTransaction: stats(during(samples.postgres).map((s) => s.idleInTransaction)), waitingOnLocks: stats(during(samples.postgres).map((s) => s.waitingOnLocks)), oldestTransactionMs: stats(during(samples.postgres).map((s) => s.oldestTransactionMs)),
  laptopSparePercent: (() => { const b = stats(during(samples.laptop).map((s) => s.busy)); return { avg: Math.round((100 - b.avg) * 10) / 10, lowest: Math.round((100 - b.max) * 10) / 10 }; })(), k6Cpu,
};
const routes = {};
const byMinute = {};
if (k) {
  for (const [metric, m] of Object.entries(k.metrics)) {
    const tags = Object.fromEntries((/\{(.*)\}/.exec(metric)?.[1] ?? '').split(',').filter(Boolean).map((t) => t.split(':')));
    const v = m.values;
    if (metric.startsWith('took{') && tags.name && !tags.minute) routes[tags.name] = v;
    if (tags.minute) {
      const row = (byMinute[tags.minute] ??= {});
      if (metric.startsWith('failed{')) row.failed = v.rate;
      if (metric.startsWith('http_reqs{')) row.requests = v.count;
      if (metric.startsWith('took{')) row[tags.name] = v;
    }
  }
}
// Refused by Docker Desktop's port before reaching the server: the set-up's
// limit, not the app's.
const k6Log = existsSync(out.replace(/\.json$/, '.log')) ? readFileSync(out.replace(/\.json$/, '.log'), 'utf8') : '';
const refused = k6Log.split('actively refused').length - 1;
const outcomes = {};
for (const [, o] of k6Log.matchAll(/outcome\|([^|]*)\|/g)) outcomes[o] = (outcomes[o] ?? 0) + 1;
const crossed = k ? Object.entries(k.metrics).flatMap(([m, d]) => Object.entries(d.thresholds ?? {}).filter(([, r]) => !r.ok).map(([r]) => `${m} ${r}`)) : [];
const result = { name, scenario, size, startedAt, ranFor, settledIn, k6Exit, crossed, usage, routes, byMinute, checks, fakes, statements, errorKinds, roster, backend: { oomKilled: container.State.OOMKilled, restarts: container.RestartCount, running: container.State.Running }, laptopSleeps: Number(sleeps), unplugged, refused, outcomes, power, samples };
writeFileSync(path.join(here, 'results', `${name}.json`), JSON.stringify(result));

const ms = (v) => (v === undefined || v === null ? '-' : v >= 1000 ? `${(v / 1000).toFixed(1)} s` : `${Math.round(v)} ms`);
const row = (...cells) => `| ${cells.join(' | ')} |`;
const table = (head, rows) => [row(...head), row(...head.map(() => '---')), ...rows].join('\n');
const u3 = (u) => `${u.avg} / ${u.p95} / ${u.max}`;
const md = [
  `# ${name}`, '',
  `Ran ${ranFor}s; ${k ? `${k.metrics.took?.values.count} requests, ${((k.metrics.took?.values.count ?? 0) / (ranFor - leadIn)).toFixed(1)} a second, ${((k.metrics.failed?.values.rate ?? 0) * 100).toFixed(2)}% failed, ${k.metrics.busy?.values.count ?? 0} answers of "busy, ask again" (503 with Retry-After)` : ''}. Laptop asleep during it: ${Number(sleeps) ? 'YES, discard this run' : 'no'}. Mains power lost or returned: ${unplugged ? 'YES, discard this run' : 'no'}. Connections refused before the server: ${refused ? `${refused}, DISCARD this run` : 'none'}.\n\nWhat callers were told: ${Object.entries(outcomes).map(([o, n]) => `${o} (${n})`).join('; ')}`, '',
  k && table(['Route', 'count', 'p50', 'p95', 'p99', 'max'], Object.entries(routes).filter(([, v]) => v.count).map(([n, v]) => row(n, v.count, ms(v.med), ms(v['p(95)']), ms(v['p(99)']), ms(v.max)))), '',
  k && table(['Minute', 'requests', 'failed', 'main route p50', 'p95', 'p99'], Object.entries(byMinute).filter(([, r]) => r.requests).map(([m, r]) => { const v = r.checkout ?? r.scan ?? {}; return row(m, r.requests, `${((r.failed ?? 0) * 100).toFixed(1)}%`, ms(v.med), ms(v['p(95)']), ms(v['p(99)'])); })), '',
  roster && `\`\`\`json\n${JSON.stringify(roster, null, 2)}\n\`\`\`\n`,
  table(['During the run', 'average / p95 / max'], [
    row('backend CPUs (of 1)', u3(usage.backend.cpus)), row('backend memory, MB (of 2048)', u3(usage.backend.memMb)), row('event-loop delay p99, ms', u3(usage.eventLoopP99Ms)), row('event loop busy (0 to 1)', u3(usage.eventLoopUtilisation)),
    row(`database connections in use (of ${samples.backend[0]?.pools[0]?.max ?? '?'})`, u3(usage.poolInUse)), row('requests waiting for one', u3(usage.poolWaiting)),
    row(`Postgres CPUs (of ${SIZES[size].PG_CPUS})`, u3(usage.postgres.cpus)), row('Postgres memory, MB', u3(usage.postgres.memMb)), row('Postgres active queries', u3(usage.postgresActive)), row('idle in a transaction', u3(usage.idleInTransaction)), row('waiting on a lock', u3(usage.waitingOnLocks)), row('oldest transaction, ms', u3(usage.oldestTransactionMs)),
    row('pgbouncer CPUs', u3(usage.pgbouncer.cpus)), row('nginx CPUs', u3(usage.nginx.cpus)), row('fakes CPUs', u3(usage.fakes.cpus)),
  ]), '',
  `Laptop CPU spare: ${usage.laptopSparePercent.avg}% on average, ${usage.laptopSparePercent.lowest}% at its lowest. k6 used ${k6Cpu?.averageCpus ?? '-'} CPUs.`, '',
  crossed.length ? `Thresholds crossed:\n${crossed.map((c) => `- ${c}`).join('\n')}\n` : 'Every threshold met.\n',
  `Checks:\n\`\`\`json\n${JSON.stringify(checks, null, 1)}\n\`\`\`\n`,
  `Fakes:\n\`\`\`json\n${JSON.stringify({ ...fakes, config: undefined }, null, 1)}\n\`\`\`\n`,
  `Busiest statements:\n${table(['% of time', 'calls', 'mean ms', 'max ms', 'statement'], statements.map((s) => row(s.percent, s.calls, s.mean_ms, s.max_ms, s.q.replace(/\|/g, '\\|'))))}\n`,
  samples.profiles.length && `Backend CPU by our file (last profile, at ${samples.profiles.at(-1).t}s):\n${samples.profiles.at(-1).byAppFile.slice(0, 12).map((p) => `- ${p.percent}% ${p.name}`).join('\n')}\n`,
  samples.profiles.length && `By package:\n${samples.profiles.at(-1).byOwner.slice(0, 12).map((p) => `- ${p.percent}% ${p.name}`).join('\n')}\n`,
  Object.keys(errorKinds).length && `Backend log:\n${Object.entries(errorKinds).sort((a, b) => b[1] - a[1]).slice(0, 12).map(([t, n]) => `- ${n} x ${t}`).join('\n')}\n`,
].filter((l) => l !== false && l !== null && l !== undefined && l !== 0).join('\n');
writeFileSync(path.join(here, 'results', `${name}.md`), md);
console.log(`\n${md}`);
log(`written to load-test/results/${name}.{md,json}`);
process.exit(0);
