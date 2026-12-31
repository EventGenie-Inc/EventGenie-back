// C. The door: 100 scanners, 1,000 scans a minute between them for 20
// minutes. 2% scan a ticket again (it must say "already checked in", never
// check in twice) and 1% hold a code of another event (it must be refused).
// After every green the scanner asks how many are in, as the site's does from
// EG-80's Round 3b on, and the answer must have its own scan in it. COUNTS=0:
// only the scans.
// RAMP=1 carries on afterwards, 1,000 a minute more each minute, until over 5%
// of requests fail or the scans' p95 passes 5 seconds: the breaking point.
import exec from 'k6/execution';
import { Rate } from 'k6/metrics';
import { STATS, call, outcome, qrCode, summary } from './lib.js';

const RATE = Number(__ENV.SCANS_PER_MINUTE || 1000);
const MINUTES = Number(__ENV.MINUTES || 20);
const RAMP_MINUTES = __ENV.RAMP === '1' ? Number(__ENV.RAMP_MINUTES || 12) : 0;
const RAMP_STEP = Number(__ENV.RAMP_STEP || 1000);
const COUNTS = __ENV.COUNTS !== '0';
const wrong = new Rate('wrong_answer');
const EVENT = 'lteventdoor'.padEnd(24, '0');
const DAY = 'ltdaydoor'.padEnd(24, '0');

const thresholds = {
  'took{name:scan}': ['p(95)<1000'], failed: ['rate<0.01'], wrong_answer: ['rate==0'], dropped_iterations: ['count<100'],
};
// One count a second for everyone, so an answer takes up to a second.
if (COUNTS) thresholds['took{name:counts}'] = ['p(95)<2000'];
for (let m = 1; m <= MINUTES + RAMP_MINUTES; m++) {
  thresholds[`failed{minute:${m}}`] = [{ threshold: 'rate<0.05', abortOnFail: true, delayAbortEval: '10s' }];
  thresholds[`took{name:scan,minute:${m}}`] = [{ threshold: 'p(95)<5000', abortOnFail: true, delayAbortEval: '10s' }];
  thresholds[`http_reqs{minute:${m}}`] = ['count>=0'];
}
const ramp = Array.from({ length: RAMP_MINUTES }, (_, i) => RATE + RAMP_STEP * (i + 1)).flatMap((r) => [{ target: r, duration: '0s' }, { target: r, duration: '1m' }]);

export const options = {
  summaryTrendStats: STATS,
  thresholds,
  scenarios: {
    door: { executor: 'ramping-arrival-rate', startRate: RATE, timeUnit: '1m', preAllocatedVUs: 100, maxVUs: RAMP_MINUTES ? 1000 : 100, gracefulStop: '30s', stages: [{ target: RATE, duration: `${MINUTES}m` }, ...ramp] },
  },
};

// Signed in by run.mjs: k6 has no RSA signing of its own.
const scanners = JSON.parse(open(__ENV.SCANNERS));
let inBefore = 0; // what this phone last showed
export default function () {
  const n = exec.scenario.iterationInTest;
  // Past 100 VUs a phone has a second scan in flight: still 100 accounts.
  const scanner = ((exec.vu.idInTest - 1) % 100) + 1;
  const since = exec.scenario.startTime;
  const headers = Object.assign({ 'X-Forwarded-For': `10.200.0.${scanner}` }, scanners[scanner - 1]);

  // In every 100 scans: 2 repeats of a ticket scanned 1,000 to 2,000 scans
  // ago, 1 wrong event, 97 new tickets.
  const slot = n % 100;
  const kind = slot === 99 ? 'wrong event' : slot >= 97 && n >= 2000 ? 'repeat' : 'new';
  const code = kind === 'wrong event' ? qrCode('othr', 1 + (n % 1000)) : qrCode('door', 1 + (kind === 'repeat' ? n - 1000 - slot : n) % 95000);
  const res = call('POST', `/api/events/${EVENT}/check-in/scan`, { eventDayId: DAY, payload: code }, { name: 'scan', since, ok: [200], headers });
  if (res.status !== 200) return;
  const result = res.json('data.result');
  const reason = res.json('data.reason');
  const right = { new: result === 'GREEN', repeat: result === 'AMBER', 'wrong event': result === 'RED' && reason === 'WRONG_EVENT' }[kind];
  wrong.add(!right);
  outcome(`${kind}: ${result}${reason ? ' ' + reason : ''}`);

  if (!COUNTS || result !== 'GREEN') return;
  const counts = call('GET', `/api/events/${EVENT}/check-in/days/${DAY}/counts`, null, { name: 'counts', since, ok: [200], headers });
  if (counts.status !== 200) return;
  const inNow = counts.json('data.arrived');
  if (inNow <= inBefore) outcome(`counts without their own scan: ${inBefore}, then ${inNow}`);
  wrong.add(inNow <= inBefore);
  inBefore = inNow;
}
export const handleSummary = summary;
