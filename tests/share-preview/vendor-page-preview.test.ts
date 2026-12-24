import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, vi } from 'vitest';
import request from 'supertest';
import app from '../../src/app.js';
import { createActor, installFirebaseMock, headersFor, prisma, type Actor } from '../helpers/team.js';
import { saveTierConfigs, writeTierConfig } from '../helpers/tier-config.js';
import { createCustomTier, onCustomTier, deleteCustomTierFixtures } from '../custom-tiers/custom-tier-fixtures.js';
import { deleteVendorOrgs } from '../vendor/helpers.js';
import { freshIp } from '../public-events/helpers.js';
import { vendorPreviewDescription } from '../../src/modules/share-preview/share-preview.service.js';
import { freshSlug, PAGE_TIERS, pageOrganisation, pageSpace } from '../vendor-page/helpers.js';

// ─────────────────────────────────────────
//  Ticket 21, Round 1: GET /v/:name on the share host (go.e-velope.co.za)
//
//  The same code path and page as /e/<token> (share-preview module):
//    available: the vendor's name, its description (about 160 characters),
//      its cover picture (cropped to 1200 × 630 like an event's cover; else
//      the e-velope default), og:url and a canonical link of the CURRENT
//      name's link, then on to the app's page (<FRONTEND>/v/<name>);
//    an earlier name: the same, under the current name;
//    unavailable, for any reason: the neutral default preview, identical
//      for every reason and for an unknown name, sent on to the app's page
//      for the name as given; nothing about the vendor;
//    cached a minute (the public API's freshness), never indexed.
//  /e/ is unchanged: tests/share-preview/share-preview.test.ts is untouched.
// ─────────────────────────────────────────

const CLOUD = 'democloud';
const FRONTEND = 'https://frontend.example.test';
const SHARE = 'https://go.example.test';
const DEFAULT_IMAGE = `${FRONTEND}/brand/e-velope-og-image.png`;
const tenantIds: string[] = [];
const customTierIds: string[] = [];
let superAdmin: Actor;
let restoreTiers: () => Promise<void>;
let elevate: { tenantId: string; admin: Actor };

beforeAll(async () => {
  restoreTiers = await saveTierConfigs(['FREE', 'CELEBRATE', 'ELEVATE']);
  for (const [tier, values] of Object.entries(PAGE_TIERS)) await writeTierConfig(tier as 'FREE', values);
  superAdmin = await createActor('SUPER_ADMIN', null);
  elevate = await pageOrganisation(tenantIds, 'ELEVATE');
}, 60_000);

afterAll(async () => {
  await deleteCustomTierFixtures({ tenantIds, customTierIds });
  await prisma.termsAcceptance.deleteMany({ where: { userId: superAdmin.id } });
  await deleteVendorOrgs(tenantIds, [superAdmin.id]);
  await restoreTiers();
}, 180_000);

beforeEach(() => {
  installFirebaseMock();
  vi.stubEnv('FRONTEND_BASE_URL', FRONTEND);
  vi.stubEnv('SHARE_BASE_URL', SHARE);
  vi.stubEnv('CLOUDINARY_CLOUD_NAME', CLOUD);
  vi.stubEnv('CLOUDINARY_API_KEY', 'test-key');
  vi.stubEnv('CLOUDINARY_API_SECRET', 'test-secret');
});
afterEach(() => vi.unstubAllEnvs());

const get = (path: string, ip = freshIp()) => request(app).get(path).set('X-Forwarded-For', ip);

const tag = (html: string, key: string): string | null => {
  const m = new RegExp(`<meta (?:property|name)="${key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}" content="([^"]*)">`).exec(html);
  return m
    ? m[1]!.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&')
    : null;
};

const coverFor = (tenantId: string, spaceId: string) => {
  const publicId = `dev/t/${tenantId}/v/${spaceId}/image/abc`;
  return { imagePublicId: publicId, imageUrl: `https://res.cloudinary.com/${CLOUD}/image/upload/v1700000000/${publicId}.jpg` };
};

const livePage = async (org = elevate, o: Parameters<typeof pageSpace>[2] = {}) => {
  const slug = freshSlug('pv');
  const space = await pageSpace(org.tenantId, org.admin.id, { publicPageEnabled: true, pageSlug: slug, ...o });
  return { space, slug };
};

describe('an available page', () => {
  it("the vendor's name, description and cover picture; og:url and canonical the link; on to the app's page", async () => {
    const { space, slug } = await livePage();
    const cover = coverFor(elevate.tenantId, space.id);
    await prisma.vendorSpace.update({ where: { id: space.id }, data: cover });
    const res = await get(`/v/${slug}`);
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toMatch(/^text\/html/);
    const html = res.text;
    expect(tag(html, 'og:title')).toBe(space.name);
    expect(tag(html, 'twitter:title')).toBe(space.name);
    expect(html).toContain(`<title>${space.name}</title>`);
    expect(tag(html, 'og:description')).toBe(space.description);
    expect(tag(html, 'twitter:description')).toBe(space.description);
    expect(tag(html, 'description')).toBe(space.description);
    const image = `https://res.cloudinary.com/${CLOUD}/image/upload/c_fill,g_auto,w_1200,h_630,f_jpg,q_auto/${cover.imagePublicId}.jpg`;
    expect(tag(html, 'og:image')).toBe(image);
    expect(tag(html, 'og:image:secure_url')).toBe(image);
    expect(tag(html, 'twitter:image')).toBe(image);
    expect(tag(html, 'og:image:type')).toBe('image/jpeg');
    expect(tag(html, 'og:image:width')).toBe('1200');
    expect(tag(html, 'og:image:height')).toBe('630');
    expect(tag(html, 'og:image:alt')).toBe(space.name);
    expect(tag(html, 'twitter:card')).toBe('summary_large_image');
    expect(tag(html, 'og:url')).toBe(`${SHARE}/v/${slug}`);
    expect(html).toContain(`<link rel="canonical" href="${SHARE}/v/${slug}">`);
    const target = `${FRONTEND}/v/${slug}`;
    expect(html).toContain(`<meta http-equiv="refresh" content="0;url=${target}">`);
    expect(html).toContain(`window.location.replace("${target}")`);
    expect(html).toContain(`<a href="${target}">`);
    // Nothing beyond the preview: no address, contact or coordinates.
    for (const secret of ['Secret Street', space.email, '+27825550123', '-33.98']) expect(html).not.toContain(secret);
    expect(res.headers['cache-control']).toBe('public, max-age=60');
    expect(res.headers['x-robots-tag']).toBe('noindex');
  }, 60_000);

  it('no picture of ours: the e-velope default image (an outside URL is never used)', async () => {
    const none = await livePage();
    expect(tag((await get(`/v/${none.slug}`)).text, 'og:image')).toBe(DEFAULT_IMAGE);
    const outside = await livePage(elevate, { imageUrl: 'https://elsewhere.example/pic.jpg', imagePublicId: 'dev/x/pic' });
    expect(tag((await get(`/v/${outside.slug}`)).text, 'og:image')).toBe(DEFAULT_IMAGE);
  }, 60_000);

  it('the description: on one line, cut at a word to about 160 characters; none: "<name> on e-velope"', async () => {
    const long = `${'Weddings, year-end functions and launches across the Western Cape. '.repeat(4)}`;
    const { space, slug } = await livePage(elevate, { description: `  ${long}\n\n` });
    const description = tag((await get(`/v/${slug}`)).text, 'og:description')!;
    expect(description.length).toBeLessThanOrEqual(160);
    expect(description.length).toBeGreaterThan(120);
    expect(description.endsWith('…')).toBe(true);
    expect(long.replace(/\s+/g, ' ')).toContain(description.slice(0, -1));
    expect(description).not.toMatch(/\s…$/);

    const bare = await livePage(elevate, { description: null });
    expect(tag((await get(`/v/${bare.slug}`)).text, 'og:description')).toBe(`${bare.space.name} on e-velope`);
    expect(vendorPreviewDescription('X', 'short')).toBe('short');
    expect(space.id).toBeTruthy();
  }, 60_000);

  it('escaped: a vendor named with a script tag stays inert text', async () => {
    const { slug } = await livePage(elevate, { name: '<script>alert(1)</script> & "Co"', description: '<img src=x onerror=alert(1)>' });
    const html = (await get(`/v/${slug}`)).text;
    expect(html).not.toContain('<script>alert(1)</script>');
    expect(html).not.toContain('<img src=x');
    expect(tag(html, 'og:title')).toBe('<script>alert(1)</script> & "Co"');
  }, 60_000);

  it('an earlier name: the current page\'s preview, og:url and canonical the current link, on to the current name', async () => {
    const { space, slug } = await livePage();
    const renamed = freshSlug('pvnew');
    expect((await request(app).put(`/api/vendors/${space.id}/page`).set(headersFor(elevate.admin)).send({ slug: renamed })).status).toBe(200);
    for (const asked of [slug, renamed.toUpperCase()]) {
      const html = (await get(`/v/${asked}`)).text;
      expect(tag(html, 'og:title'), asked).toBe(space.name);
      expect(tag(html, 'og:url'), asked).toBe(`${SHARE}/v/${renamed}`);
      expect(html).toContain(`<link rel="canonical" href="${SHARE}/v/${renamed}">`);
      expect(html).toContain(`<meta http-equiv="refresh" content="0;url=${FRONTEND}/v/${renamed}">`);
    }
  }, 60_000);
});

describe('unavailable: the neutral preview, identical for every reason', () => {
  // The page with the name as given and the nonce taken out, so pages for
  // different names can be compared whole.
  const neutral = (html: string, asked: string) =>
    html.split(encodeURIComponent(asked)).join('<NAME>').split(asked).join('<NAME>').replace(/nonce="[^"]+"/, 'nonce=""');

  it('unknown, switched off, hidden, archived, suspended, off the plan, a lapsed plan, an earlier name of one of them, the features off', async () => {
    const unknown = freshSlug('none');
    const reference = neutral((await get(`/v/${unknown}`)).text, unknown);
    expect(tag(reference, 'og:title')).toBe('e-velope | Make it Memorable');
    expect(tag(reference, 'og:image')).toBe(DEFAULT_IMAGE);
    expect(reference).not.toContain('rel="canonical"');
    expect(reference).toContain(`url=${FRONTEND}/v/<NAME>`);
    expect(tag(reference, 'og:url')).toBe(`${SHARE}/v/<NAME>`);

    const cases: Array<{ label: string; slug: string; name: string }> = [];
    const add = async (label: string, change: (spaceId: string, tenantId: string) => Promise<unknown>, org = elevate) => {
      const { space, slug } = await livePage(org);
      await prisma.vendorSpace.update({ where: { id: space.id }, data: coverFor(org.tenantId, space.id) });
      await change(space.id, org.tenantId);
      cases.push({ label, slug, name: space.name });
    };
    await add('switched off', (id) => prisma.vendorSpace.update({ where: { id }, data: { publicPageEnabled: false } }));
    await add('hidden', (id) => prisma.vendorSpace.update({ where: { id }, data: { isActive: false } }));
    await add('archived', (id) => prisma.vendorSpace.update({ where: { id }, data: { isArchived: true, archivedAt: new Date() } }));
    await add('suspended', (_id, t) => prisma.tenant.update({ where: { id: t }, data: { subscriptionStatus: 'SUSPENDED' } }), await pageOrganisation(tenantIds, 'ELEVATE'));
    await add('off the plan', async () => undefined, await pageOrganisation(tenantIds, 'CELEBRATE'));
    const tier = await createCustomTier({ vendorMarketplace: true, vendorPublicPage: true } as never);
    customTierIds.push(tier.id);
    const lapsing = await pageOrganisation(tenantIds, 'FREE');
    await onCustomTier(lapsing.tenantId, tier.id);
    await add('lapsed plan', (_id, t) => onCustomTier(t, tier.id, new Date(Date.now() - 60_000)), lapsing);

    // An earlier name of a page now switched off.
    const { space: movedSpace, slug: oldName } = await livePage();
    await request(app).put(`/api/vendors/${movedSpace.id}/page`).set(headersFor(elevate.admin)).send({ slug: freshSlug('moved') });
    await prisma.vendorSpace.update({ where: { id: movedSpace.id }, data: { publicPageEnabled: false } });
    cases.push({ label: 'earlier name, page off', slug: oldName, name: movedSpace.name });
    // An earlier name of a page still switched on but hidden.
    const { space: hiddenMoved, slug: hiddenOld } = await livePage();
    await request(app).put(`/api/vendors/${hiddenMoved.id}/page`).set(headersFor(elevate.admin)).send({ slug: freshSlug('hidmv') });
    await prisma.vendorSpace.update({ where: { id: hiddenMoved.id }, data: { isActive: false } });
    cases.push({ label: 'earlier name, page hidden', slug: hiddenOld, name: hiddenMoved.name });

    for (const c of cases) {
      const res = await get(`/v/${c.slug}`);
      expect(res.status, c.label).toBe(200);
      expect(neutral(res.text, c.slug), c.label).toBe(reference);
      expect(res.text, c.label).not.toContain(c.name);
    }

    // The features off: a live page is neutral too.
    const live = await livePage();
    expect(neutral((await get(`/v/${live.slug}`)).text, live.slug)).not.toBe(reference);
    for (const off of ['publicWebsite', 'vendors']) {
      vi.stubEnv('FEATURES_DISABLED', off);
      expect(neutral((await get(`/v/${live.slug}`)).text, live.slug), off).toBe(reference);
    }
  }, 120_000);

  it('a plan that lapses after the page was on: neutral, then the preview again once restored', async () => {
    const tier = await createCustomTier({ vendorMarketplace: true, vendorPublicPage: true } as never);
    customTierIds.push(tier.id);
    const org = await pageOrganisation(tenantIds, 'FREE');
    await onCustomTier(org.tenantId, tier.id);
    const { space, slug } = await livePage(org);
    expect(tag((await get(`/v/${slug}`)).text, 'og:title')).toBe(space.name);
    await onCustomTier(org.tenantId, tier.id, new Date(Date.now() - 60_000));
    const lapsed = (await get(`/v/${slug}`)).text;
    expect(tag(lapsed, 'og:title')).toBe('e-velope | Make it Memorable');
    expect(lapsed).not.toContain(space.name);
    await onCustomTier(org.tenantId, tier.id, null);
    expect(tag((await get(`/v/${slug}`)).text, 'og:title')).toBe(space.name);
  }, 60_000);
});

describe('/e/ is unchanged', () => {
  it("an event's link keeps its 5 minutes and has no canonical link", async () => {
    const res = await get('/e/pub-unknown-token');
    expect(res.status).toBe(200);
    expect(res.headers['cache-control']).toBe('public, max-age=300');
    expect(res.text).not.toContain('rel="canonical"');
    expect(res.text).toContain(`url=${FRONTEND}/register?token=pub-unknown-token`);
  }, 60_000);
});
