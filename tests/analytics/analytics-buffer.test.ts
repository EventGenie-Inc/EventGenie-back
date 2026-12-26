import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, vi } from 'vitest';
import { installFirebaseMock, createActor, prisma, type Actor } from '../helpers/team.js';
import { saveTierConfigs, writeTierConfig } from '../helpers/tier-config.js';
import { ALLOWED, makePublicKey, publicGet } from '../public-api/helpers.js';
import { createVendorOrg, deleteVendorOrgs, type VendorOrg } from '../vendor/helpers.js';
import { pageSpace } from '../vendor-page/helpers.js';
import {
  FLUSH_BATCH_ROWS,
  FLUSH_INTERVAL_MS,
  countOne,
  flushAnalytics,
  startAnalytics,
  stopAnalytics,
  waitingCounts,
} from '../../src/modules/analytics/analytics-buffer.js';
import * as reporting from '../../src/shared/monitoring/error-reporting.js';
import { closeDown } from '../../src/shutdown.js';
import { CHROME, ANALYTICS_TIER, beacon, counted, deleteCounts, publicEvent, resetAnalytics, saved } from './helpers.js';

// Ticket 18, Round 5: from memory to the table. Batches, shutdown, a
// database that fails, the South African day, many at once, and nothing
// about a visitor in the table or the log.

const tenantIds: string[] = [];
let org: VendorOrg;
let superAdmin: Actor;
let key: string;
let restoreTiers: () => Promise<void>;

beforeAll(async () => {
  restoreTiers = await saveTierConfigs(['ELEVATE']);
  await writeTierConfig('ELEVATE', ANALYTICS_TIER);
  superAdmin = await createActor('SUPER_ADMIN', null);
  key = (await makePublicKey(superAdmin.id)).key;
  org = await createVendorOrg(tenantIds);
}, 60_000);
afterAll(async () => {
  await deleteCounts(tenantIds);
  await deleteVendorOrgs(tenantIds);
  await prisma.apiKey.deleteMany({ where: { createdByUserId: superAdmin.id } });
  await prisma.termsAcceptance.deleteMany({ where: { userId: superAdmin.id } });
  await prisma.user.delete({ where: { id: superAdmin.id } });
  await restoreTiers();
}, 60_000);
beforeEach(() => {
  installFirebaseMock();
  vi.stubEnv('ALLOWED_ORIGINS', ALLOWED);
  resetAnalytics();
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

const event = (o = {}) => publicEvent(org.tenantId, org.admin.id, o);
const view = (subjectId: string) => ({ subjectType: 'EVENT', subjectId, metric: 'VIEW', source: 'EVENT_PAGE' });
const subject = (subjectId: string) => ({ subjectType: 'EVENT', subjectId }) as const;

describe('flushing', () => {
  it("adds to the day's row, one per subject, metric and source, with the subject's organisation", async () => {
    const e = await event();
    const space = await pageSpace(org.tenantId, org.admin.id);
    for (let i = 0; i < 3; i++) countOne(subject(e.id), 'VIEW', 'EVENT_PAGE');
    countOne(subject(e.id), 'VIEW', 'SHARE_LINK');
    countOne({ subjectType: 'VENDOR', subjectId: space.id }, 'CLICK_WEBSITE', 'WEBSITE');
    expect(await saved(e.id)).toEqual([]);
    await flushAnalytics();
    expect(waitingCounts()).toEqual([]);
    countOne(subject(e.id), 'VIEW', 'EVENT_PAGE');
    await flushAnalytics();
    const rows = await saved(e.id);
    expect(rows.map((r) => [r.source, r.count, r.tenantId]).sort()).toEqual([['EVENT_PAGE', 4, org.tenantId], ['SHARE_LINK', 1, org.tenantId]]);
    expect(await saved(space.id)).toMatchObject([{ subjectType: 'VENDOR', metric: 'CLICK_WEBSITE', count: 1, tenantId: org.tenantId }]);
  });

  it('many rows go in batches, not one statement each; a subject that is gone is left out', async () => {
    const e = await event();
    const start = Date.UTC(2020, 0, 1, 12);
    const days = FLUSH_BATCH_ROWS + 20;
    for (let i = 0; i < days; i++) countOne(subject(e.id), 'VIEW', 'EVENT_PAGE', new Date(start + i * 86_400_000));
    countOne(subject('gone'), 'VIEW', 'EVENT_PAGE');
    const statements = vi.spyOn(prisma, '$executeRaw');
    await flushAnalytics();
    expect(statements).toHaveBeenCalledTimes(2);
    expect(await saved(e.id)).toHaveLength(days);
    expect(await saved('gone')).toEqual([]);
  });

  it('every few seconds once the server starts it, and once more on shutdown, before the database is disconnected', async () => {
    const e = await event();
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    startAnalytics();
    countOne(subject(e.id), 'VIEW', 'EVENT_PAGE');
    vi.advanceTimersByTime(FLUSH_INTERVAL_MS - 1);
    expect(waitingCounts()).toHaveLength(1);
    vi.advanceTimersByTime(1);
    // Taken by the timer's own flush; the call below only waits for it.
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(waitingCounts()).toEqual([]);
    await flushAnalytics();
    expect((await saved(e.id))[0]!.count).toBe(1);

    countOne(subject(e.id), 'VIEW', 'EVENT_PAGE');
    let atDisconnect = -1;
    const disconnect = vi.spyOn(prisma, '$disconnect').mockImplementation(async () => {
      atDisconnect = (await saved(e.id))[0]!.count;
    });
    await closeDown();
    expect(disconnect).toHaveBeenCalledTimes(1);
    expect(atDisconnect).toBe(2);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('a shutdown during a flush waits for it and saves what came after', async () => {
    const e = await event();
    countOne(subject(e.id), 'VIEW', 'EVENT_PAGE');
    const underWay = flushAnalytics();
    await Promise.resolve();
    countOne(subject(e.id), 'VIEW', 'EVENT_PAGE');
    await stopAnalytics();
    expect((await saved(e.id))[0]!.count).toBe(2);
    await underWay;
  });

  it('a database that fails keeps the counts for the next try, and says so once', async () => {
    const e = await event();
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    vi.spyOn(prisma, '$executeRaw').mockRejectedValueOnce(new Error('down')).mockRejectedValueOnce(new Error('down'));
    countOne(subject(e.id), 'VIEW', 'EVENT_PAGE');
    await flushAnalytics();
    countOne(subject(e.id), 'VIEW', 'EVENT_PAGE');
    await flushAnalytics();
    expect(counted(e.id, 'VIEW')).toBe(2);
    expect(error).toHaveBeenCalledTimes(1);
    await flushAnalytics();
    expect((await saved(e.id))[0]!.count).toBe(2);
  });
});

it('a day is a South African day, the one the view was made on, not saved on', async () => {
  const e = await event();
  const at = async (iso: string) => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date(iso) });
    expect((await beacon(view(e.id))).status).toBe(204);
  };
  await at('2026-12-25T21:59:59.999Z'); // 23:59:59.999 on the 25th
  await at('2026-12-25T22:00:00.000Z'); // midnight, the 26th
  await at('2026-12-26T21:59:59.999Z');
  await flushAnalytics();
  vi.useRealTimers();
  const rows = (await saved(e.id)).map((r) => [r.date.toISOString().slice(0, 10), r.count]).sort();
  expect(rows).toEqual([['2026-12-25', 1], ['2026-12-26', 2]]);
});

describe('many at once', () => {
  it('300 beacons for one event while it keeps flushing: exactly 300, no errors, and none waits for the table', async () => {
    const e = await event();
    const error = vi.spyOn(console, 'error');
    const flushes: Promise<void>[] = [];
    for (let i = 0; i < 300; i += 50) {
      const batch = Promise.all(Array.from({ length: 50 }, () => beacon(view(e.id))));
      flushes.push(flushAnalytics());
      expect((await batch).map((r) => r.status)).toEqual(Array(50).fill(204));
    }
    await Promise.all([...flushes, flushAnalytics()]);
    expect((await saved(e.id)).map((r) => r.count)).toEqual([300]);
    expect(error).not.toHaveBeenCalled();

    // The table locked by someone else: a beacon still answers.
    await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`LOCK TABLE "AnalyticsDailyCount" IN ACCESS EXCLUSIVE MODE`;
      const answered = await Promise.race([beacon(view(e.id)).then((r) => r.status), new Promise((r) => setTimeout(() => r('waited'), 3_000))]);
      expect(answered).toBe(204);
    }, { timeout: 10_000 });
  });

  it('two servers saving the same rows at the same moment: exact, no deadlock', async () => {
    const events = await Promise.all(Array.from({ length: 12 }, () => event()));
    const error = vi.spyOn(console, 'error');
    vi.resetModules();
    const other = await import('../../src/modules/analytics/analytics-buffer.js');
    expect(other.flushAnalytics).not.toBe(flushAnalytics);
    const metrics = ['VIEW', 'CLICK_REGISTER', 'CLICK_TICKETS'] as const;
    const day = Date.UTC(2021, 0, 1, 12);
    const rounds = 15;
    for (let round = 0; round < rounds; round++) {
      for (const e of events) for (const m of metrics) for (let d = 0; d < 10; d++) countOne(subject(e.id), m, 'EVENT_PAGE', new Date(day + d * 86_400_000));
      for (const e of [...events].reverse()) for (const m of [...metrics].reverse()) for (let d = 9; d >= 0; d--) other.countOne(subject(e.id), m, 'EVENT_PAGE', new Date(day + d * 86_400_000));
      await Promise.all([flushAnalytics(), other.flushAnalytics()]);
    }
    const rows = await prisma.analyticsDailyCount.findMany({ where: { subjectId: { in: events.map((e) => e.id) } } });
    expect(rows).toHaveLength(12 * 3 * 10);
    expect(new Set(rows.map((r) => r.count))).toEqual(new Set([rounds * 2]));
    expect(error).not.toHaveBeenCalled();
  });
});

describe('nothing about a visitor', () => {
  it('the table has exactly these columns', async () => {
    const columns = await prisma.$queryRaw<{ name: string; type: string }[]>`
      SELECT column_name::text AS name, udt_name::text AS type FROM information_schema.columns
      WHERE table_name = 'AnalyticsDailyCount' ORDER BY 1`;
    expect(columns).toEqual([
      { name: 'count', type: 'int4' },
      { name: 'date', type: 'date' },
      { name: 'metric', type: 'AnalyticsMetric' },
      { name: 'source', type: 'AnalyticsSource' },
      { name: 'subjectId', type: 'text' },
      { name: 'subjectType', type: 'AnalyticsSubjectType' },
      { name: 'tenantId', type: 'text' },
    ]);
  });

  it('no address, browser or hash in a row, a log line, an error report or an answer: counted, refused and failing', async () => {
    const e = await event();
    const address = '198.51.100.77';
    const agent = `${CHROME} VisitorMark/9`;
    const output: unknown[] = [];
    for (const level of ['log', 'info', 'warn', 'error', 'debug'] as const) vi.spyOn(console, level).mockImplementation((...args) => void output.push(...args));
    const report = vi.spyOn(reporting, 'reportError').mockImplementation((err) => {
      output.push(err);
      return false;
    });

    const answers = [
      await beacon(view(e.id), { address, agent, key }),
      await beacon(view(e.id), { address, agent }),
      await beacon(view('nothing'), { address, agent }),
      await beacon({}, { address, agent }),
      await beacon(view(e.id), { address, agent, key: 'evl_pk_wrong' }),
      await publicGet('/public/v1/events', key).set('X-Forwarded-For', address).set('User-Agent', agent),
    ];
    const { rememberedRepeats } = await import('../../src/modules/analytics/analytics-visitor.util.js');
    // The database's own error may quote what it was given.
    vi.spyOn(prisma, '$executeRaw').mockRejectedValueOnce(new Error(`failed for ${address} ${agent}`));
    await flushAnalytics();
    await flushAnalytics();
    expect(answers.map((r) => r.status)).toEqual([204, 204, 404, 400, 401, 200]);
    expect(report).toHaveBeenCalledWith(expect.objectContaining({ message: 'analytics flush failed (Error)' }));
    expect(output.length).toBeGreaterThan(3);

    const text = [
      ...output.map((o) => (o instanceof Error ? `${o.message} ${o.stack}` : typeof o === 'string' ? o : JSON.stringify(o))),
      ...answers.flatMap((r) => [r.text, JSON.stringify(r.headers)]),
      JSON.stringify(await prisma.analyticsDailyCount.findMany({ where: { tenantId: org.tenantId } })),
      JSON.stringify(await prisma.apiKey.findMany()),
    ].join('\n');
    expect(text).toContain(e.id);
    for (const secret of [address, 'VisitorMark', ...rememberedRepeats()]) expect(text).not.toContain(secret);
    for (const res of answers) expect(res.headers['set-cookie']).toBeUndefined();
  });
});

