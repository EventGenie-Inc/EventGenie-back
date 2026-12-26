import { type AnalyticsMetric, type AnalyticsSource } from '@prisma/client';
import prisma from '../../shared/prisma/prisma.client.js';
import { reportError } from '../../shared/monitoring/error-reporting.js';
import { sastDay } from '../../shared/utils/sast-date.util.js';
import { type AnalyticsSubject } from './analytics.types.js';
import { forgetExpiredRepeats } from './analytics-visitor.util.js';

// ─────────────────────────────────────────
//  THE COUNTS WAITING TO BE SAVED (Ticket 18, Round 5)
//
//  Counting is adding to a number in memory: no request ever waits on the
//  database for it. Every FLUSH_INTERVAL_MS, and on shutdown
//  (stopAnalytics, from shutdown.ts), what has gathered is added to
//  AnalyticsDailyCount in batches of FLUSH_BATCH_ROWS rows, one row per
//  subject, day, metric and source however many visitors made it. So a busy
//  page is one row's update every few seconds, never a queue on its lock.
//
//  - The day is the South African day the count was MADE, not flushed.
//  - One flush at a time, each batch's rows in primary key order, so two
//    instances (a deploy's overlap) take row locks in the same order and
//    can't deadlock.
//  - A batch that fails goes back into memory for the next flush, and the
//    rest with it. A crash loses what is in memory: at most a few seconds
//    of counts (accepted: Levy, 26 Dec).
//  - Past MAX_WAITING_ROWS different rows (the database away for long) new
//    ones are dropped rather than filling the memory.
//  - A subject's organisation is read from its own row as it is saved. A
//    subject that no longer exists is left out.
// ─────────────────────────────────────────

export const FLUSH_INTERVAL_MS = 5_000;
export const FLUSH_BATCH_ROWS = 500;
export const MAX_WAITING_ROWS = 50_000;
const SHUTDOWN_FLUSH_LIMIT_MS = 5_000;

interface WaitingRow extends AnalyticsSubject {
  date: string;
  metric: AnalyticsMetric;
  source: AnalyticsSource;
  count: number;
}

const waiting = new Map<string, WaitingRow>();

const keyOf = (r: Omit<WaitingRow, 'count'>): string => [r.subjectType, r.subjectId, r.date, r.metric, r.source].join('|');

const add = (row: WaitingRow): void => {
  const key = keyOf(row);
  const existing = waiting.get(key);
  if (existing) existing.count += row.count;
  else if (waiting.size < MAX_WAITING_ROWS) waiting.set(key, { ...row });
};

export const countOne = (subject: AnalyticsSubject, metric: AnalyticsMetric, source: AnalyticsSource, now: Date = new Date()): void =>
  add({ subjectType: subject.subjectType, subjectId: subject.subjectId, date: sastDay(now), metric, source, count: 1 });

const save = (rows: WaitingRow[]): Promise<number> => prisma.$executeRaw`
  INSERT INTO "AnalyticsDailyCount" AS c ("subjectType", "subjectId", "date", "metric", "source", "tenantId", "count")
  SELECT v."subjectType"::"AnalyticsSubjectType", v."subjectId", v."date"::date, v."metric"::"AnalyticsMetric",
         v."source"::"AnalyticsSource", coalesce(e."tenantId", s."tenantId"), v."count"
  FROM unnest(
    ${rows.map((r) => r.subjectType)}::text[],
    ${rows.map((r) => r.subjectId)}::text[],
    ${rows.map((r) => r.date)}::text[],
    ${rows.map((r) => r.metric)}::text[],
    ${rows.map((r) => r.source)}::text[],
    ${rows.map((r) => r.count)}::int[]
  ) AS v("subjectType", "subjectId", "date", "metric", "source", "count")
  LEFT JOIN "Event" e ON v."subjectType" = 'EVENT' AND e."id" = v."subjectId"
  LEFT JOIN "VendorSpace" s ON v."subjectType" = 'VENDOR' AND s."id" = v."subjectId"
  WHERE e."id" IS NOT NULL OR s."id" IS NOT NULL
  ORDER BY 1, 2, 3, 4, 5
  ON CONFLICT ("subjectType", "subjectId", "date", "metric", "source")
  DO UPDATE SET "count" = c."count" + EXCLUDED."count"`;

let failing = false;

const flushOnce = async (): Promise<void> => {
  const rows = [...waiting.entries()].sort(([a], [b]) => (a < b ? -1 : 1)).map(([, row]) => row);
  waiting.clear();
  for (let start = 0; start < rows.length; start += FLUSH_BATCH_ROWS) {
    try {
      await save(rows.slice(start, start + FLUSH_BATCH_ROWS));
      failing = false;
    } catch (err) {
      rows.slice(start).forEach(add);
      // Its name only, and once until it works again, not every few seconds.
      if (!failing) {
        const name = err instanceof Error ? err.name : 'unknown';
        console.error(`[analytics] could not save the counts (${name}); they are kept for the next try`);
        reportError(new Error(`analytics flush failed (${name})`));
      }
      failing = true;
      return;
    }
  }
};

// Never rejects. Called while another flush runs, it follows that one, so
// awaiting it means everything counted before the call has been tried.
let last: Promise<void> = Promise.resolve();
let running = 0;
export const flushAnalytics = (): Promise<void> => {
  running += 1;
  last = last.then(flushOnce).finally(() => {
    running -= 1;
  });
  return last;
};

let timer: NodeJS.Timeout | null = null;

// Started by server.ts only, so nothing that imports the app starts a timer.
export const startAnalytics = (): void => {
  if (timer) return;
  timer = setInterval(() => {
    forgetExpiredRepeats();
    if (running === 0) void flushAnalytics();
  }, FLUSH_INTERVAL_MS);
  timer.unref();
};

// The last flush, before the database is disconnected. Bounded, so a
// database that doesn't answer never holds a deploy up.
export const stopAnalytics = async (): Promise<void> => {
  if (timer) clearInterval(timer);
  timer = null;
  let limit: NodeJS.Timeout | undefined;
  await Promise.race([
    flushAnalytics(),
    new Promise<void>((resolve) => {
      limit = setTimeout(resolve, SHUTDOWN_FLUSH_LIMIT_MS);
    }),
  ]);
  clearTimeout(limit);
};

// For tests.
export const waitingCounts = (): WaitingRow[] => [...waiting.values()].map((r) => ({ ...r }));
export const clearWaitingCounts = (): void => waiting.clear();
