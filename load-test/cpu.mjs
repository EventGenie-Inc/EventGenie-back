// The backend's CPU per request, route by route (EG-80, Round 3): each route
// is asked for alone, a few at a time, and the process's own CPU time is
// divided by the requests answered. The median of ROUNDS rounds, so one
// background job doesn't decide a figure. Also each route's database
// statements per request. No k6: `node load-test/run.mjs cpu`.
//   CPU_PROFILE=1      where each route's CPU goes, by package and by our file
//   CPU_ROUTES=a,b     only the routes whose name contains one of these
//   CPU_DOOR_LIST=0    skip the door list (minutes, on a build before Round 3)
const ROUNDS = 3;
const EACH = Number(process.env.CPU_REQUESTS || 100);
const AT_ONCE = 8;
const id = (s) => s.padEnd(24, '0');
const TOKEN = 'a'.repeat(64);

const post = (body) => ({ method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });

export const measureCpu = async ({ base, get, sql, signIn, qrCode, log }) => {
  const doorDay = `/api/events/${id('lteventdoor')}/check-in`;
  let n = 0;
  const ip = () => { n++; return { 'x-forwarded-for': `10.${(n >> 16) & 255}.${(n >> 8) & 255}.${n & 255}` }; };
  const items = [{ ticketTypeId: id('lttypesalegen'), quantity: 2 }];
  const ask = async (method, path, body, headers = {}) => {
    const res = await fetch(base + path, { method, headers: { 'content-type': 'application/json', ...ip(), ...headers }, ...(body && { body: JSON.stringify(body) }), signal: AbortSignal.timeout(180_000) });
    const text = await res.text();
    if (!res.ok) throw new Error(`${method} ${path}: ${res.status} ${text.slice(0, 200)}`);
    return { json: JSON.parse(text), bytes: text.length };
  };
  const tokens = [];
  const checkout = async () => {
    const k = ++n;
    const { json, bytes } = await ask('POST', '/api/ticket-orders/checkout', {
      shareToken: TOKEN, items, idempotencyKey: `cpu-buyer-${String(k).padStart(10, '0')}`, termsAccepted: true, buyer: { name: `Cpu Buyer ${k}`, email: `cpu.${k}@loadtest.invalid`, phone: null },
    });
    tokens.push(json.data.orderToken);
    return { bytes };
  };
  const scanners = Array.from({ length: 100 }, (_, i) => signIn(`ltscanner${String(i + 1).padStart(15, '0')}`, `scanner${i + 1}@loadtest.invalid`, 'EVENT_ADMIN'));
  const organiser = signIn('ltorganiser0000000000001', 'organiser1@loadtest.invalid', 'TENANT_ADMIN');
  let ticket = 0;

  const results = {};
  const only = process.env.CPU_ROUTES?.split(',');
  const statements = () => Number(sql('SELECT coalesce(sum(calls), 0) FROM pg_stat_statements'));
  const measure = async (name, call, { each = EACH, warm = 60, atOnce = AT_ONCE, burst: own } = {}) => {
    let bytes = 0;
    const burst = own ?? (async (count) => { let left = count; await Promise.all(Array.from({ length: atOnce }, async () => { while (left-- > 0) bytes = (await call()).bytes; })); });
    if (only && !only.some((o) => name.includes(o))) return;
    await burst(warm);
    const profile = process.env.CPU_PROFILE === '1' ? await (async () => {
      let done = false;
      const p = get('/__lt/backend/profile?seconds=6', 60_000).finally(() => { done = true; });
      while (!done) await burst(Math.min(each, 40));
      return p;
    })() : undefined;
    const rounds = [];
    for (let r = 0; r < ROUNDS; r++) {
      const asked = statements();
      const before = await get('/__lt/backend/metrics');
      const t = Date.now();
      await burst(each);
      const took = Date.now() - t;
      const after = await get('/__lt/backend/metrics');
      rounds.push({ cpu: (after.cpuMs - before.cpuMs) / each, wall: (took * atOnce) / each, loopMax: after.eventLoop.max, queries: (statements() - asked) / each });
    }
    const mid = (k) => rounds.map((x) => x[k]).sort((a, b) => a - b)[Math.floor(ROUNDS / 2)];
    results[name] = { cpuMs: Math.round(mid('cpu') * 100) / 100, wallMs: Math.round(mid('wall') * 10) / 10, longestBlockMs: Math.max(...rounds.map((x) => x.loopMax)), statements: Math.round(mid('queries') * 10) / 10, bytes };
    if (profile) (results.profiles ??= {})[name] = profile;
    log(`${name}: ${results[name].cpuMs} ms of CPU, ${results[name].statements} statements`);
  };

  // Nobody pays until told to: a checkout is then only the checkout.
  await get('/__lt/fakes/config', 5000, post({ webhookLostRate: 1, failureRate: 0, payMinMs: 0, payMaxMs: 0, webhookDelayMs: 0 }));
  await measure('health check (the harness itself)', () => ask('GET', '/health'));
  await measure('event page', () => ask('GET', `/api/public-events/${TOKEN}`));
  await measure('feature flags', () => ask('GET', '/api/config/features'));
  await measure('quote', () => ask('POST', '/api/ticket-orders/quote', { shareToken: TOKEN, items }));
  await measure('checkout', checkout);
  let asked = 0;
  await measure('order status, no refresh', () => ask('POST', '/api/ticket-orders/status', { token: tokens[asked++ % tokens.length] }));
  // The payment, its tickets, the PDF and the email, until the last is sent.
  await measure('a payment, to its email', async () => { throw new Error('unused'); }, {
    burst: async (count) => {
      const goal = (await get('/__lt/fakes/stats')).emailsAccepted + count;
      await get('/__lt/fakes/deliver', 120_000, post({ count }));
      while ((await get('/__lt/fakes/stats')).emailsAccepted < goal) await new Promise((r) => setTimeout(r, 200));
    }, each: 40, warm: 20,
  });
  await measure('scan', () => ask('POST', `${doorDay}/scan`, { eventDayId: id('ltdaydoor'), payload: qrCode('door', ++ticket) }, scanners[ticket % 100]));
  const day = `${doorDay}/days/${id('ltdaydoor')}`;
  // Nobody scans meanwhile, so nobody waits: the request alone, with a share
  // of the one count a second.
  let phone = 0;
  await measure('how many are in', () => ask('GET', `${day}/counts`, null, scanners[phone++ % 100]));
  if (process.env.CPU_DOOR_LIST === '0') return results;
  await measure('door list opened', () => ask('GET', day, null, organiser), { each: 2, warm: 1, atOnce: 1 });
  await measure('one ticket checked in by hand', () => ask('POST', day, { ticketId: `ltkdoor${String(90_000 + ++ticket % 4000).padStart(17, '0')}` }, organiser), { each: 2, warm: 1, atOnce: 1 });
  return results;
};
