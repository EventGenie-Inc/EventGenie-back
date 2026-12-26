import request from 'supertest';
import { randomUUID } from 'crypto';
import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, vi } from 'vitest';
import app from '../../src/app.js';
import { headersFor, installFirebaseMock, createActor, prisma, type Actor } from '../helpers/team.js';
import { saveTierConfigs, writeTierConfig } from '../helpers/tier-config.js';
import { DEFAULT_PAGE_SIZE } from '../../src/modules/vendor/vendor-discovery.js';
import { ALLOWED, WWW, makePublicKey, publicGet } from '../public-api/helpers.js';
import { createVendorOrg, deleteVendorOrgs, type VendorOrg } from '../vendor/helpers.js';
import { freshSlug, pageSpace } from '../vendor-page/helpers.js';
import { waitingCounts } from '../../src/modules/analytics/analytics-buffer.js';
import { ANALYTICS_TIER, CHROME, beacon, counted, freshAddress, publicEvent, resetAnalytics } from './helpers.js';

// Ticket 18, Round 5: what the server counts itself. Appearances as the
// results are sent (a cached answer included), share links' views, and
// vendor discovery in the app.

const run = `Anco${randomUUID().slice(0, 6)}`;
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

describe('appearances on the website', () => {
  it('events: each item of the page sent, every time it is sent, a cached answer included', async () => {
    const name = `${run} gala`;
    const a = await publicEvent(org.tenantId, org.admin.id, { name: `${name} A` });
    const b = await publicEvent(org.tenantId, org.admin.id, { name: `${name} B` });
    const get = (page: number) => publicGet('/public/v1/events', key, { q: name, page, pageSize: 1 });
    const first = await get(1);
    expect(first.body.data.map((e: { id: string }) => e.id)).toEqual([a.id]);
    expect([counted(a.id, 'APPEARANCE', 'WEBSITE'), counted(b.id, 'APPEARANCE')]).toEqual([1, 0]);
    await get(2);
    expect([counted(a.id, 'APPEARANCE'), counted(b.id, 'APPEARANCE', 'WEBSITE')]).toEqual([1, 1]);

    // Taken off the website: still in the answer, so it can only be the cache's.
    await prisma.event.update({ where: { id: a.id }, data: { showOnWebsite: false } });
    expect((await get(1)).body).toEqual(first.body);
    expect(counted(a.id, 'APPEARANCE', 'WEBSITE')).toBe(2);
  });

  it('vendors: the same, cached answers included; a profile and the other reads count nothing by themselves', async () => {
    const name = `${run} florist`;
    const space = await pageSpace(org.tenantId, org.admin.id, { name });
    for (let i = 0; i < 3; i++) expect((await publicGet('/public/v1/vendors', key, { q: name })).body.data).toHaveLength(1);
    expect(counted(space.id, 'APPEARANCE', 'WEBSITE')).toBe(3);
    expect((await publicGet(`/public/v1/vendors/${space.id}`, key)).status).toBe(200);
    expect(waitingCounts()).toHaveLength(1);
  });

  it('a refused request, a HEAD and a known bot count nothing', async () => {
    const name = `${run} caterer`;
    const space = await pageSpace(org.tenantId, org.admin.id, { name });
    await publicGet('/public/v1/vendors', 'evl_pk_wrong', { q: name });
    await publicGet('/public/v1/vendors', key, { q: name }).set('User-Agent', 'Mozilla/5.0 (compatible; Googlebot/2.1)');
    const head = await request(app).head('/public/v1/vendors').query({ q: name }).set('X-Api-Key', key).set('Origin', WWW);
    expect(head.status).toBe(200);
    expect(waitingCounts()).toEqual([]);
    await publicGet('/public/v1/vendors', key, { q: name });
    expect(counted(space.id, 'APPEARANCE')).toBe(1);
  });
});

describe('share links', () => {
  const open = (path: string, address = freshAddress(), agent = CHROME) => request(app).get(path).set('X-Forwarded-For', address).set('User-Agent', agent);

  it("a person opening an event's or a vendor's link is one view, an earlier name included; the apps' previews aren't", async () => {
    const event = await publicEvent(org.tenantId, org.admin.id, { showOnWebsite: false });
    const slug = freshSlug('an');
    const space = await pageSpace(org.tenantId, org.admin.id, { publicPageEnabled: true, pageSlug: slug });
    const old = freshSlug('ano');
    await prisma.vendorPageSlugHistory.create({ data: { slug: old, vendorSpaceId: space.id, createdBy: org.admin.id } });

    for (const agent of ['WhatsApp/2.23.20.0 A', 'facebookexternalhit/1.1 Facebot Twitterbot/1.0', 'Slackbot-LinkExpanding 1.0']) {
      expect((await open(`/e/${event.shareToken}`, undefined, agent)).status).toBe(200);
      await open(`/v/${slug}`, undefined, agent);
    }
    expect(waitingCounts()).toEqual([]);
    await open(`/e/${event.shareToken}`);
    await open(`/v/${slug}`);
    await open(`/v/${old}`);
    expect(counted(event.id, 'VIEW', 'SHARE_LINK')).toBe(1);
    expect(counted(space.id, 'VIEW', 'SHARE_LINK')).toBe(2);
  });

  it('a link that opens nothing public counts nothing', async () => {
    const hidden = await publicEvent(org.tenantId, org.admin.id, { visibility: 'PRIVATE', showOnWebsite: false });
    await open(`/e/${hidden.shareToken}`);
    await open('/v/no-such-vendor-here');
    await open('/r/abcdefgh');
    expect(waitingCounts()).toEqual([]);
  });

  it('the page a link leads on to, reporting the same person, is still one view', async () => {
    const event = await publicEvent(org.tenantId, org.admin.id);
    const address = freshAddress();
    await open(`/e/${event.shareToken}`, address);
    const res = await beacon({ subjectType: 'EVENT', subjectId: event.shareToken, metric: 'VIEW', source: 'EVENT_PAGE' }, { address });
    expect(res.status).toBe(204);
    expect(counted(event.id, 'VIEW')).toBe(1);
  });
});

describe("the app's vendor discovery", () => {
  it('browse and nearby count appearances, a profile a view, as APP_DISCOVERY', async () => {
    const name = `${run} dj`;
    const space = await pageSpace(org.tenantId, org.admin.id, { name });
    const get = (path: string, query = {}) => request(app).get(path).query(query).set(headersFor(org.admin)).set('X-Forwarded-For', freshAddress());
    expect((await get('/api/vendors/browse', { q: name })).body.data).toHaveLength(1);
    expect(counted(space.id, 'APPEARANCE', 'APP_DISCOVERY')).toBe(1);
    expect((await get('/api/vendors/nearby', { q: name, latitude: -33.98, longitude: 18.46 })).body.data).toHaveLength(1);
    expect(counted(space.id, 'APPEARANCE', 'APP_DISCOVERY')).toBe(2);

    const event = await publicEvent(org.tenantId, org.admin.id);
    await prisma.eventDay.updateMany({ where: { eventId: event.id }, data: { latitude: -33.98, longitude: 18.46 } });
    expect((await get('/api/vendors/nearby', { q: name, eventId: event.id })).body.data).toHaveLength(1);
    expect(counted(space.id, 'APPEARANCE', 'APP_DISCOVERY')).toBe(3);
    expect(counted(space.id, 'VIEW')).toBe(0);
    expect((await get(`/api/vendors/discover/${space.id}`)).status).toBe(200);
    expect(counted(space.id, 'VIEW', 'APP_DISCOVERY')).toBe(1);
  });

  it("counts only the app's page of 25, however many the answer holds", async () => {
    expect(DEFAULT_PAGE_SIZE).toBe(25);
    const name = `${run} tents`;
    const ids: string[] = [];
    for (let i = 0; i < 27; i++) {
      ids.push((await pageSpace(org.tenantId, org.admin.id, { name: `${name} ${String(i).padStart(2, '0')}` })).id);
    }
    const event = await publicEvent(org.tenantId, org.admin.id);
    await prisma.eventDay.updateMany({ where: { eventId: event.id }, data: { latitude: -33.98, longitude: 18.46 } });
    // Each answer's ids, and which of them it counted (each once).
    const search = async (path: string, query: Record<string, unknown>) => {
      resetAnalytics();
      const res = await request(app).get(path).query({ q: name, ...query }).set(headersFor(org.admin));
      expect(waitingCounts().every((r) => r.count === 1 && r.source === 'APP_DISCOVERY')).toBe(true);
      return { sent: res.body.data.map((v: { id: string }) => v.id) as string[], shown: waitingCounts().map((r) => r.subjectId) };
    };

    for (const [path, query] of [
      ['/api/vendors/browse', {}],
      ['/api/vendors/browse', { page: 1, pageSize: 100 }],
      ['/api/vendors/nearby', { latitude: -33.98, longitude: 18.46 }],
      ['/api/vendors/nearby', { eventId: event.id }],
    ] as const) {
      const { sent, shown } = await search(path, query);
      expect([...sent].sort()).toEqual([...ids].sort());
      expect(shown).toEqual(sent.slice(0, 25));
    }
    // Paged, as the app asks: the page sent, and no more.
    expect((await search('/api/vendors/browse', { page: 1, pageSize: 25 })).shown).toEqual(ids.slice(0, 25));
    expect((await search('/api/vendors/browse', { page: 2, pageSize: 25 })).shown).toEqual(ids.slice(25));
    expect((await search('/api/vendors/browse', { page: 1, pageSize: 5 })).shown).toEqual(ids.slice(0, 5));
  });
});

describe('each source follows its own feature', () => {
  it('publicWebsite off: the app still counts; share links, the website and the beacon do not', async () => {
    const name = `${run} mc`;
    const event = await publicEvent(org.tenantId, org.admin.id);
    const space = await pageSpace(org.tenantId, org.admin.id, { name });
    await prisma.eventDay.updateMany({ where: { eventId: event.id }, data: { latitude: -33.98, longitude: 18.46 } });
    vi.stubEnv('FEATURES_DISABLED', 'publicWebsite');

    const link = await request(app).get(`/e/${event.shareToken}`).set('X-Forwarded-For', freshAddress()).set('User-Agent', CHROME);
    expect(link.status).toBe(200);
    expect(link.text).toContain(event.name);
    expect((await publicGet('/public/v1/vendors', key, { q: name })).status).toBe(404);
    for (const source of ['VENDOR_PAGE', 'WEBSITE', 'APP_DISCOVERY']) {
      expect((await beacon({ subjectType: 'VENDOR', subjectId: space.id, metric: 'CLICK_WEBSITE', source })).status).toBe(404);
    }
    expect(waitingCounts()).toEqual([]);

    const get = (path: string, query = {}) => request(app).get(path).query(query).set(headersFor(org.admin)).set('X-Forwarded-For', freshAddress());
    await get('/api/vendors/browse', { q: name });
    await get('/api/vendors/nearby', { q: name, latitude: -33.98, longitude: 18.46 });
    await get('/api/vendors/nearby', { q: name, eventId: event.id });
    expect(counted(space.id, 'APPEARANCE', 'APP_DISCOVERY')).toBe(3);
    expect((await get(`/api/vendors/discover/${space.id}`)).status).toBe(200);
    expect(counted(space.id, 'VIEW', 'APP_DISCOVERY')).toBe(1);
    expect(waitingCounts()).toHaveLength(2);
  });

  it("vendors off: a super admin's searches and profiles in the app count nothing; events on the website still do", async () => {
    const name = `${run} band`;
    const event = await publicEvent(org.tenantId, org.admin.id, { name });
    const space = await pageSpace(org.tenantId, org.admin.id, { name });
    vi.stubEnv('FEATURES_DISABLED', 'vendors');
    const get = (path: string, query = {}) => request(app).get(path).query(query).set(headersFor(superAdmin)).set('X-Forwarded-For', freshAddress());
    expect((await get('/api/vendors/browse', { q: name })).body.data).toHaveLength(1);
    expect((await get(`/api/vendors/discover/${space.id}`)).status).toBe(200);
    expect(waitingCounts()).toEqual([]);

    expect((await publicGet('/public/v1/events', key, { q: name })).body.data).toHaveLength(1);
    await request(app).get(`/e/${event.shareToken}`).set('X-Forwarded-For', freshAddress()).set('User-Agent', CHROME);
    expect(counted(event.id, 'APPEARANCE', 'WEBSITE')).toBe(1);
    expect(counted(event.id, 'VIEW', 'SHARE_LINK')).toBe(1);
    await beacon({ subjectType: 'EVENT', subjectId: event.id, metric: 'CLICK_REGISTER', source: 'EVENT_PAGE' });
    expect(counted(event.id, 'CLICK_REGISTER', 'EVENT_PAGE')).toBe(1);
  });
});
