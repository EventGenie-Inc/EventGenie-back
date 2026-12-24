import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, vi } from 'vitest';
import { readFileSync } from 'fs';
import request from 'supertest';

// ─────────────────────────────────────────
//  TICKET 16, ROUND 11 (Levy, 24 Dec): a service takes no picture; a
//  product has a gallery of up to 20, in the vendor's order, the first its
//  cover.
//
//   - the migration (20261224100000_ticket_16_product_gallery): each
//     product's single image copied to position 0; every service image's
//     file retired;
//   - a service: image fields ignored on save, never in a response, and
//     its upload signature refused;
//   - a product: images (the whole ordered list) added, kept, re-ordered and
//     removed, removed files retired; more than 20, a foreign upload and the
//     old single fields refused (422); coverImageUrl;
//   - discovery, the public profile and the public API: each product's
//     images (url and position, no public id) and coverImageUrl;
//   - retention: an archived product's gallery goes after 30 days.
//
//  Cloudinary is the fake (signedUpload puts the "upload" there).
// ─────────────────────────────────────────

import app from '../../src/app.js';
import { createActor, headersFor, installFirebaseMock, prisma, type Actor } from '../helpers/team.js';
import { saveTierConfigs, writeTierConfig } from '../helpers/tier-config.js';
import { signedUpload, storedFile, type TestUpload } from '../helpers/storage.js';
import { storageRetentionService } from '../../src/modules/storage-retention/storage-retention.service.js';
import { vendorImagesService } from '../../src/modules/vendor/vendor-images.service.js';
import { vendorRepository } from '../../src/modules/vendor/vendor.repository.js';
import { ALLOWED, makePublicKey, publicGet } from '../public-api/helpers.js';
import { createService, createSpace, createVendor, createVendorOrg, deleteVendorOrgs, type VendorOrg } from './helpers.js';

vi.setConfig({ testTimeout: 90_000 });

const DAY_MS = 24 * 60 * 60 * 1000;
const tenantIds: string[] = [];
const extraUserIds: string[] = [];
let org: VendorOrg;
let other: VendorOrg;
let superAdmin: Actor;
let publicKey: string;
let restoreTiers: () => Promise<void> = async () => undefined;
const STATE = { id: 'singleton' };
let savedState: Awaited<ReturnType<typeof prisma.storageRetentionState.findUnique>> = null;

beforeAll(async () => {
  restoreTiers = await saveTierConfigs(['ELEVATE']);
  await writeTierConfig('ELEVATE', { vendorMarketplace: true, publicVendorListing: true, maxVendorSpaces: null });
  savedState = await prisma.storageRetentionState.findUnique({ where: STATE });
  org = await createVendorOrg(tenantIds);
  other = await createVendorOrg(tenantIds);
  superAdmin = await createActor('SUPER_ADMIN', null);
  extraUserIds.push(superAdmin.id);
  publicKey = (await makePublicKey(superAdmin.id)).key;
}, 60_000);

beforeEach(() => {
  installFirebaseMock();
  vi.stubEnv('ALLOWED_ORIGINS', ALLOWED);
  vi.stubEnv('PUBLIC_API_CACHE_TTL_MS', '0');
});
afterEach(() => vi.unstubAllEnvs());

afterAll(async () => {
  if (savedState) await prisma.storageRetentionState.update({ where: STATE, data: savedState });
  else await prisma.storageRetentionState.deleteMany({ where: STATE });
  await prisma.apiKey.deleteMany({ where: { createdByUserId: superAdmin.id } });
  await prisma.adminAuditEntry.deleteMany({ where: { actorUserId: superAdmin.id } });
  await deleteVendorOrgs(tenantIds.splice(0), extraUserIds);
  await restoreTiers();
}, 180_000);

// ── Fixtures ──────────────────────────────

const productUpload = (o: VendorOrg, owner: { vendorSpaceId: string; vendorServiceId: string; productId?: string }, opts: { bytes?: number } = {}) =>
  signedUpload({ kind: 'VENDOR_PRODUCT', tenantId: o.tenantId, eventId: null, ...owner, uploadedBy: { userId: o.admin.id }, ...opts });

const pic = (u: TestUpload) => ({ url: u.url, publicId: u.publicId });

const listing = async () => {
  const space = await createSpace(org.tenantId, org.admin.id);
  const service = await createService(space.id, org.admin.id);
  const base = `/api/vendors/${space.id}/services/${service.id}/products`;
  return { space, service, base, owner: { vendorSpaceId: space.id, vendorServiceId: service.id } };
};

const retired = async (publicId: string) => {
  const file = await storedFile(publicId);
  expect(file.deleteRequestedAt, publicId).not.toBeNull();
  expect(['DELETE_REQUESTED', 'DELETED']).toContain(file.status);
};

const rowsOf = (productId: string) => prisma.productImage.findMany({ where: { productId }, orderBy: { position: 'asc' } });

// ─────────────────────────────────────────
//  The migration
// ─────────────────────────────────────────

const MIGRATION = 'prisma/migrations/20261224100000_ticket_16_product_gallery/migration.sql';

// The data statements (the backfill INSERT and the retirement UPDATE): the
// test database already has the table.
const dataStatements = (): string[] => {
  const sql = readFileSync(MIGRATION, 'utf8')
    .split(/\r?\n/)
    .filter((line) => !line.trim().startsWith('--'))
    .join('\n');
  const statements = sql.split(';').map((s) => s.trim()).filter(Boolean);
  const data = statements.filter((s) => s.startsWith('INSERT') || s.startsWith('UPDATE'));
  expect(statements).toHaveLength(5);
  expect(data).toHaveLength(2);
  return data;
};

const ROLLBACK = new Error('rolled back on purpose');
type Tx = Parameters<Parameters<typeof prisma.$transaction>[0]>[0];

// The data statements then fn, in one transaction rolled back at the end.
const inRolledBackRun = async (fn: (tx: Tx) => Promise<void>) => {
  const outcome = await prisma
    .$transaction(async (tx) => {
      for (const statement of dataStatements()) await tx.$executeRawUnsafe(statement);
      await fn(tx);
      throw ROLLBACK;
    }, { timeout: 60_000 })
    .catch((err: unknown) => err);
  if (outcome !== ROLLBACK) throw outcome;
};

describe('the migration', () => {
  it("copies each product's single image to position 0 (an older link with no public id too, archived products too), skips one with none or with a gallery already", async () => {
    const { service } = await listing();
    const make = (data: Record<string, unknown>) =>
      prisma.product.create({ data: { vendorServiceId: service.id, name: 'P', createdBy: org.admin.id, updatedBy: org.admin.id, ...data } });
    const withImage = await make({ imageUrl: 'https://res.cloudinary.com/x/image/upload/v1/a.jpg', imagePublicId: 'p/a' });
    const linkOnly = await make({ imageUrl: 'https://example.com/old-link.jpg' });
    const archived = await make({ imageUrl: 'https://res.cloudinary.com/x/image/upload/v1/b.jpg', imagePublicId: 'p/b', isArchived: true, archivedAt: new Date() });
    const none = await make({});
    const already = await make({ imageUrl: 'https://res.cloudinary.com/x/image/upload/v1/c.jpg', imagePublicId: 'p/c' });
    await prisma.productImage.create({ data: { productId: already.id, url: 'https://res.cloudinary.com/x/image/upload/v1/kept.jpg', publicId: 'p/kept', position: 0 } });

    await inRolledBackRun(async (tx) => {
      const rows = async (productId: string) =>
        (await tx.productImage.findMany({ where: { productId } })).map(({ url, publicId, position }) => ({ url, publicId, position }));
      expect(await rows(withImage.id)).toEqual([{ url: 'https://res.cloudinary.com/x/image/upload/v1/a.jpg', publicId: 'p/a', position: 0 }]);
      expect(await rows(linkOnly.id)).toEqual([{ url: 'https://example.com/old-link.jpg', publicId: null, position: 0 }]);
      expect(await rows(archived.id)).toEqual([{ url: 'https://res.cloudinary.com/x/image/upload/v1/b.jpg', publicId: 'p/b', position: 0 }]);
      expect(await rows(none.id)).toEqual([]);
      expect(await rows(already.id)).toEqual([{ url: 'https://res.cloudinary.com/x/image/upload/v1/kept.jpg', publicId: 'p/kept', position: 0 }]);
      // Run again: nothing copied twice.
      for (const statement of dataStatements()) await tx.$executeRawUnsafe(statement);
      expect(await rows(withImage.id)).toHaveLength(1);
    });
  });

  it("retires every service image's file (saved or not), leaving product and listing files alone", async () => {
    const { space, service } = await listing();
    const saved = await signedUpload({ kind: 'VENDOR_SERVICE', tenantId: org.tenantId, eventId: null, vendorSpaceId: space.id, vendorServiceId: service.id, uploadedBy: { userId: org.admin.id } });
    await prisma.storedFile.update({ where: { id: saved.fileId }, data: { status: 'ATTACHED', attachedAt: new Date() } });
    await prisma.vendorService.update({ where: { id: service.id }, data: { imageUrl: saved.url, imagePublicId: saved.publicId } });
    const unsaved = await signedUpload({ kind: 'VENDOR_SERVICE', tenantId: org.tenantId, eventId: null, vendorSpaceId: space.id, uploadedBy: { userId: org.admin.id } });
    const productFile = await productUpload(org, { vendorSpaceId: space.id, vendorServiceId: service.id });
    await prisma.storedFile.update({ where: { id: productFile.fileId }, data: { status: 'ATTACHED', attachedAt: new Date() } });
    const listingFile = await signedUpload({ kind: 'VENDOR_SPACE', tenantId: org.tenantId, eventId: null, vendorSpaceId: space.id, uploadedBy: { userId: org.admin.id } });

    await inRolledBackRun(async (tx) => {
      const status = async (publicId: string) => (await tx.storedFile.findUniqueOrThrow({ where: { publicId } })).status;
      expect(await status(saved.publicId)).toBe('DELETE_REQUESTED');
      expect(await status(unsaved.publicId)).toBe('DELETE_REQUESTED');
      expect((await tx.storedFile.findUniqueOrThrow({ where: { publicId: saved.publicId } })).deleteRequestedAt).not.toBeNull();
      expect(await status(productFile.publicId)).toBe('ATTACHED');
      expect(await status(listingFile.publicId)).toBe('SIGNED');
    });
  });
});

// ─────────────────────────────────────────
//  A service takes no picture
// ─────────────────────────────────────────

describe('a service has no picture', () => {
  it('ignores image fields on create and edit, like unknown keys, and no response carries them', async () => {
    const space = await createSpace(org.tenantId, org.admin.id);
    const vendor = await createVendor(org.tenantId, [space.id], org.admin.id);
    const upload = await signedUpload({ kind: 'VENDOR_SERVICE', tenantId: org.tenantId, eventId: null, vendorSpaceId: space.id, uploadedBy: { userId: vendor.id } });
    const imageFields = { imageUrl: upload.url, imagePublicId: upload.publicId, imageUrls: [upload.url], imagePublicIds: [upload.publicId] };

    const created = await request(app).post(`/api/vendors/${space.id}/services`).set(headersFor(vendor)).send({ name: 'Graduation photoshoots', category: 'PHOTOGRAPHY', ...imageFields });
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    const id = created.body.data.id as string;
    expect(await prisma.vendorService.findUniqueOrThrow({ where: { id } })).toMatchObject({ imageUrl: null, imagePublicId: null });
    expect((await storedFile(upload.publicId)).status).toBe('SIGNED'); // never accepted

    // A service row still holding a Round 4 image: never shown, never changed.
    await prisma.vendorService.update({ where: { id }, data: { imageUrl: 'https://res.cloudinary.com/x/image/upload/v1/svc.jpg', imagePublicId: 'p/svc' } });
    const edited = await request(app).put(`/api/vendors/${space.id}/services/${id}`).set(headersFor(vendor)).send({ description: 'Caps and gowns', ...imageFields, imageUrl: null, imagePublicId: null });
    expect(edited.status, JSON.stringify(edited.body)).toBe(200);
    expect(await prisma.vendorService.findUniqueOrThrow({ where: { id } })).toMatchObject({ description: 'Caps and gowns', imageUrl: 'https://res.cloudinary.com/x/image/upload/v1/svc.jpg', imagePublicId: 'p/svc' });

    for (const res of [
      created,
      edited,
      await request(app).get(`/api/vendors/${space.id}/services/${id}`).set(headersFor(vendor)),
      await request(app).get(`/api/vendors/${space.id}/services`).set(headersFor(vendor)),
      await request(app).get(`/api/vendors/${space.id}`).set(headersFor(vendor)),
      await request(app).get(`/api/admin/vendors/${space.id}/services`).set(headersFor(superAdmin)),
      await request(app).get(`/api/vendors/discover/${space.id}`).set(headersFor(org.admin)),
    ]) {
      expect(res.status).toBe(200 + (res === created ? 1 : 0));
      const text = JSON.stringify(res.body.data);
      expect(text).not.toContain('svc.jpg');
      expect(text).not.toContain('p/svc');
      const services = (Array.isArray(res.body.data) ? res.body.data : res.body.data.vendorServices ?? [res.body.data]) as Record<string, unknown>[];
      for (const service of services) {
        for (const key of ['imageUrl', 'imagePublicId', 'imageUrls', 'imagePublicIds', 'coverImageUrl', 'images']) expect(service, key).not.toHaveProperty(key);
      }
    }
  });

  it("refuses a service image's upload signature (422 VENDOR_UPLOAD_INVALID), writing no file", async () => {
    const space = await createSpace(org.tenantId, org.admin.id);
    const service = await createService(space.id, org.admin.id);
    const before = await prisma.storedFile.count({ where: { uploadedByUserId: org.admin.id, kind: 'VENDOR_SERVICE' } });
    for (const body of [{ purpose: 'VENDOR_SERVICE', vendorSpaceId: space.id }, { purpose: 'VENDOR_SERVICE', vendorSpaceId: space.id, vendorServiceId: service.id }]) {
      const res = await request(app).post('/api/uploads/signature').set(headersFor(org.admin)).send(body);
      expect(res.status, JSON.stringify(res.body)).toBe(422);
      expect(res.body.code).toBe('VENDOR_UPLOAD_INVALID');
    }
    expect(await prisma.storedFile.count({ where: { uploadedByUserId: org.admin.id, kind: 'VENDOR_SERVICE' } })).toBe(before);
  });
});

// ─────────────────────────────────────────
//  A product's gallery
// ─────────────────────────────────────────

describe("a product's gallery", () => {
  it('adds, keeps, re-orders and removes pictures; removed files are retired; coverImageUrl is the first', async () => {
    const { base, owner } = await listing();
    const [a, b, c] = [await productUpload(org, owner), await productUpload(org, owner), await productUpload(org, owner)];

    const created = await request(app).post(base).set(headersFor(org.admin)).send({ name: 'Graduation shoot at Wits', images: [pic(a), pic(b), pic(c)] });
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    const id = created.body.data.id as string;
    expect(created.body.data.images).toEqual([
      { url: a.url, publicId: a.publicId, position: 0 },
      { url: b.url, publicId: b.publicId, position: 1 },
      { url: c.url, publicId: c.publicId, position: 2 },
    ]);
    expect(created.body.data.coverImageUrl).toBe(a.url);
    for (const key of ['imageUrl', 'imagePublicId', 'imageUrls', 'imagePublicIds']) expect(created.body.data).not.toHaveProperty(key);
    for (const u of [a, b, c]) expect(await storedFile(u.publicId)).toMatchObject({ status: 'ATTACHED', productId: id, vendorServiceId: owner.vendorServiceId });
    const rowIds = new Map((await rowsOf(id)).map((r) => [r.publicId, r.id]));

    // Re-ordered (c first), b removed, d added at the end.
    const d = await productUpload(org, { ...owner, productId: id });
    const edited = await request(app).put(`${base}/${id}`).set(headersFor(org.admin)).send({ images: [pic(c), pic(a), pic(d)] });
    expect(edited.status, JSON.stringify(edited.body)).toBe(200);
    expect(edited.body.data.images.map((i: { url: string; position: number }) => [i.url, i.position])).toEqual([[c.url, 0], [a.url, 1], [d.url, 2]]);
    expect(edited.body.data.coverImageUrl).toBe(c.url);
    const rows = await rowsOf(id);
    expect(rows.map((r) => r.publicId)).toEqual([c.publicId, a.publicId, d.publicId]);
    // Kept pictures keep their rows.
    expect(rows[0]!.id).toBe(rowIds.get(c.publicId));
    expect(rows[1]!.id).toBe(rowIds.get(a.publicId));
    await retired(b.publicId);
    for (const u of [a, c, d]) expect((await storedFile(u.publicId)).status).toBe('ATTACHED');

    // Left out: kept as it is.
    const renamed = await request(app).put(`${base}/${id}`).set(headersFor(org.admin)).send({ name: 'Renamed' });
    expect(renamed.status).toBe(200);
    expect(renamed.body.data.images).toHaveLength(3);

    // The same read everywhere a product is read.
    const got = await request(app).get(`${base}/${id}`).set(headersFor(org.admin));
    expect(got.body.data).toMatchObject({ images: edited.body.data.images, coverImageUrl: c.url });

    // An empty list removes them all.
    const cleared = await request(app).put(`${base}/${id}`).set(headersFor(org.admin)).send({ images: [] });
    expect(cleared.status).toBe(200);
    expect(cleared.body.data).toMatchObject({ images: [], coverImageUrl: null });
    expect(await rowsOf(id)).toEqual([]);
    for (const u of [a, c, d]) await retired(u.publicId);
  });

  it("keeps an older product's link with no public id when it is sent back, and removes it (nothing to retire) when left out", async () => {
    const { service, base, owner } = await listing();
    const product = await prisma.product.create({ data: { vendorServiceId: service.id, name: 'Old', createdBy: org.admin.id, updatedBy: org.admin.id } });
    await prisma.productImage.create({ data: { productId: product.id, url: 'https://example.com/old-link.jpg', publicId: null, position: 0 } });
    const n = await productUpload(org, { ...owner, productId: product.id });

    const kept = await request(app).put(`${base}/${product.id}`).set(headersFor(org.admin)).send({ images: [pic(n), { url: 'https://example.com/old-link.jpg', publicId: null }] });
    expect(kept.status, JSON.stringify(kept.body)).toBe(200);
    expect(kept.body.data.images.map((i: { url: string }) => i.url)).toEqual([n.url, 'https://example.com/old-link.jpg']);

    // A bare link that isn't already on the product is refused.
    const bare = await request(app).put(`${base}/${product.id}`).set(headersFor(org.admin)).send({ images: [{ url: 'https://example.com/new.jpg', publicId: null }] });
    expect(bare.status).toBe(422);
    expect(bare.body.code).toBe('VENDOR_MEDIA_INVALID');

    const dropped = await request(app).put(`${base}/${product.id}`).set(headersFor(org.admin)).send({ images: [pic(n)] });
    expect(dropped.status).toBe(200);
    expect((await rowsOf(product.id)).map((r) => r.url)).toEqual([n.url]);
  });

  it('takes 20 pictures and refuses 21 (422 VENDOR_MEDIA_LIMIT), measuring nothing', async () => {
    const { base, owner } = await listing();
    const uploads: TestUpload[] = [];
    for (let i = 0; i < 21; i++) uploads.push(await productUpload(org, owner));

    const refused = await request(app).post(base).set(headersFor(org.admin)).send({ name: 'Too many', images: uploads.map(pic) });
    expect(refused.status).toBe(422);
    expect(refused.body.code).toBe('VENDOR_MEDIA_LIMIT');
    expect(await prisma.product.count({ where: { vendorServiceId: owner.vendorServiceId, name: 'Too many' } })).toBe(0);
    for (const u of uploads) expect((await storedFile(u.publicId)).status).toBe('SIGNED');

    const twenty = await request(app).post(base).set(headersFor(org.admin)).send({ name: 'Twenty', images: uploads.slice(0, 20).map(pic) });
    expect(twenty.status, JSON.stringify(twenty.body)).toBe(201);
    expect(twenty.body.data.images).toHaveLength(20);
    expect(twenty.body.data.images[19].position).toBe(19);

    const plusOne = await request(app).put(`${base}/${twenty.body.data.id}`).set(headersFor(org.admin)).send({ images: uploads.map(pic) });
    expect(plusOne.status).toBe(422);
    expect(plusOne.body.code).toBe('VENDOR_MEDIA_LIMIT');
    expect(await rowsOf(twenty.body.data.id)).toHaveLength(20);
  });

  it("refuses an image that isn't an accepted upload for this product (422), changing nothing", async () => {
    const { space, base, owner } = await listing();
    const kept = await productUpload(org, owner);
    const created = await request(app).post(base).set(headersFor(org.admin)).send({ name: 'Mine', images: [pic(kept)] });
    expect(created.status).toBe(201);
    const id = created.body.data.id as string;

    // Another organisation's product upload.
    const foreignSpace = await createSpace(other.tenantId, other.admin.id);
    const foreignService = await createService(foreignSpace.id, other.admin.id);
    const foreign = await productUpload(other, { vendorSpaceId: foreignSpace.id, vendorServiceId: foreignService.id });
    // Another service's product upload in the same space.
    const sibling = await createService(space.id, org.admin.id);
    const siblingUpload = await productUpload(org, { vendorSpaceId: space.id, vendorServiceId: sibling.id });
    // The listing's upload (wrong kind).
    const listingUpload = await signedUpload({ kind: 'VENDOR_SPACE', tenantId: org.tenantId, eventId: null, vendorSpaceId: space.id, uploadedBy: { userId: org.admin.id } });
    // Another product's saved picture.
    const elsewhere = await productUpload(org, owner);
    expect((await request(app).post(base).set(headersFor(org.admin)).send({ name: 'Other', images: [pic(elsewhere)] })).status).toBe(201);
    const fresh = await productUpload(org, { ...owner, productId: id });

    for (const [label, images, code] of [
      ['foreign organisation', [pic(kept), pic(foreign)], 'UPLOAD_NOT_FOUND'],
      ['another service', [pic(siblingUpload)], 'UPLOAD_NOT_FOUND'],
      ['listing image', [pic(listingUpload)], 'UPLOAD_NOT_FOUND'],
      ["another product's picture", [pic(elsewhere)], 'UPLOAD_NOT_FOUND'],
      ['a link not the upload\'s own', [{ url: 'https://example.com/x.jpg', publicId: fresh.publicId }], 'VENDOR_MEDIA_INVALID'],
      ['a kept picture with another link', [{ url: fresh.url, publicId: kept.publicId }], 'VENDOR_MEDIA_INVALID'],
      ['the same picture twice', [pic(fresh), pic(fresh)], 'VENDOR_MEDIA_INVALID'],
      ['not a list', pic(fresh), 'VENDOR_MEDIA_INVALID'],
      ['an item without a url', [{ publicId: fresh.publicId }], 'VENDOR_MEDIA_INVALID'],
    ] as [string, unknown, string][]) {
      const res = await request(app).put(`${base}/${id}`).set(headersFor(org.admin)).send({ name: 'Never saved', images });
      expect(res.status, label).toBe(422);
      expect(res.body.code, label).toBe(code);
    }
    expect(await prisma.product.findUniqueOrThrow({ where: { id } })).toMatchObject({ name: 'Mine' });
    expect((await rowsOf(id)).map((r) => r.publicId)).toEqual([kept.publicId]);
    expect((await storedFile(kept.publicId)).status).toBe('ATTACHED');
    expect((await storedFile(foreign.publicId)).status).toBe('SIGNED');
  });

  it('refuses the old single imageUrl or imagePublicId (and the older lists) with a 422, on create and edit', async () => {
    const { base, owner } = await listing();
    const u = await productUpload(org, owner);
    const created = await request(app).post(base).set(headersFor(org.admin)).send({ name: 'Kept', images: [pic(u)] });
    const id = created.body.data.id as string;

    for (const body of [
      { imageUrl: u.url, imagePublicId: u.publicId },
      { imageUrl: u.url },
      { imagePublicId: u.publicId },
      { imageUrl: null, imagePublicId: null },
      { images: [pic(u)], imageUrl: u.url },
      { imageUrls: [u.url], imagePublicIds: [u.publicId] },
    ]) {
      const post = await request(app).post(base).set(headersFor(org.admin)).send({ name: 'Old frontend', ...body });
      expect(post.status, JSON.stringify(body)).toBe(422);
      expect(post.body.code).toBe('VENDOR_MEDIA_INVALID');
      const put = await request(app).put(`${base}/${id}`).set(headersFor(org.admin)).send({ name: 'Old frontend', ...body });
      expect(put.status, JSON.stringify(body)).toBe(422);
      expect(put.body.code).toBe('VENDOR_MEDIA_INVALID');
    }
    expect(await prisma.product.count({ where: { vendorServiceId: owner.vendorServiceId, name: 'Old frontend' } })).toBe(0);
    expect(await prisma.product.findUniqueOrThrow({ where: { id } })).toMatchObject({ name: 'Kept', imageUrl: null, imagePublicId: null });
    expect((await rowsOf(id)).map((r) => r.publicId)).toEqual([u.publicId]);
  });

  it('refuses a save whose gallery changed since it was checked (409 VENDOR_MEDIA_CHANGED), saving nothing', async () => {
    const { service, owner } = await listing();
    const product = await prisma.product.create({ data: { vendorServiceId: service.id, name: 'Race', createdBy: org.admin.id, updatedBy: org.admin.id } });
    const u = await productUpload(org, { ...owner, productId: product.id });
    const change = await vendorImagesService.planProductImages({ images: [pic(u)] }, { tenantId: org.tenantId, ...owner, productId: product.id }, []);
    // Another save lands in between.
    await prisma.productImage.create({ data: { productId: product.id, url: 'https://res.cloudinary.com/x/image/upload/v1/other.jpg', publicId: 'p/other', position: 0 } });

    const err = await vendorRepository
      .withTransaction((tx) => vendorImagesService.applyProductImages(tx, change!, org.tenantId, { ...owner, productId: product.id }))
      .catch((e: unknown) => e);
    expect(err).toMatchObject({ statusCode: 409, code: 'VENDOR_MEDIA_CHANGED' });
    expect((await rowsOf(product.id)).map((r) => r.publicId)).toEqual(['p/other']);
    expect((await storedFile(u.publicId)).status).not.toBe('ATTACHED');
  });
});

// ─────────────────────────────────────────
//  Discovery, the public profile and the public API
// ─────────────────────────────────────────

describe("discovery, the profile and the public API carry each product's gallery", () => {
  it('images as url and position (no public id) in order, and coverImageUrl; the space image and cardImageUrl unchanged', async () => {
    const space = await createSpace(org.tenantId, org.admin.id, { imageUrl: 'https://res.cloudinary.com/x/image/upload/v1/space.jpg', imagePublicId: 'p/space', name: `Gallery ${Date.now()}` });
    const service = await createService(space.id, org.admin.id);
    const base = `/api/vendors/${space.id}/services/${service.id}/products`;
    const owner = { vendorSpaceId: space.id, vendorServiceId: service.id };
    const [a, b] = [await productUpload(org, owner), await productUpload(org, owner)];
    const created = await request(app).post(base).set(headersFor(org.admin)).send({ name: 'Shoot', images: [pic(b), pic(a)] });
    expect(created.status).toBe(201);
    const bare = await request(app).post(base).set(headersFor(org.admin)).send({ name: 'No pictures' });
    expect(bare.status).toBe(201);

    const expected = { images: [{ url: b.url, position: 0 }, { url: a.url, position: 1 }], coverImageUrl: b.url };
    const answers = [
      ['profile', await request(app).get(`/api/vendors/discover/${space.id}`).set(headersFor(org.admin)), (body: { data: unknown }) => body.data],
      ['browse', await request(app).get('/api/vendors/browse').query({ q: space.name }).set(headersFor(org.admin)), (body: { data: { id: string }[] }) => body.data.find((s) => s.id === space.id)],
      ['nearby', await request(app).get('/api/vendors/nearby').query({ latitude: -33.9, longitude: 18.4, q: space.name }).set(headersFor(org.admin)), (body: { data: { id: string }[] }) => body.data.find((s) => s.id === space.id)],
      ['public list', await publicGet('/public/v1/vendors', publicKey, { q: space.name }), (body: { data: { id: string }[] }) => body.data.find((s) => s.id === space.id)],
      ['public profile', await publicGet(`/public/v1/vendors/${space.id}`, publicKey), (body: { data: unknown }) => body.data],
    ] as const;
    for (const [label, res, pick] of answers) {
      expect(res.status, `${label} ${JSON.stringify(res.body)}`).toBe(200);
      const found = (pick as (b: unknown) => { imageUrl: string; vendorServices: { products: Record<string, unknown>[] }[] } | undefined)(res.body);
      expect(found, label).toBeDefined();
      expect(found!.imageUrl, label).toBe('https://res.cloudinary.com/x/image/upload/v1/space.jpg');
      const products = found!.vendorServices[0]!.products;
      const shoot = products.find((p) => p['name'] === 'Shoot')!;
      expect(shoot, label).toMatchObject(expected);
      expect(Object.keys(shoot).sort(), label).toEqual(['id', 'name', 'description', 'price', 'currency', 'isAvailable', 'images', 'coverImageUrl'].sort());
      expect(products.find((p) => p['name'] === 'No pictures'), label).toMatchObject({ images: [], coverImageUrl: null });
      expect(JSON.stringify(found), label).not.toContain('publicId');
    }

    // The organisation's and the super admin's reads: the same order, with
    // each picture's publicId (a save sends it back), and cardImageUrl
    // still the space's own.
    const list = await request(app).get('/api/vendors').set(headersFor(org.admin));
    expect(list.body.data.find((s: { id: string }) => s.id === space.id).cardImageUrl).toBe('https://res.cloudinary.com/x/image/upload/v1/space.jpg');
    const admin = await request(app).get(`/api/admin/vendors/${space.id}`).set(headersFor(superAdmin));
    expect(admin.body.data.cardImageUrl).toBe('https://res.cloudinary.com/x/image/upload/v1/space.jpg');
    const adminShoot = admin.body.data.vendorServices[0].products.find((p: { name: string }) => p.name === 'Shoot');
    expect(adminShoot).toMatchObject({ coverImageUrl: b.url, images: [{ url: b.url, publicId: b.publicId, position: 0 }, { url: a.url, publicId: a.publicId, position: 1 }] });
    const adminProducts = await request(app).get(`/api/admin/vendors/${space.id}/services/${service.id}/products`).set(headersFor(superAdmin));
    expect(adminProducts.body.data.find((p: { name: string }) => p.name === 'Shoot')).toMatchObject({ coverImageUrl: b.url });
    const tenantSpace = await request(app).get(`/api/vendors/${space.id}`).set(headersFor(org.admin));
    expect(tenantSpace.body.data.vendorServices[0].products.find((p: { name: string }) => p.name === 'Shoot')).toMatchObject({ coverImageUrl: b.url });
  });
});

// ─────────────────────────────────────────
//  Retention
// ─────────────────────────────────────────

const sweep = async (now: Date) => {
  const state = { lastSweptAt: new Date(now.getTime() - 60_000), resumedAt: new Date(now.getTime() - 60 * DAY_MS) };
  await prisma.storageRetentionState.upsert({ where: STATE, create: { ...STATE, ...state }, update: state });
  return storageRetentionService.sweep(now);
};

describe("retention: an archived product's gallery", () => {
  const productWithGallery = async () => {
    const { base, owner } = await listing();
    const [a, b] = [await productUpload(org, owner), await productUpload(org, owner)];
    const created = await request(app).post(base).set(headersFor(org.admin)).send({ name: 'Archived', images: [pic(a), pic(b)] });
    expect(created.status).toBe(201);
    return { base, owner, id: created.body.data.id as string, a, b };
  };

  it('archiving keeps the gallery (a restore brings it back); after 30 days every picture is retired and the rows go', async () => {
    const { base, id, a, b } = await productWithGallery();
    const archived = await request(app).delete(`${base}/${id}`).set(headersFor(org.admin));
    expect(archived.status).toBe(200);
    expect(await rowsOf(id)).toHaveLength(2);
    expect((await storedFile(a.publicId)).status).toBe('ATTACHED');

    const archivedAt = (await prisma.product.findUniqueOrThrow({ where: { id } })).archivedAt!;
    const at29 = await sweep(new Date(archivedAt.getTime() + 29 * DAY_MS));
    expect(at29.vendorImagePurges.map((p) => p.id)).not.toContain(id);
    expect(await rowsOf(id)).toHaveLength(2);

    const at31 = await sweep(new Date(archivedAt.getTime() + 31 * DAY_MS));
    expect(at31.vendorImagePurges).toContainEqual({ owner: 'PRODUCT', id, requestedCount: 2 });
    expect(await rowsOf(id)).toEqual([]);
    await retired(a.publicId);
    await retired(b.publicId);
    expect((await prisma.product.findUniqueOrThrow({ where: { id } })).isArchived).toBe(true);
  });

  it("an archived space's products' galleries go with it after 30 days", async () => {
    const space = await createSpace(org.tenantId, org.admin.id);
    const service = await createService(space.id, org.admin.id);
    const owner = { vendorSpaceId: space.id, vendorServiceId: service.id };
    const u = await productUpload(org, owner);
    const created = await request(app).post(`/api/vendors/${space.id}/services/${service.id}/products`).set(headersFor(org.admin)).send({ name: 'Under a space', images: [pic(u)] });
    expect(created.status).toBe(201);
    const archivedAt = new Date(Date.now() - 31 * DAY_MS);
    await prisma.vendorSpace.update({ where: { id: space.id }, data: { isArchived: true, archivedAt } });

    const result = await sweep(new Date());
    expect(result.vendorImagePurges).toContainEqual({ owner: 'SPACE', id: space.id, requestedCount: 1 });
    expect(await rowsOf(created.body.data.id)).toEqual([]);
    await retired(u.publicId);
  });
});
