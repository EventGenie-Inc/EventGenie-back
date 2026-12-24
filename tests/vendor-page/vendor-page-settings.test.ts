import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, vi } from 'vitest';
import request from 'supertest';
import { type Prisma } from '@prisma/client';
import app from '../../src/app.js';
import { createActor, installFirebaseMock, headersFor, prisma, type Actor } from '../helpers/team.js';
import { saveTierConfigs, writeTierConfig } from '../helpers/tier-config.js';
import { createCustomTier, onCustomTier, deleteCustomTierFixtures } from '../custom-tiers/custom-tier-fixtures.js';
import { createVendor, deleteVendorOrgs, OTHER_PLAN_NAMES } from '../vendor/helpers.js';
import { RESERVED_PAGE_SLUGS, slugBaseFromName, slugCandidate } from '../../src/modules/vendor-page/vendor-page-slug.util.js';
import { freshSlug, PAGE_TIERS, pageOrganisation, pageSpace } from './helpers.js';

// ─────────────────────────────────────────
//  Ticket 21, Round 1: a vendor space's page settings (signed in)
//
//  GET /api/vendors/:id/page, PUT /api/vendors/:id/page { enabled?, slug? },
//  GET /api/vendors/:id/page/slug-check?slug=
//    - switching on needs the organisation's own plan with vendorPublicPage
//      (403 VENDOR_PAGE_NOT_ON_PLAN); off always; a re-send never checked;
//    - the name: 3 to 60 lowercase letters, digits and single hyphens,
//      reserved words refused, unique across e-velope, never another
//      space's earlier name; a rename keeps the old one in the history;
//    - first switch-on with no name: a suggestion from the space's name,
//      -2, -3, … while taken;
//    - a tenant admin of the organisation, the space's own vendor admins
//      and a super admin; audited VENDOR_PAGE_UPDATED; one lock for names.
// ─────────────────────────────────────────

const SHARE = 'https://go.example.test';
const FRONTEND = 'https://frontend.example.test';
const tenantIds: string[] = [];
const customTierIds: string[] = [];
const extraUserIds: string[] = [];
let superAdmin: Actor;
let restoreTiers: () => Promise<void>;
let elevate: { tenantId: string; admin: Actor };
let celebrate: { tenantId: string; admin: Actor };

beforeAll(async () => {
  restoreTiers = await saveTierConfigs(['FREE', 'CELEBRATE', 'ELEVATE']);
  for (const [tier, values] of Object.entries(PAGE_TIERS)) await writeTierConfig(tier as 'FREE', values);
  superAdmin = await createActor('SUPER_ADMIN', null);
  extraUserIds.push(superAdmin.id);
  elevate = await pageOrganisation(tenantIds, 'ELEVATE');
  celebrate = await pageOrganisation(tenantIds, 'CELEBRATE');
}, 60_000);

afterAll(async () => {
  await deleteCustomTierFixtures({ tenantIds, customTierIds });
  await prisma.adminAuditEntry.deleteMany({ where: { actorUserId: superAdmin.id } });
  await prisma.termsAcceptance.deleteMany({ where: { userId: superAdmin.id } });
  await deleteVendorOrgs(tenantIds, extraUserIds);
  await restoreTiers();
}, 180_000);

beforeEach(() => {
  installFirebaseMock();
  vi.stubEnv('SHARE_BASE_URL', SHARE);
  vi.stubEnv('FRONTEND_BASE_URL', FRONTEND);
});
afterEach(() => vi.unstubAllEnvs());

const put = (actor: Actor, spaceId: string, body: unknown) => request(app).put(`/api/vendors/${spaceId}/page`).set(headersFor(actor)).send(body as object);
const view = (actor: Actor, spaceId: string) => request(app).get(`/api/vendors/${spaceId}/page`).set(headersFor(actor));
const check = (actor: Actor, spaceId: string, slug: string) =>
  request(app).get(`/api/vendors/${spaceId}/page/slug-check`).query({ slug }).set(headersFor(actor));
const stored = (id: string) => prisma.vendorSpace.findUniqueOrThrow({ where: { id }, select: { publicPageEnabled: true, pageSlug: true } });
const history = (id: string) => prisma.vendorPageSlugHistory.findMany({ where: { vendorSpaceId: id }, orderBy: { createdAt: 'asc' }, select: { slug: true } });

describe('switching on', () => {
  it('on the plan: on, named from the space, the view with the share link; audited', async () => {
    const space = await pageSpace(elevate.tenantId, elevate.admin.id, { name: `Crème & Co Studio ${freshSlug('x')}` });
    const before = await view(elevate.admin, space.id);
    expect(before.status, JSON.stringify(before.body)).toBe(200);
    const suggestion = slugBaseFromName(space.name);
    expect(suggestion).toMatch(/^creme-and-co-studio-x-/);
    expect(before.body.data).toEqual({ enabled: false, slug: null, suggestedSlug: suggestion, shareUrl: null, planAllows: true, live: false });

    const res = await put(elevate.admin, space.id, { enabled: true });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.data).toEqual({
      enabled: true,
      slug: suggestion,
      suggestedSlug: null,
      shareUrl: `${SHARE}/v/${suggestion}`,
      planAllows: true,
      live: true,
    });
    expect(await stored(space.id)).toEqual({ publicPageEnabled: true, pageSlug: suggestion });
    const entry = await prisma.adminAuditEntry.findFirstOrThrow({ where: { action: 'VENDOR_PAGE_UPDATED', details: { path: ['vendorSpaceId'], equals: space.id } } });
    expect(entry).toMatchObject({ actorUserId: elevate.admin.id, tenantId: elevate.tenantId });
    expect(entry.details).toEqual({
      vendorSpaceId: space.id,
      vendorSpaceName: space.name,
      changes: { publicPageEnabled: { from: false, to: true }, pageSlug: { from: null, to: suggestion } },
    });
  }, 60_000);

  it('without SHARE_BASE_URL the link is the app\'s own page', async () => {
    vi.stubEnv('SHARE_BASE_URL', '');
    const space = await pageSpace(elevate.tenantId, elevate.admin.id);
    const res = await put(elevate.admin, space.id, { enabled: true });
    expect(res.body.data.shareUrl).toBe(`${FRONTEND}/v/${res.body.data.slug}`);
  }, 60_000);

  it('the suggestion skips taken names, earlier names and reserved words: -2, -3', async () => {
    const name = `Taken Name ${freshSlug('t')}`;
    const base = slugBaseFromName(name);
    const first = await pageSpace(elevate.tenantId, elevate.admin.id, { name });
    expect((await put(elevate.admin, first.id, { enabled: true })).body.data.slug).toBe(base);
    // The first space renames; its old name stays its own (history).
    expect((await put(elevate.admin, first.id, { slug: `${base}-renamed` })).status).toBe(200);
    const second = await pageSpace(elevate.tenantId, elevate.admin.id, { name });
    expect((await put(elevate.admin, second.id, { enabled: true })).body.data.slug).toBe(`${base}-2`);
    const third = await pageSpace(elevate.tenantId, elevate.admin.id, { name });
    expect((await put(elevate.admin, third.id, { enabled: true })).body.data.slug).toBe(`${base}-3`);

    // A reserved word as a name is never suggested.
    const admin = await pageSpace(elevate.tenantId, elevate.admin.id, { name: 'Admin' });
    const reserved = await put(elevate.admin, admin.id, { enabled: true });
    expect(reserved.body.data.slug).toBe('admin-2');
  }, 60_000);

  it('a name given with the switch is used', async () => {
    const space = await pageSpace(elevate.tenantId, elevate.admin.id);
    const slug = freshSlug('given');
    const res = await put(elevate.admin, space.id, { enabled: true, slug });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.data).toMatchObject({ enabled: true, slug });
  }, 60_000);

  it('refused without the plan (403 VENDOR_PAGE_NOT_ON_PLAN, nothing stored, no plan to buy named); off always allowed', async () => {
    const space = await pageSpace(celebrate.tenantId, celebrate.admin.id);
    const res = await put(celebrate.admin, space.id, { enabled: true });
    expect(res.status).toBe(403);
    expect(res.body.code).toBe('VENDOR_PAGE_NOT_ON_PLAN');
    // Its own plan named, never another to buy.
    expect(res.body.message).toMatch(/^The Celebrate plan doesn't include a vendor public page\./);
    expect(res.body.message.replace(/^The Celebrate plan/, '')).not.toMatch(OTHER_PLAN_NAMES);
    expect(await stored(space.id)).toEqual({ publicPageEnabled: false, pageSlug: null });
    // A name can't be held without the plan either.
    const named = await put(celebrate.admin, space.id, { slug: freshSlug('held') });
    expect(named.status).toBe(403);
    expect(named.body.code).toBe('VENDOR_PAGE_NOT_ON_PLAN');
    expect(await stored(space.id)).toEqual({ publicPageEnabled: false, pageSlug: null });

    const view0 = await view(celebrate.admin, space.id);
    expect(view0.body.data).toMatchObject({ planAllows: false, live: false });

    // Switched on in the past, the plan since lost: off is allowed, and a
    // re-send of "on" saves (nothing changes, nothing checked).
    const slug = freshSlug('lapsed');
    await prisma.vendorSpace.update({ where: { id: space.id }, data: { publicPageEnabled: true, pageSlug: slug } });
    expect((await put(celebrate.admin, space.id, { enabled: true })).status).toBe(200);
    expect((await put(celebrate.admin, space.id, { enabled: true, slug })).status).toBe(200);
    const off = await put(celebrate.admin, space.id, { enabled: false });
    expect(off.status, JSON.stringify(off.body)).toBe(200);
    expect(off.body.data).toMatchObject({ enabled: false, slug, live: false });
  }, 60_000);

  it("the organisation's own plan: a custom tier gives it to Free, and takes it from Elevate", async () => {
    const on = await createCustomTier({ vendorMarketplace: true, vendorPublicPage: true } as never);
    const off = await createCustomTier({ vendorMarketplace: true, vendorPublicPage: false } as never);
    customTierIds.push(on.id, off.id);
    const free = await pageOrganisation(tenantIds, 'FREE');
    await onCustomTier(free.tenantId, on.id);
    const freeSpace = await pageSpace(free.tenantId, free.admin.id);
    expect((await put(free.admin, freeSpace.id, { enabled: true })).status).toBe(200);

    const elevated = await pageOrganisation(tenantIds, 'ELEVATE');
    await onCustomTier(elevated.tenantId, off.id);
    const elevatedSpace = await pageSpace(elevated.tenantId, elevated.admin.id);
    expect((await put(elevated.admin, elevatedSpace.id, { enabled: true })).status).toBe(403);
  }, 60_000);

  it('a space with no organisation (platform-level) can never switch on', async () => {
    const space = await pageSpace(null, superAdmin.id);
    try {
      const res = await put(superAdmin, space.id, { enabled: true });
      expect(res.status).toBe(403);
      expect(res.body.code).toBe('VENDOR_PAGE_NOT_ON_PLAN');
    } finally {
      await prisma.product.deleteMany({ where: { vendorService: { vendorSpaceId: space.id } } });
      await prisma.vendorService.deleteMany({ where: { vendorSpaceId: space.id } });
      await prisma.vendorSpace.delete({ where: { id: space.id } });
    }
  }, 60_000);
});

describe('the name', () => {
  it('its shape: 3 to 60 lowercase letters, digits and single hyphens; typed capitals are lowercased', async () => {
    const space = await pageSpace(elevate.tenantId, elevate.admin.id);
    const bad = ['ab', 'a'.repeat(61), 'has space', 'under_score', '-leading', 'trailing-', 'double--hyphen', 'crème', 'dot.ted', 'slash/x', '', '   '];
    for (const slug of bad) {
      const res = await put(elevate.admin, space.id, { slug });
      expect(res.status, slug).toBe(422);
      expect(res.body.code, slug).toBe('VENDOR_PAGE_SLUG_INVALID');
    }
    for (const value of [12, null, true, ['x']]) {
      const res = await put(elevate.admin, space.id, { slug: value });
      expect(res.status, JSON.stringify(value)).toBe(422);
    }
    expect(await stored(space.id)).toEqual({ publicPageEnabled: false, pageSlug: null });

    const exact = 'a'.repeat(57) + '-b1';
    expect((await put(elevate.admin, space.id, { slug: exact })).body.data.slug).toBe(exact);
    const typed = `  ${freshSlug('Mixed-Case').toUpperCase()}  `;
    const res = await put(elevate.admin, space.id, { slug: typed });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.data.slug).toBe(typed.trim().toLowerCase());
    expect((await put(elevate.admin, space.id, { slug: 'abc' })).status).toBe(200);
  }, 60_000);

  it('reserved words are refused (422 VENDOR_PAGE_SLUG_RESERVED)', async () => {
    const space = await pageSpace(elevate.tenantId, elevate.admin.id);
    for (const slug of ['admin', 'api', 'app', 'www', 'go', 'e-velope', 'evelope', 'ADMIN']) {
      const res = await put(elevate.admin, space.id, { slug });
      if (slug.length < 3) {
        expect(res.body.code, slug).toBe('VENDOR_PAGE_SLUG_INVALID');
      } else {
        expect(res.status, slug).toBe(422);
        expect(res.body.code, slug).toBe('VENDOR_PAGE_SLUG_RESERVED');
      }
    }
    for (const word of ['admin', 'api', 'app', 'www', 'go', 'e-velope']) expect(RESERVED_PAGE_SLUGS.has(word)).toBe(true);
  }, 60_000);

  it("unique across e-velope: another organisation's name is a 409", async () => {
    const other = await pageOrganisation(tenantIds, 'ELEVATE');
    const theirs = await pageSpace(other.tenantId, other.admin.id);
    const slug = freshSlug('unique');
    expect((await put(other.admin, theirs.id, { slug })).status).toBe(200);
    const mine = await pageSpace(elevate.tenantId, elevate.admin.id);
    const res = await put(elevate.admin, mine.id, { slug });
    expect(res.status).toBe(409);
    expect(res.body.code).toBe('VENDOR_PAGE_SLUG_TAKEN');
    expect(await stored(mine.id)).toEqual({ publicPageEnabled: false, pageSlug: null });
  }, 60_000);

  it('a rename keeps the old name in the history (audited); another space can never take it; the space itself can take it back', async () => {
    const space = await pageSpace(elevate.tenantId, elevate.admin.id);
    const first = freshSlug('first');
    const second = freshSlug('second');
    await put(elevate.admin, space.id, { enabled: true, slug: first });
    const renamed = await put(elevate.admin, space.id, { slug: second });
    expect(renamed.status, JSON.stringify(renamed.body)).toBe(200);
    expect(renamed.body.data).toMatchObject({ slug: second, shareUrl: `${SHARE}/v/${second}` });
    expect(await history(space.id)).toEqual([{ slug: first }]);
    const entry = await prisma.adminAuditEntry.findFirstOrThrow({
      where: { action: 'VENDOR_PAGE_UPDATED', details: { path: ['vendorSpaceId'], equals: space.id } },
      orderBy: { createdAt: 'desc' },
    });
    expect(entry.details).toMatchObject({ changes: { pageSlug: { from: first, to: second } } });
    expect((entry.details as { changes: object }).changes).not.toHaveProperty('publicPageEnabled');

    // Another space, even in the same organisation, can't take the old name.
    const other = await pageSpace(elevate.tenantId, elevate.admin.id);
    const taken = await put(elevate.admin, other.id, { slug: first });
    expect(taken.status).toBe(409);
    expect(taken.body.code).toBe('VENDOR_PAGE_SLUG_TAKEN');
    const checked = await check(elevate.admin, other.id, first);
    expect(checked.body.data).toMatchObject({ available: false, reason: 'TAKEN' });

    // The space takes its old name back: current again, out of the history,
    // and the name it leaves goes in.
    expect(await check(elevate.admin, space.id, first).then((r) => r.body.data.available)).toBe(true);
    const back = await put(elevate.admin, space.id, { slug: first });
    expect(back.status, JSON.stringify(back.body)).toBe(200);
    expect(await history(space.id)).toEqual([{ slug: second }]);
    expect(await stored(space.id)).toEqual({ publicPageEnabled: true, pageSlug: first });
  }, 60_000);

  it('sending the values it already has records nothing', async () => {
    const space = await pageSpace(elevate.tenantId, elevate.admin.id);
    const slug = freshSlug('same');
    await put(elevate.admin, space.id, { enabled: true, slug });
    const count = () => prisma.adminAuditEntry.count({ where: { action: 'VENDOR_PAGE_UPDATED', details: { path: ['vendorSpaceId'], equals: space.id } } });
    const before = await count();
    expect((await put(elevate.admin, space.id, { enabled: true, slug })).status).toBe(200);
    expect(await count()).toBe(before);
    expect(await history(space.id)).toEqual([]);
  }, 60_000);

  it('the body: enabled a boolean, at least one field', async () => {
    const space = await pageSpace(elevate.tenantId, elevate.admin.id);
    for (const body of [{}, { enabled: 'yes' }, { enabled: 1 }, { other: true }]) {
      const res = await put(elevate.admin, space.id, body);
      expect(res.status, JSON.stringify(body)).toBe(422);
      expect(res.body.code).toBe('VENDOR_PAGE_INVALID');
    }
  }, 60_000);

  it('slug-check: each reason, the typed name normalised, the space\'s own name available', async () => {
    const space = await pageSpace(elevate.tenantId, elevate.admin.id);
    const own = freshSlug('own');
    await put(elevate.admin, space.id, { slug: own });
    const data = async (slug: string) => {
      const res = await check(elevate.admin, space.id, slug);
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      expect(res.headers['cache-control']).toBe('no-store');
      return res.body.data;
    };
    expect(await data('x!')).toMatchObject({ available: false, reason: 'INVALID' });
    expect(await data('www')).toMatchObject({ available: false, reason: 'RESERVED' });
    expect(await data(own.toUpperCase())).toEqual({ slug: own, available: true, reason: null, message: null });
    const free = freshSlug('free');
    expect(await data(free)).toEqual({ slug: free, available: true, reason: null, message: null });
    // The candidate helper keeps a suffixed name within 60.
    expect(slugCandidate('a'.repeat(60), 12)).toHaveLength(60);
  }, 60_000);
});

describe('who may change it', () => {
  it("a tenant admin of the organisation, the space's own vendor admin and a super admin; others 403 or 404", async () => {
    const space = await pageSpace(elevate.tenantId, elevate.admin.id);
    const linked = await createVendor(elevate.tenantId, [space.id], elevate.admin.id);
    const other = await pageSpace(elevate.tenantId, elevate.admin.id);
    const unlinked = await createVendor(elevate.tenantId, [other.id], elevate.admin.id);
    const eventAdmin = await createActor('EVENT_ADMIN', elevate.tenantId);
    const otherOrg = await pageOrganisation(tenantIds, 'ELEVATE');

    const vendorOn = await put(linked, space.id, { enabled: true });
    expect(vendorOn.status, JSON.stringify(vendorOn.body)).toBe(200);
    const entry = await prisma.adminAuditEntry.findFirstOrThrow({
      where: { action: 'VENDOR_PAGE_UPDATED', details: { path: ['vendorSpaceId'], equals: space.id } },
    });
    expect(entry).toMatchObject({ actorUserId: linked.id, tenantId: elevate.tenantId });
    expect((await view(linked, space.id)).status).toBe(200);

    expect((await put(unlinked, space.id, { enabled: false })).status).toBe(404);
    expect((await view(unlinked, space.id)).status).toBe(404);
    expect((await check(unlinked, space.id, 'abc-def')).status).toBe(404);
    expect((await put(eventAdmin, space.id, { enabled: false })).status).toBe(403);
    expect((await view(eventAdmin, space.id)).status).toBe(403);
    expect((await put(otherOrg.admin, space.id, { enabled: false })).status).toBe(404);
    expect((await view(otherOrg.admin, space.id)).status).toBe(404);
    expect(await stored(space.id)).toMatchObject({ publicPageEnabled: true });

    const superOff = await put(superAdmin, space.id, { enabled: false });
    expect(superOff.status).toBe(200);
    // Recorded once, by the service (the catch-all adds no API_WRITE).
    const superEntries = await prisma.adminAuditEntry.findMany({ where: { actorUserId: superAdmin.id, tenantId: elevate.tenantId, createdAt: { gte: new Date(Date.now() - 60_000) } } });
    expect(superEntries.map((e) => e.action)).toEqual(['VENDOR_PAGE_UPDATED']);

    // An archived space: 404 for its admins.
    await prisma.vendorSpace.update({ where: { id: space.id }, data: { isArchived: true, archivedAt: new Date() } });
    expect((await put(elevate.admin, space.id, { enabled: true })).status).toBe(404);
    expect((await put(linked, space.id, { enabled: true })).status).toBe(404);
    extraUserIds.push(eventAdmin.id);
  }, 60_000);

  it('behind publicWebsite (404 while off), and the vendors feature', async () => {
    const space = await pageSpace(elevate.tenantId, elevate.admin.id);
    vi.stubEnv('FEATURES_DISABLED', 'publicWebsite');
    expect((await view(elevate.admin, space.id)).status).toBe(404);
    expect((await put(elevate.admin, space.id, { enabled: true })).status).toBe(404);
    expect((await check(elevate.admin, space.id, 'abc-def')).status).toBe(404);
    vi.stubEnv('FEATURES_DISABLED', 'vendors');
    expect((await put(elevate.admin, space.id, { enabled: true })).status).toBe(404);
    expect(await stored(space.id)).toEqual({ publicPageEnabled: false, pageSlug: null });
  }, 60_000);
});

describe('one lock for every name write', () => {
  const whileHolding = async (during: () => Promise<void>) => {
    let release!: () => void;
    const released = new Promise<void>((r) => (release = r));
    let held!: () => void;
    const isHeld = new Promise<void>((r) => (held = r));
    const holder = prisma.$transaction(
      async (tx: Prisma.TransactionClient) => {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended('vendor-page-slug', 0))`;
        held();
        await released;
      },
      { timeout: 30_000 }
    );
    await isHeld;
    try {
      await during();
    } finally {
      release();
      await holder;
    }
  };
  const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

  it('a rename waits for the lock, then completes', async () => {
    const space = await pageSpace(elevate.tenantId, elevate.admin.id);
    const slug = freshSlug('locked');
    let pending!: Promise<request.Response>;
    await whileHolding(async () => {
      pending = put(elevate.admin, space.id, { slug }).then((r) => r);
      await pause(700);
      expect(await stored(space.id)).toEqual({ publicPageEnabled: false, pageSlug: null });
    });
    expect((await pending).status).toBe(200);
    expect(await stored(space.id)).toEqual({ publicPageEnabled: false, pageSlug: slug });
  }, 60_000);
});
