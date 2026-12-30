// B. The last 100 tickets: 2,000 buyers at once, no pauses. Being told it is
// sold out is a right answer; run.mjs then checks the stock in the database.
// Docker Desktop's port on Windows refuses 2,000 new connections in one
// instant, so every buyer connects first, over LEAD_IN seconds, and they all
// start together after it.
import http from 'k6/http';
import { sleep } from 'k6';
import exec from 'k6/execution';
import { BASE, BROWSER, STATS, buy, outcome, summary } from './lib.js';

const BUYERS = Number(__ENV.BUYERS || 2000);
const LEAD_IN = 15; // seconds; run.mjs leaves them out of its figures
const thresholds = { failed: ['rate<0.01'], 'took{name:checkout}': ['p(95)<10000'] };
for (const name of ['event page', 'quote', 'order status', ...(BROWSER ? ['feature flags'] : [])]) thresholds[`took{name:${name}}`] = ['p(95)<10000'];

export const options = {
  summaryTrendStats: STATS,
  thresholds,
  scenarios: { crowd: { executor: 'per-vu-iterations', vus: BUYERS, iterations: 1, maxDuration: '5m' } },
};
export default function () {
  const start = exec.scenario.startTime + LEAD_IN * 1000;
  sleep((exec.vu.idInTest / BUYERS) * (LEAD_IN - 5));
  // One connection for each thing they first ask for.
  const hello = ['GET', `${BASE}/__lt/hello`, null, { tags: { name: 'hello' } }];
  for (let i = 0; i < 5 && http.batch(BROWSER ? [hello, hello] : [hello]).some((res) => res.status !== 204); i++) sleep(0.5);
  sleep(Math.max(0, start - Date.now()) / 1000);
  outcome(buy({ shareToken: 'a'.repeat(64), n: exec.vu.idInTest, since: start, types: ['lttypesalegen'.padEnd(24, '0')], think: [[0, 0], [0, 0]], sleep }));
}
export const handleSummary = summary;
