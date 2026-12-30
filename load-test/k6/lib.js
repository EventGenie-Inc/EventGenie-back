// Shared by the three scenarios. No secret here is a real one: they are the
// made-up values of docker-compose.yml.
import http from 'k6/http';
import crypto from 'k6/crypto';
import encoding from 'k6/encoding';
import { Rate, Trend } from 'k6/metrics';

export const BASE = __ENV.BASE_URL || 'http://127.0.0.1:8088';
if (!/^http:\/\/(127\.0\.0\.1|localhost):8088$/.test(BASE)) throw new Error('The load test only runs against its own local stack.');

export const failed = new Rate('failed'); // a request that broke: a 5xx, a timeout, an unexpected refusal
// How each buyer or scan ended, counted by run.mjs from k6's log.
export const outcome = (text) => console.log(`outcome|${text}|`);
// How long the caller waited, answered or not: k6's own http_req_duration
// records a request that timed out as 0 ms, which flatters a broken server.
export const took = new Trend('took', true);

// 409 is an answer (sold out), not a broken server.
http.setResponseCallback(http.expectedStatuses({ min: 200, max: 299 }, 409));

const started = Date.now();
export const minuteTag = (since) => String(Math.floor((Date.now() - since) / 60000) + 1);

// One address per buyer: the app limits checkouts per IP, and 20,000 buyers
// aren't one network.
export const ipFor = (n) => `10.${(n >> 16) & 255}.${(n >> 8) & 255}.${n & 255}`;

export const call = (method, path, body, { name, since, headers = {}, ok = [200, 201], timeout = '30s' }) => {
  const minute = minuteTag(since || started);
  const asked = Date.now();
  const res = http.request(method, `${BASE}${path}`, body ? JSON.stringify(body) : null, {
    headers: Object.assign({ 'Content-Type': 'application/json' }, headers),
    tags: { name, minute },
    timeout,
  });
  took.add(Date.now() - asked, { name, minute });
  const good = ok.includes(res.status);
  failed.add(!good, { name, minute });
  if (!good) outcome(`${name} ${res.status === 0 ? 'no answer (' + res.error_code + ')' : res.status}`);
  return res;
};

export const b64url = (s) => encoding.b64encode(s, 'rawurl');
const JWT_SECRET = 'load-test-session-secret-not-a-real-one';
const QR_SECRET = 'load-test-checkin-qr-secret-not-a-real-one';

// A signed-in member: an unsigned Firebase ID token, which only the SDK's
// emulator mode accepts, and the session token the backend signs after 2FA.
export const signIn = (uid, email, role) => {
  const now = Math.floor(Date.now() / 1000) - 10;
  const part = (o) => b64url(JSON.stringify(o));
  const firebase = `${part({ alg: 'none', typ: 'JWT' })}.${part({
    iss: 'https://securetoken.google.com/evelope-load-test', aud: 'evelope-load-test', sub: uid, user_id: uid, email, auth_time: now, iat: now, exp: now + 6 * 3600, firebase: { identities: {}, sign_in_provider: 'password' },
  })}.`;
  const unsigned = `${part({ alg: 'HS256', typ: 'JWT' })}.${part({ userId: uid, firebaseUid: uid, email, role, tenantId: 'ltorgfnb0000000000000000', iat: now, exp: now + 6 * 3600 })}`;
  return { Authorization: `Bearer ${firebase}`, 'X-Session-Token': `${unsigned}.${crypto.hmac('sha256', JWT_SECRET, unsigned, 'base64rawurl')}` };
};

export const scannerId = (n) => `ltscanner${String(n).padStart(15, '0')}`;

// Ticket n of a seeded event, as its QR code (check-in-pass-token.util.ts).
export const qrCode = (key, n) => {
  const id = `ltk${key}${String(n).padStart(17, '0')}`;
  return `EVT1.${id}.${crypto.hmac('sha256', QR_SECRET, `EVT1|TICKET|${id}`, 'base64rawurl')}`;
};

export const STATS = ['count', 'avg', 'min', 'med', 'p(95)', 'p(99)', 'max'];
export const summary = (data) => ({ [__ENV.OUT || 'summary.json']: JSON.stringify(data, null, 1) });

const START = __ENV.START || 'page';
if (!['page', 'quote', 'checkout'].includes(START)) throw new Error(`START=${START}?`);
const pick = (list) => list[Math.floor(Math.random() * list.length)];

// One buyer, from the event page to their tickets. `think` is how long they
// read and type, in seconds: [after the page, after the quote]. START=quote or
// START=checkout skips the steps before it, to test the rest of the path when
// an earlier step is what breaks.
export const buy = ({ shareToken, n, since, types, think, sleep }) => {
  const opts = (name, extra) => Object.assign({ name, since, headers: { 'X-Forwarded-For': ipFor(n) } }, extra);
  const pause = ([min, max]) => max > 0 && sleep(min + Math.random() * (max - min));

  if (START === 'page') {
    if (call('GET', `/api/public-events/${shareToken}`, null, opts('event page')).status !== 200) return 'page failed';
    pause(think[0]);
  }

  const items = [{ ticketTypeId: pick(types), quantity: 1 + Math.floor(Math.random() * 4) }];
  if (START !== 'checkout') {
    const quote = call('POST', '/api/ticket-orders/quote', { shareToken, items }, opts('quote', { ok: [200, 409] }));
    if (quote.status !== 200) return quote.status === 409 ? 'sold out at quote' : 'quote failed';
    pause(think[1]);
  }

  const checkout = call('POST', '/api/ticket-orders/checkout', {
    shareToken, items, idempotencyKey: `k6-buyer-${String(n).padStart(8, '0')}`, termsAccepted: true,
    buyer: { name: `Load Buyer ${n}`, email: `k6.${n}@loadtest.invalid`, phone: null },
  }, opts('checkout', { ok: [200, 201, 409] }));
  if (checkout.status === 409) return `refused: ${checkout.json('code')}`;
  if (checkout.status !== 201 && checkout.status !== 200) return 'checkout failed';
  const token = checkout.json('data.orderToken');
  const url = checkout.json('data.authorizationUrl') || '';
  const paysIn = Number((/pays_in=(\d+)/.exec(url) || [])[1] || 8000);

  if (__ENV.NEVER_RETURNS === '1') return 'paid and closed the tab'; // only a webhook or the sweep can tell

  // At Paystack, then back on the site: the page verifies once, then looks again.
  sleep(paysIn / 1000 + 0.5);
  for (let look = 0; look < 10; look++) {
    const view = call('POST', '/api/ticket-orders/status', { token, refresh: look === 0 }, opts('order status'));
    const status = view.status === 200 ? view.json('data.status') : null;
    if (status === 'PAID') return 'has tickets';
    if (status === 'FAILED') return 'card declined';
    if (status === 'UNDER_REVIEW') return 'under review';
    sleep(3);
  }
  return 'paid, still waiting for tickets';
};
