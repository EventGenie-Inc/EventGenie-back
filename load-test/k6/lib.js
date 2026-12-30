// Shared by the three scenarios. No secret here is a real one: they are the
// made-up values of docker-compose.yml.
import http from 'k6/http';
import { sleep as pauseFor } from 'k6';
import crypto from 'k6/crypto';
import { Counter, Rate, Trend } from 'k6/metrics';

export const BASE = __ENV.BASE_URL || 'http://127.0.0.1:8088';
if (!/^http:\/\/(127\.0\.0\.1|localhost):8088$/.test(BASE)) throw new Error('The load test only runs against its own local stack.');

export const failed = new Rate('failed'); // a request that broke: a 5xx, a timeout, an unexpected refusal
export const busy = new Counter('busy'); // answered 503 with Retry-After
const RETRIES = Number(__ENV.RETRIES || 3);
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

export const call = (method, path, body, { name, since, headers = {}, ok = [200, 201], timeout = '30s', first }) => {
  const minute = minuteTag(since || started);
  const asked = first ? first.asked : Date.now();
  let res;
  // A busy server says when to ask again (503, Retry-After), and the page
  // does, up to RETRIES times, a little apart from everyone else. The wait
  // counts in `took`; only the last answer can count as failed.
  for (let attempt = 0; ; attempt++) {
    res = first && attempt === 0 ? first.res : http.request(method, `${BASE}${path}`, body ? JSON.stringify(body) : null, {
      headers: Object.assign({ 'Content-Type': 'application/json' }, headers),
      tags: { name, minute },
      timeout,
    });
    const after = res.status === 503 ? Number(res.headers['Retry-After']) : 0;
    if (after) busy.add(1, { name });
    if (!after || attempt >= RETRIES) break;
    pauseFor(after + Math.random());
  }
  // One of several sent together has its own time, not the slowest one's.
  const own = first && res === first.res && res.status !== 0 ? res.timings.blocked + res.timings.duration : Date.now() - asked;
  took.add(own, { name, minute });
  const good = ok.includes(res.status);
  failed.add(!good, { name, minute });
  if (!good) outcome(`${name} ${res.status === 0 ? 'no answer (' + res.error_code + ')' : res.status}`);
  return res;
};

// Several reads at the same moment, as a browser sends them.
const together = (reads) => {
  const asked = Date.now();
  const answers = http.batch(reads.map(([path, o]) => ['GET', `${BASE}${path}`, null, { headers: o.headers, tags: { name: o.name, minute: minuteTag(o.since || started) }, timeout: '30s' }]));
  return reads.map(([path, o], i) => call('GET', path, null, Object.assign({ first: { res: answers[i], asked } }, o)));
};

// BROWSER=1: with the event page a buyer asks for the feature flags, as the
// site does. It shows no tickets until it has both.
export const BROWSER = __ENV.BROWSER === '1';

const QR_SECRET = 'load-test-checkin-qr-secret-not-a-real-one';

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
    const page = [`/api/public-events/${shareToken}`, opts('event page')];
    const answers = BROWSER ? together([page, ['/api/config/features', opts('feature flags')]]) : [call('GET', page[0], null, page[1])];
    if (answers.some((res) => res.status !== 200)) return 'page failed';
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
