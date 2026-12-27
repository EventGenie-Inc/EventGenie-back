import { randomBytes } from 'crypto';
import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, vi } from 'vitest';
import { type Prisma } from '@prisma/client';
import { createActor, installFirebaseMock, deleteTenantsDeep, prisma, type Actor } from '../helpers/team.js';
import { saveTierConfigs, writeTierConfig } from '../helpers/tier-config.js';
import { createOrganisation } from '../event-calendar/helpers.js';
import { freshSlug, pageOrganisation, pageSpace } from '../vendor-page/helpers.js';
import { deleteVendorOrgs } from '../vendor/helpers.js';
import request from 'supertest';
import app from '../../src/app.js';
import { JSDOM } from 'jsdom';
import { clearPublicCache } from '../../src/modules/public-website/public-cache.util.js';
import { clearSitemapCache, renderSitemap } from '../../src/modules/public-website/sitemap.service.js';
import { FEATURE_PAGES } from '../../src/modules/public-website/website-pages.js';
import { eventRef, newWebsiteId, websiteIdOf } from '../../src/modules/public-website/event-ref.util.js';
import { ALLOWED, inDays, makePublicKey, publicGet, WWW } from './helpers.js';

// ─────────────────────────────────────────
//  Ticket 19, Round 1: an event's own address on the website
//  (websitePath, GET /public/v1/events/:ref) and the website's sitemap
//  (/sitemaps/website.xml), which lists it.
// ─────────────────────────────────────────

const GO = 'https://go.e-velope.co.za';
const eventTenants: string[] = [];
const vendorTenants: string[] = [];
let superAdmin: Actor;
let key: string;
let restoreTiers: () => Promise<void>;
let org: { tenantId: string; admin: Actor };
let pages: { tenantId: string; admin: Actor };

beforeAll(async () => {
  restoreTiers = await saveTierConfigs(['FREE', 'CELEBRATE', 'ELEVATE']);
  await writeTierConfig('FREE', { publicEventsOnWebsite: false, vendorMarketplace: false, vendorPublicPage: false });
  await writeTierConfig('CELEBRATE', { publicEventsOnWebsite: true, vendorMarketplace: true, vendorPublicPage: false });
  // The page without the website's vendor listing: two separate settings.
  await writeTierConfig('ELEVATE', { publicEventsOnWebsite: true, vendorMarketplace: true, vendorPublicPage: true, publicVendorListing: false });
  superAdmin = await createActor('SUPER_ADMIN', null);
  key = (await makePublicKey(superAdmin.id)).key;
  org = await createOrganisation(eventTenants, 'CELEBRATE');
  pages = await pageOrganisation(vendorTenants, 'ELEVATE');
}, 60_000);
afterAll(async () => {
  await deleteTenantsDeep(eventTenants);
  await prisma.apiKey.deleteMany({ where: { createdByUserId: superAdmin.id } });
  await deleteVendorOrgs(vendorTenants, [superAdmin.id]);
  await restoreTiers();
}, 180_000);
beforeEach(() => {
  installFirebaseMock();
  vi.stubEnv('ALLOWED_ORIGINS', ALLOWED);
  vi.stubEnv('FRONTEND_BASE_URL', WWW);
  vi.stubEnv('SHARE_BASE_URL', GO);
  vi.stubEnv('PUBLIC_API_CACHE_TTL_MS', '0');
  clearPublicCache();
  clearSitemapCache();
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  clearPublicCache();
  clearSitemapCache();
});

const listed = async (data: Partial<Prisma.EventUncheckedCreateInput> = {}, o: { tenantId?: string; day?: number } = {}) => {
  const by = org.admin.id;
  const event = await prisma.event.create({
    data: {
      tenantId: o.tenantId ?? org.tenantId, createdByUserId: by, name: 'Jazz Night, Pretoria', description: 'An evening of jazz.', hostName: 'The Mashilo Family',
      status: 'PUBLISHED', visibility: 'PUBLIC', showOnWebsite: true, shareToken: randomBytes(32).toString('hex'), createdBy: by, updatedBy: by, ...data,
    },
  });
  await prisma.eventDay.create({
    data: {
      eventId: event.id, label: 'Day 1', date: inDays(o.day ?? 7), locationType: 'VENUE', location: 'The Hall',
      address: '12 Secret Lane, Hatfield, Pretoria, 0083, South Africa', latitude: -25.7461234, longitude: 28.2381234, createdBy: by, updatedBy: by,
    },
  });
  return event;
};

const items = async (): Promise<Record<string, unknown>[]> => (await publicGet('/public/v1/events', key, { pageSize: 100 })).body.data;
const itemOf = async (id: string) => (await items()).find((e) => e['id'] === id);
const refOf = async (id: string): Promise<string> => {
  const path = (await itemOf(id))?.['websitePath'] as string;
  expect(path).toMatch(/^\/upcoming-events\/[a-z0-9-]+$/);
  return path.slice('/upcoming-events/'.length);
};
const page = (ref: string) => publicGet(`/public/v1/events/${encodeURIComponent(ref)}`, key);

describe('the ref', () => {
  it('a readable name and a short id; the id alone is read back', () => {
    expect(eventRef('Jazz Night, Pretoria', 'k7f2q')).toBe('jazz-night-pretoria-k7f2q');
    expect(eventRef('Café & Crème', 'k7f2q')).toBe('cafe-and-creme-k7f2q');
    expect(eventRef('音楽', 'k7f2q')).toBe('event-k7f2q');
    expect(eventRef('x'.repeat(200), 'k7f2q')).toBe(`${'x'.repeat(60)}-k7f2q`);
    for (const ref of ['jazz-k7f2q', 'k7f2q', 'JAZZ-K7F2Q', 'a-b-c-k7f2q']) expect(websiteIdOf(ref), ref).toBe('k7f2q');
    for (const ref of ['', 'jazz', 'jazz-k7f2', 'jazzk7f2q', 'jazz-k7f2qq', 'jazz-k7f2a', 'jazz-k7f2q-', 'k7f2q-jazz']) expect(websiteIdOf(ref), ref).toBeNull();
    for (let i = 0; i < 200; i += 1) expect(websiteIdOf(`a-${newWebsiteId()}`)).not.toBeNull();
  });

  it('given when the website first reads the event, kept through a rename, and not an edit of it', async () => {
    const event = await listed();
    expect(event.websiteId).toBeNull();
    const ref = await refOf(event.id);
    expect(ref).toMatch(/^jazz-night-pretoria-[2-9b-z]{5}$/);
    const row = await prisma.event.findUniqueOrThrow({ where: { id: event.id } });
    expect(row.websiteId).toBe(websiteIdOf(ref));
    expect(row.updatedAt).toEqual(event.updatedAt);
    await prisma.event.update({ where: { id: event.id }, data: { name: 'Blues Night' } });
    expect(await refOf(event.id)).toBe(`blues-night-${row.websiteId}`);
  });

  it('many first reads at once agree on one id', async () => {
    const event = await listed();
    const paths = await Promise.all(Array.from({ length: 6 }, async () => (await itemOf(event.id))!['websitePath']));
    expect(new Set(paths).size).toBe(1);
    expect(paths[0]).toBe(`/upcoming-events/${eventRef(event.name, (await prisma.event.findUniqueOrThrow({ where: { id: event.id } })).websiteId!)}`);
  });
});

describe('GET /public/v1/events/:ref', () => {
  it('the event’s public details: the listing’s item with its ref, host and description, and nothing else', async () => {
    const event = await listed();
    const ref = await refOf(event.id);
    const res = await page(ref);
    expect(res.status).toBe(200);
    expect(res.headers['cache-control']).toBe('public, max-age=60');
    expect(res.body.data).toEqual({ ...(await itemOf(event.id)), ref, hostName: 'The Mashilo Family', description: 'An evening of jazz.' });
    expect(res.body.data.url).toBe(`${GO}/e/${event.shareToken}`);
    expect(res.body.data.days[0]).toMatchObject({ venueName: 'The Hall', area: 'Hatfield, Pretoria' });
    for (const secret of ['Secret Lane', '25.746', org.tenantId, org.admin.id]) expect(res.text).not.toContain(secret);
  });

  it('an earlier name, other letter case or the id alone answers with the current ref', async () => {
    const event = await listed();
    const old = await refOf(event.id);
    const id = websiteIdOf(old)!;
    await prisma.event.update({ where: { id: event.id }, data: { name: 'Blues Night' } });
    const current = `blues-night-${id}`;
    for (const ref of [old, id, current.toUpperCase(), `anything-${id}`]) {
      const res = await page(ref);
      expect([res.status, res.body.data], ref).toEqual([200, { redirectTo: current }]);
    }
    expect((await page(current)).body.data.name).toBe('Blues Night');
  });

  it('the same 404 for anything not on the website right now', async () => {
    const off: [string, Prisma.EventUncheckedUpdateInput][] = [
      ['switched off', { showOnWebsite: false }],
      ['private', { visibility: 'PRIVATE' }],
      ['a draft', { status: 'DRAFT' }],
      ['cancelled', { status: 'CANCELLED' }],
      ['archived', { isArchived: true }],
      ['no share token', { shareToken: null }],
    ];
    const expectGone = async (ref: string, label: string) => {
      const res = await page(ref);
      expect(res.status, label).toBe(404);
      expect(res.body, label).toEqual({ status: 'error', message: 'Event not found', code: 'PUBLIC_EVENT_NOT_FOUND' });
    };
    for (const [label, data] of off) {
      const event = await listed();
      const ref = await refOf(event.id);
      expect((await page(ref)).status, label).toBe(200);
      await prisma.event.update({ where: { id: event.id }, data });
      await expectGone(ref, label);
      // Nor does an old name lead anywhere.
      await expectGone(`old-${websiteIdOf(ref)}`, `${label}, an old name`);
    }
    const finished = await listed();
    const finishedRef = await refOf(finished.id);
    await prisma.eventDay.updateMany({ where: { eventId: finished.id }, data: { date: inDays(-3) } });
    await expectGone(finishedRef, 'finished');

    const other = await createOrganisation(eventTenants, 'CELEBRATE');
    const theirs = await listed({}, { tenantId: other.tenantId });
    const theirRef = await refOf(theirs.id);
    await prisma.tenant.update({ where: { id: other.tenantId }, data: { subscriptionTier: 'FREE' } });
    await expectGone(theirRef, 'the plan without it');
    await prisma.tenant.update({ where: { id: other.tenantId }, data: { subscriptionTier: 'CELEBRATE', subscriptionStatus: 'SUSPENDED' } });
    await expectGone(theirRef, 'suspended');

    const live = await listed();
    for (const ref of ['nothing-22222', 'no-id-here!', live.id, live.shareToken!]) await expectGone(ref, ref);
  }, 60_000);

  it('behind the key, publicEvents and publicWebsite', async () => {
    const event = await listed();
    const ref = await refOf(event.id);
    expect((await publicGet(`/public/v1/events/${ref}`, null)).body.code).toBe('API_KEY_REQUIRED');
    for (const off of ['publicEvents', 'publicWebsite']) {
      vi.stubEnv('FEATURES_DISABLED', off);
      expect((await page(ref)).body, off).toEqual({ status: 'error', message: 'Route not found' });
    }
  });
});

// ── The sitemap ─────────────────────────────

const STATIC = ['/', '/features', '/pricing', '/contact-us', '/get-started-guide', '/mashware', '/terms', '/privacy-policy'];
// A copy of the website's feature pages, slug and title. The list itself is
// in the frontend repo: eventgenie-front/src/app/core/seo/feature-pages.ts
// (FEATURE_PAGES). When it changes, change this and website-pages.ts.
const FEATURES = [
  ['event-calendar', 'Shared event calendar | e-velope'],
  ['online-invitations', 'Online invitations by email and SMS | e-velope'],
  ['rsvp-tracking', 'RSVP tracking for events | e-velope'],
  ['guest-list', 'Guest list management | e-velope'],
  ['event-programme', 'Event programme for guests | e-velope'],
  ['qr-check-in', 'QR code check-in for events | e-velope'],
  ['event-photos', 'Event photo sharing in one album | e-velope'],
  ['reminders', 'SMS and email reminders for guests | e-velope'],
  ['vendor-discovery', 'Discover event vendors near you | e-velope'],
  ['vendor-websites', 'Vendor websites for event businesses | e-velope'],
  ['upcoming-events-listing', 'List your upcoming event | e-velope'],
];
const sitemap = async () => {
  const res = await request(app).get('/sitemaps/website.xml').buffer(true).parse((r, done) => {
    let text = '';
    r.setEncoding('utf8');
    r.on('data', (c: string) => { text += c; });
    r.on('end', () => done(null, text));
  });
  expect(res.status).toBe(200);
  return { res, ...parse(res.body as string) };
};
// Parsed as XML, which throws on anything malformed.
const parse = (xml: string) => {
  const doc = new new JSDOM('').window.DOMParser().parseFromString(xml, 'application/xml');
  expect(doc.getElementsByTagName('parsererror')).toHaveLength(0);
  expect(doc.documentElement.namespaceURI).toBe('http://www.sitemaps.org/schemas/sitemap/0.9');
  const entries = [...doc.documentElement.children].map((el) => ({
    loc: el.getElementsByTagName('loc')[0]!.textContent!,
    lastmod: el.getElementsByTagName('lastmod')[0]?.textContent ?? null,
  }));
  return { root: doc.documentElement.localName, entries, locs: entries.map((e) => e.loc) };
};

describe('GET /sitemaps/website.xml', () => {
  it('has exactly the frontend’s feature pages, whatever is switched off', async () => {
    expect(FEATURE_PAGES.map((p) => [p.slug, p.title])).toEqual(FEATURES);
    for (const off of ['', 'publicWebsite,publicEvents,vendors']) {
      vi.stubEnv('FEATURES_DISABLED', off);
      clearSitemapCache();
      const { locs } = await sitemap();
      expect(locs.filter((l) => l.startsWith(`${WWW}/features/`)), off).toEqual(FEATURES.map(([slug]) => `${WWW}/features/${slug}`));
    }
  });

  it('the site’s pages, live vendor pages and website events, each once, on the website’s own host', async () => {
    const slug = freshSlug('live');
    const space = await pageSpace(pages.tenantId, pages.admin.id, { publicPageEnabled: true, pageSlug: slug });
    const event = await listed();
    const hidden = await listed({ showOnWebsite: false });
    const noPlan = await listed({}, { tenantId: (await createOrganisation(eventTenants, 'FREE')).tenantId });
    const { res, root, entries, locs } = await sitemap();
    expect(res.headers['content-type']).toBe('application/xml; charset=utf-8');
    expect(res.headers['cache-control']).toBe('public, max-age=3600');
    expect(root).toBe('urlset');
    for (const path of [...STATIC, '/upcoming-events', '/vendors']) expect(locs, path).toContain(`${WWW}${path}`);
    const ref = await refOf(event.id);
    expect(locs).toContain(`${WWW}/v/${slug}`);
    expect(locs).toContain(`${WWW}/upcoming-events/${ref}`);
    expect(new Set(locs).size).toBe(locs.length);
    expect(locs.every((l) => l.startsWith(`${WWW}/`))).toBe(true);
    expect(res.body).not.toContain('/register');
    expect(res.body).not.toContain(event.shareToken);
    // Never listed, so never given an id either.
    for (const { id } of [hidden, noPlan]) expect((await prisma.event.findUniqueOrThrow({ where: { id } })).websiteId).toBeNull();

    const lastmod = (loc: string) => entries.find((e) => e.loc === loc)!.lastmod;
    expect(lastmod(`${WWW}/`)).toBeNull();
    const day = await prisma.eventDay.findFirstOrThrow({ where: { eventId: event.id } });
    expect(lastmod(`${WWW}/upcoming-events/${ref}`)).toBe(new Date(Math.max(+day.updatedAt, +event.updatedAt)).toISOString());
    // A change to what the page shows (a product) moves its lastmod.
    const service = await prisma.vendorService.findFirstOrThrow({ where: { vendorSpaceId: space.id }, include: { products: true } });
    const product = await prisma.product.update({ where: { id: service.products[0]!.id }, data: { name: 'Half day' } });
    clearSitemapCache();
    expect((await sitemap()).entries.find((e) => e.loc.endsWith(slug))!.lastmod).toBe(product.updatedAt.toISOString());
  });

  it('only live vendor pages, by their current name', async () => {
    const make = async (o: Parameters<typeof pageSpace>[2] = {}, who = pages) => {
      const slug = freshSlug('site');
      const space = await pageSpace(who.tenantId, who.admin.id, { publicPageEnabled: true, pageSlug: slug, ...o });
      return { id: space.id, slug };
    };
    const live = await make();
    const switchedOff = await make({ publicPageEnabled: false });
    const hidden = await make();
    await prisma.vendorSpace.update({ where: { id: hidden.id }, data: { isActive: false } });
    const archived = await make();
    await prisma.vendorSpace.update({ where: { id: archived.id }, data: { isArchived: true } });
    const noPlan = await make({}, await pageOrganisation(vendorTenants, 'CELEBRATE'));
    const suspendedOrg = await pageOrganisation(vendorTenants, 'ELEVATE');
    const suspended = await make({}, suspendedOrg);
    await prisma.tenant.update({ where: { id: suspendedOrg.tenantId }, data: { subscriptionStatus: 'SUSPENDED' } });
    const renamed = await make();
    const newName = freshSlug('new');
    await prisma.vendorPageSlugHistory.create({ data: { vendorSpaceId: renamed.id, slug: renamed.slug, createdBy: pages.admin.id } });
    await prisma.vendorSpace.update({ where: { id: renamed.id }, data: { pageSlug: newName } });

    const { locs } = await sitemap();
    const has = (slug: string) => locs.includes(`${WWW}/v/${slug}`);
    expect([has(live.slug), has(newName)]).toEqual([true, true]);
    for (const [label, slug] of Object.entries({ switchedOff: switchedOff.slug, hidden: hidden.slug, archived: archived.slug, noPlan: noPlan.slug, suspended: suspended.slug, oldName: renamed.slug })) {
      expect(has(slug), label).toBe(false);
    }
  });

  it('follows the switches: publicWebsite off leaves the site’s own pages; one feature off, only its part', async () => {
    const slug = freshSlug('sw');
    await pageSpace(pages.tenantId, pages.admin.id, { publicPageEnabled: true, pageSlug: slug });
    const event = await listed();
    const ref = await refOf(event.id);
    const read = async (off: string) => {
      vi.stubEnv('FEATURES_DISABLED', off);
      clearSitemapCache();
      return (await sitemap()).locs;
    };
    expect((await read('publicWebsite')).sort()).toEqual([...STATIC, ...FEATURES.map(([slug]) => `/features/${slug}`)].map((p) => `${WWW}${p}`).sort());
    const noEvents = await read('publicEvents');
    expect([noEvents.some((l) => l.startsWith(`${WWW}/upcoming-events`)), noEvents.includes(`${WWW}/v/${slug}`), noEvents.includes(`${WWW}/vendors`)]).toEqual([false, true, true]);
    const noVendors = await read('vendors');
    expect([noVendors.some((l) => l.includes('/v/') || l.endsWith('/vendors')), noVendors.includes(`${WWW}/upcoming-events/${ref}`)]).toEqual([false, true]);
  });

  it('kept for an hour', async () => {
    await sitemap();
    const slug = freshSlug('late');
    await pageSpace(pages.tenantId, pages.admin.id, { publicPageEnabled: true, pageSlug: slug });
    const start = Date.now();
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(start + 59 * 60_000);
    expect((await sitemap()).locs).not.toContain(`${WWW}/v/${slug}`);
    vi.setSystemTime(start + 61 * 60_000);
    expect((await sitemap()).locs).toContain(`${WWW}/v/${slug}`);
  });

  it('over the limit, an index of its parts, on the share host; no parts otherwise', async () => {
    const urls = Array.from({ length: 7 }, (_, i) => ({ loc: `${WWW}/p?a=${i}&b=<"'>` }));
    const index = parse(renderSitemap(urls, null, GO, 3)!);
    expect([index.root, index.locs]).toEqual(['sitemapindex', [1, 2, 3].map((n) => `${GO}/sitemaps/website-${n}.xml`)]);
    const parts = [1, 2, 3].map((n) => parse(renderSitemap(urls, n, GO, 3)!).locs);
    expect(parts.map((p) => p.length)).toEqual([3, 3, 1]);
    expect(parts.flat()).toEqual(urls.map((u) => u.loc));
    expect([renderSitemap(urls, 0, GO, 3), renderSitemap(urls, 4, GO, 3)]).toEqual([null, null]);
    expect(parse(renderSitemap(urls.slice(0, 3), null, GO, 3)!).root).toBe('urlset');
    for (const path of ['website-1.xml', 'website-x.xml', 'other.xml']) expect((await request(app).get(`/sitemaps/${path}`)).status, path).toBe(404);
  });
});
