// A. The on-sale rush: 20,000 buyers arrive over 10 minutes, the first minute
// 100 of them and each minute more than the last (100, 522, 944 ... 3,900).
// Stops at the minute where over 5% of requests fail or p95 checkout passes
// 10 seconds. PAST_FIRST_BREAK=1 carries on to 50% and 25 seconds instead, to
// see what breaks after the first thing does.
import { sleep } from 'k6';
import exec from 'k6/execution';
import { BROWSER, STATS, buy, outcome, summary } from './lib.js';

const MINUTES = Number(__ENV.MINUTES || 10);
const EXTRA = Number(__ENV.EXTRA_MINUTES || 0); // keep raising past 20,000, to find the limit
const TOTAL = Number(__ENV.BUYERS || 20000);
const FIRST = Number(__ENV.FIRST_MINUTE || 100);
const LAST = (2 * TOTAL) / MINUTES - FIRST;
const rate = (m) => Math.round(FIRST + ((LAST - FIRST) * (m - 1)) / (MINUTES - 1));
const minutes = Array.from({ length: MINUTES + EXTRA }, (_, i) => i + 1);

const PAST = __ENV.PAST_FIRST_BREAK === '1';
const thresholds = { 'took{name:checkout}': ['p(95)<2000'], failed: ['rate<0.01'] };
for (const name of ['event page', 'quote', 'order status', ...(BROWSER ? ['feature flags'] : [])]) thresholds[`took{name:${name}}`] = ['p(95)<1000'];
for (const m of [...minutes, minutes.length + 1, minutes.length + 2]) {
  thresholds[`failed{minute:${m}}`] = [{ threshold: PAST ? 'rate<0.5' : 'rate<0.05', abortOnFail: true, delayAbortEval: '10s' }];
  thresholds[`took{name:checkout,minute:${m}}`] = [{ threshold: PAST ? 'p(95)<25000' : 'p(95)<10000', abortOnFail: true, delayAbortEval: '10s' }];
  thresholds[`took{name:event page,minute:${m}}`] = ['p(95)<60000'];
  thresholds[`http_reqs{minute:${m}}`] = ['count>=0'];
}

export const options = {
  summaryTrendStats: STATS,
  thresholds,
  // Each minute holds its own steady rate, so a minute's figures are that rate's.
  scenarios: {
    rush: {
      executor: 'ramping-arrival-rate', startRate: rate(1), timeUnit: '1m', preAllocatedVUs: 500, maxVUs: Number(__ENV.MAX_VUS || 7000), gracefulStop: '60s',
      stages: minutes.flatMap((m) => [{ target: rate(m), duration: '0s' }, { target: rate(m), duration: '1m' }]),
    },
  },
};

export default function () {
  const n = exec.scenario.iterationInTest + 1;
  const types = ['lttypesalegen', 'lttypesalegen', 'lttypesalegen', 'lttypesalegen', 'lttypesalegen', 'lttypesalegen', 'lttypesalegen', 'lttypesalegen', 'lttypesalegold', 'lttypesalevip'].map((t) => t.padEnd(24, '0'));
  outcome(buy({ shareToken: 'a'.repeat(64), n, since: exec.scenario.startTime, types, think: [[2, 6], [5, 15]], sleep }));
}
export const handleSummary = summary;
