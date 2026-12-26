import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, vi } from 'vitest';
import { installFirebaseMock, createActor, createTenant, prisma, type Actor } from '../helpers/team.js';
import { saveTierConfigs, writeTierConfig } from '../helpers/tier-config.js';
import { ALLOWED, STAGING, makePublicKey, publicGet } from '../public-api/helpers.js';
import { createVendorOrg, deleteVendorOrgs, type VendorOrg } from '../vendor/helpers.js';
import { freshSlug, pageSpace } from '../vendor-page/helpers.js';
import { waitingCounts } from '../../src/modules/analytics/analytics-buffer.js';
import { TRACKS_PER_IP_PER_MINUTE } from '../../src/modules/analytics/analytics-track.middleware.js';
import { clearTrackAnswers } from '../../src/modules/analytics/analytics-track.service.js';
import { MAX_REMEMBERED, REPEAT_WINDOW_MS, clearRepeats, forgetExpiredRepeats, isKnownBot, isRepeat, rememberedRepeats } from '../../src/modules/analytics/analytics-visitor.util.js';
import { ANALYTICS_TIER, CHROME, beacon, counted, freshAddress, publicEvent, resetAnalytics } from './helpers.js';

// Ticket 18, Round 5: POST /public/v1/track, the views and clicks a browser
// reports, and everything it refuses or leaves out.

const tenantIds: string[] = [];
let org: VendorOrg;
let superAdmin: Actor;
let key: { id: string; key: string };
let event: { id: string; shareToken: string | null };
let vendorId: string;
let restoreTiers: () => Promise<void>;

beforeAll(async () => {
  restoreTiers = await saveTierConfigs(['ELEVATE', 'FREE']);
  await writeTierConfig('ELEVATE', ANALYTICS_TIER);
  await writeTierConfig('FREE', { vendorMarketplace: false, publicVendorListing: false, vendorPublicPage: false, publicEventsOnWebsite: false });
  superAdmin = await createActor('SUPER_ADMIN', null);
  key = await makePublicKey(superAdmin.id);
  org = await createVendorOrg(tenantIds);
  event = await publicEvent(org.tenantId, org.admin.id);
  vendorId = (await pageSpace(org.tenantId, org.admin.id, { publicPageEnabled: true, pageSlug: freshSlug('tr') })).id;
}, 60_000);
afterAll(async () => {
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
afterEach(() => vi.unstubAllEnvs());

const eventView = (o = {}) => ({ subjectType: 'EVENT', subjectId: event.id, metric: 'VIEW', source: 'EVENT_PAGE', ...o });
const vendorView = (o = {}) => ({ subjectType: 'VENDOR', subjectId: vendorId, metric: 'VIEW', source: 'VENDOR_PAGE', ...o });

describe('what is counted', () => {
  it('every view and click the pages can report: 204, nothing in the answer, one count each', async () => {
    const cases = [
      ...['VIEW', 'CLICK_REGISTER', 'CLICK_TICKETS'].flatMap((metric) => ['WEBSITE', 'EVENT_PAGE'].map((source) => eventView({ metric, source }))),
      ...['VIEW', 'CLICK_WEBSITE'].flatMap((metric) => ['WEBSITE', 'VENDOR_PAGE', 'APP_DISCOVERY'].map((source) => vendorView({ metric, source }))),
    ];
    for (const body of cases) {
      const res = await beacon(body, { key: key.key });
      expect([res.status, res.text], JSON.stringify(body)).toEqual([204, '']);
      expect(res.headers['cache-control']).toBe('no-store');
    }
    expect(waitingCounts().map((r) => r.count)).toEqual(cases.map(() => 1));
  });

  it("from e-velope's own pages without a key, and by the event's share token (counted under its id, the token nowhere)", async () => {
    expect((await beacon(eventView({ subjectId: event.shareToken, metric: 'CLICK_REGISTER' }))).status).toBe(204);
    expect(counted(event.id, 'CLICK_REGISTER', 'EVENT_PAGE')).toBe(1);
    expect(JSON.stringify(waitingCounts())).not.toContain(event.shareToken);
  });

  it("a public event that isn't on the website: its page's views count, the website's don't", async () => {
    const quiet = await publicEvent(org.tenantId, org.admin.id, { showOnWebsite: false });
    expect((await beacon(eventView({ subjectId: quiet.id }))).status).toBe(204);
    expect((await beacon(eventView({ subjectId: quiet.id, source: 'WEBSITE' }))).body.code).toBe('TRACK_SUBJECT_NOT_FOUND');
    expect(counted(quiet.id, 'VIEW')).toBe(1);
  });
});

describe('refused', () => {
  it('a wrong key, a revoked one, one from another site; no key from no page or from another site', async () => {
    const revoked = await makePublicKey(superAdmin.id);
    await prisma.apiKey.update({ where: { id: revoked.id }, data: { revokedAt: new Date() } });
    const answers = [
      await beacon(eventView(), { key: 'evl_pk_wrong' }),
      await beacon(eventView(), { key: revoked.key }),
      await beacon(eventView(), { key: key.key, origin: STAGING }),
      await beacon(eventView(), { origin: null }),
      await beacon(eventView(), { origin: 'https://elsewhere.example' }),
    ];
    expect(answers.map((r) => [r.status, r.body.code])).toEqual([
      [401, 'API_KEY_INVALID'],
      [401, 'API_KEY_INVALID'],
      [403, 'API_KEY_ORIGIN_NOT_ALLOWED'],
      [401, 'API_KEY_REQUIRED'],
      [403, undefined], // The CORS rule, before the route.
    ]);
    expect(waitingCounts()).toEqual([]);
  });

  it('a body that makes no sense, and what the server counts itself', async () => {
    const bad = [
      {},
      [],
      eventView({ subjectType: 'GUEST' }),
      eventView({ subjectId: '' }),
      eventView({ subjectId: 7 }),
      eventView({ subjectId: 'x'.repeat(101) }),
      eventView({ metric: 'APPEARANCE' }),
      eventView({ metric: 'CLICK_WEBSITE' }),
      vendorView({ metric: 'CLICK_TICKETS' }),
      eventView({ source: 'SHARE_LINK' }),
      eventView({ source: 'VENDOR_PAGE' }),
      vendorView({ source: 'EVENT_PAGE' }),
    ];
    for (const body of bad) {
      const res = await beacon(body);
      expect([res.status, res.body.code], JSON.stringify(body)).toEqual([400, 'TRACK_INVALID']);
    }
    expect(waitingCounts()).toEqual([]);
  });

  it("an event that doesn't exist or isn't public: the same 404 whatever the reason", async () => {
    const make = (o: Record<string, unknown>) => publicEvent(org.tenantId, org.admin.id, o);
    const free = await createTenant();
    tenantIds.push(free.id);
    await prisma.tenant.update({ where: { id: free.id }, data: { subscriptionTier: 'FREE' } });
    const hidden = [
      { id: 'no-such-event' },
      await make({ visibility: 'PRIVATE', showOnWebsite: false }),
      await make({ status: 'DRAFT' }),
      await make({ status: 'CANCELLED' }),
      await make({ isArchived: true }),
    ];
    const bodies = [
      ...hidden.flatMap(({ id }) => ['EVENT_PAGE', 'WEBSITE'].map((source) => eventView({ subjectId: id, source }))),
      // Switched on, but the plan no longer has the website.
      eventView({ subjectId: (await publicEvent(free.id, org.admin.id)).id, source: 'WEBSITE' }),
    ];
    const answers = await Promise.all(bodies.map((b) => beacon(b)));
    for (const res of answers) {
      expect([res.status, res.body]).toEqual([404, { status: 'error', message: "This event or vendor isn't public.", code: 'TRACK_SUBJECT_NOT_FOUND' }]);
    }
    expect(waitingCounts()).toEqual([]);
  });

  it("a vendor that doesn't exist, is hidden or archived, or whose page is off", async () => {
    const pageOff = await pageSpace(org.tenantId, org.admin.id, { pageSlug: freshSlug('of') });
    const hidden = await pageSpace(org.tenantId, org.admin.id, { publicPageEnabled: true, pageSlug: freshSlug('hi') });
    await prisma.vendorSpace.update({ where: { id: hidden.id }, data: { isActive: false } });
    const status = async (subjectId: string, source: string) => (await beacon(vendorView({ subjectId, source }))).status;
    for (const source of ['WEBSITE', 'VENDOR_PAGE', 'APP_DISCOVERY']) {
      expect([await status('no-such-vendor', source), await status(hidden.id, source)], source).toEqual([404, 404]);
    }
    expect([await status(pageOff.id, 'VENDOR_PAGE'), await status(pageOff.id, 'WEBSITE')]).toEqual([404, 204]);
  });

  it('publicWebsite off: the global 404', async () => {
    vi.stubEnv('FEATURES_DISABLED', 'publicWebsite');
    const res = await beacon(eventView(), { key: key.key });
    expect([res.status, res.body.message]).toEqual([404, 'Route not found']);
  });

  it(`more than ${TRACKS_PER_IP_PER_MINUTE} a minute from one address: 429, and that address can still read`, async () => {
    const address = freshAddress();
    const statuses: number[] = [];
    for (let i = 0; i < TRACKS_PER_IP_PER_MINUTE; i += 30) {
      statuses.push(...(await Promise.all(Array.from({ length: 30 }, () => beacon(eventView(), { key: key.key, address })))).map((r) => r.status));
    }
    expect(new Set(statuses)).toEqual(new Set([204]));
    const over = await beacon(eventView(), { key: key.key, address });
    expect([over.status, over.body.code]).toEqual([429, 'API_KEY_RATE_LIMITED']);
    expect((await publicGet('/public/v1/categories', key.key).set('X-Forwarded-For', address)).status).toBe(200);
    expect(counted(event.id, 'VIEW')).toBe(1);
  });

  it("a key's own limit covers its beacons too", async () => {
    const small = await makePublicKey(superAdmin.id);
    await prisma.apiKey.update({ where: { id: small.id }, data: { rateLimitPerMinute: 2 } });
    const statuses = [];
    for (let i = 0; i < 3; i++) statuses.push((await beacon(eventView(), { key: small.key })).status);
    expect(statuses).toEqual([204, 204, 429]);
  });
});

describe('left out quietly (204, not counted)', () => {
  it('known bots; phones and browsers are people', async () => {
    const bots = ['Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)', 'WhatsApp/2.23.20.0 A', 'curl/8.4.0', 'python-requests/2.31', 'Mozilla/5.0 HeadlessChrome/130.0'];
    for (const agent of bots) expect((await beacon(eventView(), { agent })).status, agent).toBe(204);
    expect(waitingCounts()).toEqual([]);
    const people = [CHROME, 'Mozilla/5.0 (Linux; Android 13; CUBOT NOTE 21) Chrome/120.0', 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) Safari/604.1 [FBAN/FBIOS]', undefined];
    expect(people.map(isKnownBot)).toEqual(people.map(() => false));
  });

  it('a reload from the same address; another address, another thing or another action counts', async () => {
    const address = freshAddress();
    await beacon(eventView(), { address });
    await beacon(eventView(), { address });
    await beacon(eventView({ source: 'WEBSITE' }), { address });
    expect(counted(event.id, 'VIEW')).toBe(1);
    await beacon(eventView({ metric: 'CLICK_TICKETS' }), { address });
    await beacon(vendorView(), { address });
    await beacon(eventView());
    expect([counted(event.id, 'CLICK_TICKETS'), counted(vendorId, 'VIEW'), counted(event.id, 'VIEW')]).toEqual([1, 1, 2]);
  });

  it('the repeat memory: hashes only, forgotten after the window (at most 30 minutes), bounded', () => {
    expect(REPEAT_WINDOW_MS).toBeLessThanOrEqual(30 * 60 * 1000);
    const subject = { subjectType: 'EVENT', subjectId: 'e1' } as const;
    expect([isRepeat('203.0.113.7', subject, 'VIEW', 0), isRepeat('203.0.113.7', subject, 'VIEW', REPEAT_WINDOW_MS - 1)]).toEqual([false, true]);
    expect(rememberedRepeats()).toEqual([expect.stringMatching(/^[A-Za-z0-9+/]{43}=$/)]);
    expect(isRepeat('203.0.113.7', subject, 'VIEW', REPEAT_WINDOW_MS)).toBe(false);
    // Forgotten without another visit, by the flush's timer.
    forgetExpiredRepeats(2 * REPEAT_WINDOW_MS);
    expect(rememberedRepeats()).toEqual([]);
    for (let i = 0; i <= MAX_REMEMBERED; i++) isRepeat('203.0.113.7', { subjectType: 'EVENT', subjectId: `m${i}` }, 'VIEW', 0);
    expect(rememberedRepeats()).toHaveLength(MAX_REMEMBERED);
    clearRepeats();
  });
});

it('beacons arriving together share one lookup, kept for a minute; a failed lookup is not kept', async () => {
  const lookups = vi.spyOn(prisma.event, 'findFirst');
  try {
    await Promise.all(Array.from({ length: 20 }, () => beacon(eventView())));
    await beacon(eventView());
    expect(lookups).toHaveBeenCalledTimes(1);
    clearTrackAnswers();
    lookups.mockRejectedValueOnce(new Error('database away'));
    expect((await beacon(eventView())).status).toBe(500);
    expect((await beacon(eventView())).status).toBe(204);
  } finally {
    lookups.mockRestore();
  }
  expect(counted(event.id, 'VIEW')).toBe(22);
});
