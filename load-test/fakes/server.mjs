// The outside services of the load test (EG-80), in one small server with no
// dependencies. Only what the ticket and door paths use is answered; anything
// else is a 404 and counted, so a missed call shows up.
//
//   :4010  Paystack   transaction initialize and verify, as in test mode, then
//                     a signed charge.success (or charge.failed) webhook.
//   :4020  Resend     POST /emails, with its 10-a-second team limit.
//   :9099  Firebase   GET /keys, Google's public signing keys, and the Auth
//                     emulator's accounts:lookup (is this account disabled,
//                     was it signed out everywhere).
import crypto from 'node:crypto';
import http from 'node:http';

const num = (name, fallback) => (process.env[name]?.trim() ? Number(process.env[name]) : fallback);
const cfg = {
  secret: process.env.PAYSTACK_SECRET_KEY ?? '',
  webhookUrl: process.env.WEBHOOK_URL ?? 'http://backend:5000/api/payments/webhook',
  initializeMs: num('PAYSTACK_INITIALIZE_MS', 250),
  verifyMs: num('PAYSTACK_VERIFY_MS', 200),
  // How long the buyer takes to pay, and how soon after it the webhook leaves.
  payMinMs: num('PAY_MIN_MS', 4000),
  payMaxMs: num('PAY_MAX_MS', 12000),
  webhookDelayMs: num('WEBHOOK_DELAY_MS', 1000),
  webhookTimeoutMs: num('WEBHOOK_TIMEOUT_MS', 30000),
  webhookRetryMs: num('WEBHOOK_RETRY_MS', 20000),
  webhookTries: num('WEBHOOK_TRIES', 6),
  failureRate: num('PAYMENT_FAILURE_RATE', 0.03), // cards declined
  // Webhooks Paystack never manages to send, and verifies it answers with a 503.
  webhookLostRate: num('WEBHOOK_LOST_RATE', 0),
  verifyFailureRate: num('VERIFY_FAILURE_RATE', 0),
  resendMs: num('RESEND_MS', 150),
  resendPerSecond: num('RESEND_PER_SECOND', 10),
  firebaseMs: num('FIREBASE_LOOKUP_MS', 50),
  firebaseDown: false,
};
if (!cfg.secret.startsWith('sk_test_loadtest')) throw new Error('The fake Paystack only runs with the load test key.');

const fresh = () => ({
  initialized: 0, verified: 0, webhooksSent: 0, webhooksOk: 0, webhooksFailed: 0, webhooksGivenUp: 0, webhooksLost: 0, webhooksPending: 0, verifiesFailed: 0,
  webhookMs: [], emailsAccepted: 0, emailsLimited: 0, firebaseLookups: 0, firebaseKeys: 0, firebaseUnanswered: 0, unknown: {},
});
let stats = fresh();
let transactions = new Map();
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const json = (res, status, body, headers = {}) => {
  res.writeHead(status, { 'content-type': 'application/json', ...headers });
  res.end(JSON.stringify(body));
};
const read = async (req) => {
  const chunks = [];
  for await (const c of req) chunks.push(c);
  const text = Buffer.concat(chunks).toString('utf8');
  try { return text ? JSON.parse(text) : {}; } catch { return {}; }
};
const unknown = (req, res) => {
  const key = `${req.method} ${req.url.split('?')[0]}`;
  stats.unknown[key] = (stats.unknown[key] ?? 0) + 1;
  json(res, 404, { status: false, message: 'Not in the fake' });
};

// 2.9% + R1, plus 15% VAT, each rounded up: the fee the backend expects.
const feeOf = (amount) => {
  const before = Math.ceil((amount * 290) / 10000) + 100;
  return before + Math.ceil((before * 1500) / 10000);
};
const dataOf = (t, now = Date.now()) => {
  const paid = now >= t.paidAt;
  const status = !paid ? 'abandoned' : t.fails ? 'failed' : 'success';
  const fees = feeOf(t.amount);
  return {
    id: t.id, domain: 'test', status, reference: t.reference, amount: t.amount, currency: t.currency,
    gateway_response: status === 'success' ? 'Successful' : status === 'failed' ? 'Declined' : 'The transaction was not completed',
    paid_at: status === 'success' ? new Date(t.paidAt).toISOString() : null, channel: 'card', metadata: t.metadata,
    fees: status === 'success' ? fees : null,
    fees_split: status === 'success'
      ? {
          paystack: fees,
          integration: t.transactionCharge - (t.bearer === 'account' ? fees : 0),
          subaccount: t.amount - t.transactionCharge - (t.bearer === 'subaccount' ? fees : 0),
          params: { bearer: t.bearer, transaction_charge: String(t.transactionCharge), percentage_charge: '0' },
        }
      : null,
    customer: { email: t.email }, authorization: { authorization_code: 'AUTH_loadtest', brand: 'visa', last4: '4081' },
    subaccount: { subaccount_code: t.subaccount },
  };
};

const agent = new http.Agent({ keepAlive: true, maxSockets: Infinity });
const post = (body) =>
  new Promise((resolve) => {
    const signature = crypto.createHmac('sha512', cfg.secret).update(body).digest('hex');
    const req = http.request(cfg.webhookUrl, {
      method: 'POST', agent, timeout: cfg.webhookTimeoutMs,
      headers: { 'content-type': 'application/json', 'content-length': Buffer.byteLength(body), 'x-paystack-signature': signature, 'x-forwarded-for': '52.31.139.75' },
    }, (res) => { res.resume(); res.on('end', () => resolve(res.statusCode)); });
    req.on('timeout', () => req.destroy());
    req.on('error', () => resolve(0));
    req.end(body);
  });

const deliver = async (t) => {
  stats.webhooksPending++;
  const mine = stats;
  const data = dataOf(t);
  const body = JSON.stringify({ event: t.fails ? 'charge.failed' : 'charge.success', data });
  for (let attempt = 1; attempt <= cfg.webhookTries; attempt++) {
    const started = Date.now();
    mine.webhooksSent++;
    const status = await post(body);
    mine.webhookMs.push(Date.now() - started);
    if (status === 200) { mine.webhooksOk++; t.delivered = true; break; }
    mine.webhooksFailed++;
    if (attempt === cfg.webhookTries) mine.webhooksGivenUp++;
    else await wait(cfg.webhookRetryMs);
  }
  mine.webhooksPending--;
};

const percentile = (sorted, p) => (sorted.length ? sorted[Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length))] : null);
let nextId = 4_000_000_000;

http.createServer(async (req, res) => {
  const path = req.url.split('?')[0];
  if (path === '/__admin/stats') {
    const sorted = [...stats.webhookMs].sort((a, b) => a - b);
    const unpaid = [...transactions.values()].filter((t) => Date.now() < t.paidAt + cfg.webhookDelayMs).length;
    return json(res, 200, { ...stats, stillPaying: unpaid, webhookMs: { count: sorted.length, p50: percentile(sorted, 50), p95: percentile(sorted, 95), p99: percentile(sorted, 99), max: sorted.at(-1) ?? null }, config: { ...cfg, secret: undefined } });
  }
  // What buyers really paid, to compare with what the backend confirmed.
  if (path === '/__admin/paid') {
    const now = Date.now();
    return json(res, 200, [...transactions.values()].filter((t) => !t.fails && now >= t.paidAt).map((t) => ({ reference: t.reference, delivered: !!t.delivered, lost: !!t.lost })));
  }
  if (path === '/__admin/config' && req.method === 'POST') { Object.assign(cfg, await read(req), { secret: cfg.secret, webhookUrl: cfg.webhookUrl }); return json(res, 200, { ok: true }); }
  // Sends the webhooks of `count` payments that were lost, 8 at a time.
  if (path === '/__admin/deliver' && req.method === 'POST') {
    const { count } = await read(req);
    const lost = [...transactions.values()].filter((t) => t.lost).slice(0, count);
    for (const t of lost) t.lost = false;
    await Promise.all(Array.from({ length: 8 }, async () => { for (let t; (t = lost.pop());) await deliver(t); }));
    return json(res, 200, { ok: true });
  }
  if (path === '/__admin/reset' && req.method === 'POST') { stats = fresh(); transactions = new Map(); return json(res, 200, { ok: true }); }

  if (req.headers.authorization !== `Bearer ${cfg.secret}`) return json(res, 401, { status: false, message: 'Invalid key' });
  if (path === '/transaction/initialize' && req.method === 'POST') {
    const b = await read(req);
    await wait(cfg.initializeMs);
    if (transactions.has(b.reference)) return json(res, 400, { status: false, message: 'Duplicate Transaction Reference' });
    const paysIn = Math.round(cfg.payMinMs + Math.random() * (cfg.payMaxMs - cfg.payMinMs));
    const t = {
      id: nextId++, reference: b.reference, amount: Number(b.amount), currency: b.currency ?? 'ZAR', email: b.email, metadata: b.metadata ?? null,
      subaccount: b.subaccount ?? null, transactionCharge: Number(b.transaction_charge ?? 0), bearer: b.bearer ?? 'account',
      fails: Math.random() < cfg.failureRate, lost: Math.random() < cfg.webhookLostRate, paidAt: Date.now() + paysIn,
    };
    transactions.set(t.reference, t);
    stats.initialized++;
    if (t.lost) stats.webhooksLost++;
    else setTimeout(() => void deliver(t), paysIn + cfg.webhookDelayMs);
    // pays_in tells the k6 buyer how long their payment takes.
    return json(res, 200, {
      status: true, message: 'Authorization URL created',
      data: { authorization_url: `http://fake-paystack.invalid/${t.reference}?pays_in=${paysIn}`, access_code: t.reference.slice(-15), reference: t.reference },
    });
  }
  // The daily reconciliation asks for yesterday: nothing was sold then.
  if (['/transaction', '/refund', '/dispute', '/settlement'].includes(path)) return json(res, 200, { status: true, message: 'None', data: [], meta: { total: 0, page: 1, pageCount: 1 } });
  if (path.startsWith('/transaction/verify/')) {
    await wait(cfg.verifyMs);
    if (Math.random() < cfg.verifyFailureRate) { stats.verifiesFailed++; return json(res, 503, { status: false, message: 'Service unavailable' }); }
    stats.verified++;
    const t = transactions.get(decodeURIComponent(path.slice('/transaction/verify/'.length)));
    return t ? json(res, 200, { status: true, message: 'Verification successful', data: dataOf(t) }) : json(res, 400, { status: false, message: 'Transaction reference not found' });
  }
  return unknown(req, res);
}).listen(4010);

// Resend: a fixed window a second, 429 over it, as its docs describe.
let second = 0, used = 0;
http.createServer(async (req, res) => {
  await read(req);
  if (req.method !== 'POST' || !req.url.startsWith('/emails')) return unknown(req, res);
  const now = Math.floor(Date.now() / 1000);
  if (now !== second) { second = now; used = 0; }
  if (++used > cfg.resendPerSecond) {
    stats.emailsLimited++;
    return json(res, 429, { statusCode: 429, name: 'rate_limit_exceeded', message: 'Too many requests' }, { 'retry-after': '1' });
  }
  await wait(cfg.resendMs);
  stats.emailsAccepted++;
  json(res, 200, { id: crypto.randomUUID() });
}).listen(4020);

http.createServer(async (req, res) => {
  const body = await read(req);
  // Google out of reach: no answer at all until it is back.
  if (cfg.firebaseDown) { stats.firebaseUnanswered++; return; }
  if (req.url === '/keys') { stats.firebaseKeys++; return json(res, 200, { 'load-test-key': Buffer.from(process.env.FIREBASE_SIGNING_KEY ?? '', 'base64').toString() }, { 'cache-control': 'public, max-age=20000' }); }
  if (!req.url.includes('accounts:lookup')) return unknown(req, res);
  await wait(cfg.firebaseMs);
  stats.firebaseLookups++;
  const ids = [].concat(body.localId ?? []);
  json(res, 200, { kind: 'identitytoolkit#GetAccountInfoResponse', users: ids.map((localId) => ({ localId, email: `${localId}@loadtest.invalid`, emailVerified: true, disabled: false, validSince: '0', createdAt: '0', lastLoginAt: '0' })) });
}).listen(9099);

console.log('fakes up: Paystack 4010, Resend 4020, Firebase 9099');
