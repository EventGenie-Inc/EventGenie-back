import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, vi } from 'vitest';
import request from 'supertest';

// ─────────────────────────────────────────
//  VENDOR FIX ROUND, STEPS 1, 3 AND 5: vendor images.
//
//  Signing (POST /api/uploads/signature): a vendor never reaches an event's
//  uploads (cover, Memory Hub, invitation design, feedback logo); vendors
//  and tenant admins sign only for spaces in their own organisation, a
//  vendor only for spaces they are a member of (404 otherwise); refused
//  with `vendors` off (422) and on a plan without the marketplace (403).
//
//  Saving (create/update a space, service or product): every new image
//  through storedFileService.acceptUpload, so only this organisation's
//  vendor file, of this kind, signed for this space (and service), counts;
//  removed images are requested for deletion.
//
//  Cloudinary is the fake; the "upload" after a signature is fakeCloudinary.put.
// ─────────────────────────────────────────

import app from '../../src/app.js';
import { createActor, createEventWithDay, headersFor, installFirebaseMock, prisma, type Actor } from '../helpers/team.js';
import { saveTierConfigs, writeTierConfig } from '../helpers/tier-config.js';
import { fakeCloudinary } from '../helpers/fake-cloudinary.js';
import { signedUpload, storedFile } from '../helpers/storage.js';
import { requireCloudinaryConfig } from '../../src/shared/cloudinary/cloudinary.client.js';
import { VENDOR_MEDIA_MAX_BYTES } from '../../src/modules/upload/upload-constants.js';
import { createService, createSpace, createVendor, createVendorOrg, deleteVendorOrgs, OTHER_PLAN_NAMES, type VendorOrg } from './helpers.js';

vi.setConfig({ testTimeout: 60_000 });

const tenantIds: string[] = [];
const extraUserIds: string[] = [];
let orgA: VendorOrg;
let orgB: VendorOrg;
let superAdmin: Actor;
let restoreTiers: () => Promise<void> = async () => undefined;

beforeAll(async () => {
  restoreTiers = await saveTierConfigs(['ELEVATE']);
  await writeTierConfig('ELEVATE', { vendorMarketplace: true, maxVendorSpaces: null });
  orgA = await createVendorOrg(tenantIds);
  orgB = await createVendorOrg(tenantIds);
  superAdmin = await createActor('SUPER_ADMIN', null);
  extraUserIds.push(superAdmin.id);
}, 60_000);

beforeEach(() => installFirebaseMock());

afterEach(() => {
  vi.unstubAllEnvs();
});

afterAll(async () => {
  await deleteVendorOrgs(tenantIds.splice(0), extraUserIds);
  await restoreTiers();
}, 120_000);

const sign = (actor: Actor, body: Record<string, unknown>) =>
  request(app).post('/api/uploads/signature').set(headersFor(actor)).send(body);

const filesBy = (userId: string) => prisma.storedFile.count({ where: { uploadedByUserId: userId } });

// A signature from the route, then the browser's upload into the fake.
const uploadThroughRoute = async (actor: Actor, body: Record<string, unknown>, bytes = 1000) => {
  const res = await sign(actor, body);
  expect(res.status).toBe(200);
  const { folder, publicId: name } = res.body.data as { folder: string; publicId: string };
  const publicId = `${folder}/${name}`;
  fakeCloudinary.put(publicId, { bytes, resourceType: 'image', format: 'jpg' });
  const { cloudName } = requireCloudinaryConfig();
  return { publicId, url: `https://res.cloudinary.com/${cloudName}/image/upload/v1700000000/${publicId}.jpg`, folder };
};

// A record's one image (Ticket 16, Round 4), as a save sends it.
const image = (upload: { publicId: string; url: string }) => ({ imageUrl: upload.url, imagePublicId: upload.publicId });

// ─────────────────────────────────────────
//  Signing: a vendor never reaches an event's uploads
// ─────────────────────────────────────────

describe("a vendor can't sign an event's uploads", () => {
  it("refuses an existing event's cover, a new event's cover, and Memory Hub photos and videos, writing no file", async () => {
    const space = await createSpace(orgA.tenantId, orgA.admin.id);
    const vendor = await createVendor(orgA.tenantId, [space.id], orgA.admin.id);
    const { event } = await createEventWithDay(orgA.tenantId, orgA.admin.id);

    for (const body of [
      { purpose: 'EVENT_COVER', eventId: event.id },
      { purpose: 'EVENT_COVER' },
      { purpose: 'MEMORY_ITEM', eventId: event.id, mediaType: 'IMAGE' },
      { purpose: 'MEMORY_ITEM', eventId: event.id, mediaType: 'VIDEO' },
    ]) {
      const res = await sign(vendor, body);
      expect(res.status, JSON.stringify(body)).toBe(403);
    }
    expect(await filesBy(vendor.id)).toBe(0);
  });

  it("refuses an event's invitation design and feedback logo uploads", async () => {
    const space = await createSpace(orgA.tenantId, orgA.admin.id);
    const vendor = await createVendor(orgA.tenantId, [space.id], orgA.admin.id);
    const { event } = await createEventWithDay(orgA.tenantId, orgA.admin.id);

    const design = await request(app).post(`/api/events/${event.id}/invitation-design/upload-signature`).set(headersFor(vendor)).send({});
    const logo = await request(app).post(`/api/events/${event.id}/feedback/logo-signature`).set(headersFor(vendor)).send({});
    expect(design.status).toBe(403);
    expect(logo.status).toBe(403);
    expect(await filesBy(vendor.id)).toBe(0);
  });

  it("refuses an event admin a vendor image (a vendor space isn't theirs to manage)", async () => {
    const space = await createSpace(orgA.tenantId, orgA.admin.id);
    const eventAdmin = await createActor('EVENT_ADMIN', orgA.tenantId);
    const res = await sign(eventAdmin, { purpose: 'VENDOR_SPACE', vendorSpaceId: space.id });
    expect(res.status).toBe(403);
    expect(await filesBy(eventAdmin.id)).toBe(0);
  });
});

// ─────────────────────────────────────────
//  Signing: only their own space, in their own organisation
// ─────────────────────────────────────────

describe('a vendor image is signed only for a space the caller manages', () => {
  it("signs a member vendor's own space into the space's listing folder", async () => {
    const space = await createSpace(orgA.tenantId, orgA.admin.id);
    const vendor = await createVendor(orgA.tenantId, [space.id], orgA.admin.id);

    const res = await sign(vendor, { purpose: 'VENDOR_SPACE', vendorSpaceId: space.id });
    expect(res.status).toBe(200);
    expect(res.body.data.folder).toMatch(new RegExp(`/t/${orgA.tenantId}/v/${space.id}/listing$`));
    const file = await storedFile(`${res.body.data.folder}/${res.body.data.publicId}`);
    expect(file).toMatchObject({ kind: 'VENDOR_SPACE', tenantId: orgA.tenantId, eventId: null, vendorSpaceId: space.id, status: 'SIGNED' });
  });

  it("refuses another organisation's space (404), to a vendor and to a tenant admin, writing no file", async () => {
    const foreign = await createSpace(orgB.tenantId, orgB.admin.id);
    const ownSpace = await createSpace(orgA.tenantId, orgA.admin.id);
    const vendor = await createVendor(orgA.tenantId, [ownSpace.id], orgA.admin.id);
    // Even a member of it: the space must also be in the vendor's own organisation.
    await prisma.vendorSpaceUser.create({ data: { vendorSpaceId: foreign.id, userId: vendor.id, createdBy: orgB.admin.id } });

    for (const actor of [vendor, orgA.admin]) {
      for (const purpose of ['VENDOR_SPACE', 'VENDOR_SERVICE']) {
        const res = await sign(actor, { purpose, vendorSpaceId: foreign.id });
        expect(res.status, `${actor.role} ${purpose}`).toBe(404);
      }
    }
    expect(await filesBy(vendor.id)).toBe(0);
    expect(await prisma.storedFile.count({ where: { vendorSpaceId: foreign.id } })).toBe(0);
  });

  it("refuses a vendor a space of their organisation they aren't a member of (404)", async () => {
    const ownSpace = await createSpace(orgA.tenantId, orgA.admin.id);
    const otherSpace = await createSpace(orgA.tenantId, orgA.admin.id);
    const vendor = await createVendor(orgA.tenantId, [ownSpace.id], orgA.admin.id);
    const res = await sign(vendor, { purpose: 'VENDOR_SPACE', vendorSpaceId: otherSpace.id });
    expect(res.status).toBe(404);
    expect(await filesBy(vendor.id)).toBe(0);
  });

  it("refuses a vendor a new space's listing image (only a tenant admin creates a space)", async () => {
    const space = await createSpace(orgA.tenantId, orgA.admin.id);
    const vendor = await createVendor(orgA.tenantId, [space.id], orgA.admin.id);
    const res = await sign(vendor, { purpose: 'VENDOR_SPACE', tenantId: orgB.tenantId });
    expect(res.status).toBe(403);
    expect(await filesBy(vendor.id)).toBe(0);
  });

  it("signs a tenant admin's new listing into their own organisation, whatever tenantId the body names", async () => {
    const res = await sign(orgA.admin, { purpose: 'VENDOR_SPACE', tenantId: orgB.tenantId });
    expect(res.status).toBe(200);
    expect(res.body.data.folder).toMatch(new RegExp(`/t/${orgA.tenantId}/vendor-listing$`));
  });

  it("refuses a service's image for a service of another space (404)", async () => {
    const space = await createSpace(orgA.tenantId, orgA.admin.id);
    const other = await createSpace(orgA.tenantId, orgA.admin.id);
    const otherService = await createService(other.id, orgA.admin.id);
    const res = await sign(orgA.admin, { purpose: 'VENDOR_SERVICE', vendorSpaceId: space.id, vendorServiceId: otherService.id });
    expect(res.status).toBe(404);
  });
});

// ─────────────────────────────────────────
//  Signing: the flag and the plan (step 5)
// ─────────────────────────────────────────

describe('vendor image signing: the vendors flag and the plan', () => {
  it('refuses with vendors switched off (422 VENDOR_UPLOADS_UNAVAILABLE), a super admin still signs', async () => {
    const space = await createSpace(orgA.tenantId, orgA.admin.id);
    const vendor = await createVendor(orgA.tenantId, [space.id], orgA.admin.id);
    vi.stubEnv('FEATURES_DISABLED', 'vendors');

    for (const actor of [vendor, orgA.admin]) {
      const res = await sign(actor, { purpose: 'VENDOR_SPACE', vendorSpaceId: space.id });
      expect(res.status, actor.role).toBe(422);
      expect(res.body.code).toBe('VENDOR_UPLOADS_UNAVAILABLE');
    }
    expect(await filesBy(vendor.id)).toBe(0);
    expect((await sign(superAdmin, { purpose: 'VENDOR_SPACE', vendorSpaceId: space.id })).status).toBe(200);
  });

  it("refuses on a plan without the vendor marketplace (403), naming only the organisation's own plan", async () => {
    const space = await createSpace(orgA.tenantId, orgA.admin.id);
    const vendor = await createVendor(orgA.tenantId, [space.id], orgA.admin.id);
    await writeTierConfig('ELEVATE', { vendorMarketplace: false, maxVendorSpaces: null });
    try {
      const res = await sign(vendor, { purpose: 'VENDOR_SPACE', vendorSpaceId: space.id });
      expect(res.status).toBe(403);
      expect(res.body.message).toBe(
        "The Elevate plan doesn't include the vendor marketplace. Upgrade your plan to add images to a vendor listing."
      );
      expect(res.body.message.replace('The Elevate plan', '')).not.toMatch(OTHER_PLAN_NAMES);
      expect(await filesBy(vendor.id)).toBe(0);
    } finally {
      await writeTierConfig('ELEVATE', { vendorMarketplace: true, maxVendorSpaces: null });
    }
  });
});

// ─────────────────────────────────────────
//  Saving: only uploads signed for this listing (step 3)
// ─────────────────────────────────────────

describe('saving vendor images', () => {
  it("attaches a member vendor's upload to their space; dropping it later requests its deletion", async () => {
    const space = await createSpace(orgA.tenantId, orgA.admin.id);
    const vendor = await createVendor(orgA.tenantId, [space.id], orgA.admin.id);
    const upload = await uploadThroughRoute(vendor, { purpose: 'VENDOR_SPACE', vendorSpaceId: space.id });

    const saved = await request(app).put(`/api/vendors/${space.id}`).set(headersFor(vendor)).send(image(upload));
    expect(saved.status).toBe(200);
    expect(await prisma.vendorSpace.findUniqueOrThrow({ where: { id: space.id } })).toMatchObject(image(upload));
    expect(await storedFile(upload.publicId)).toMatchObject({ status: 'ATTACHED', vendorSpaceId: space.id });

    // Sent back unchanged with a name change: kept, not checked again.
    const renamed = await request(app).put(`/api/vendors/${space.id}`).set(headersFor(vendor)).send({ name: 'Renamed', ...image(upload) });
    expect(renamed.status).toBe(200);
    expect((await storedFile(upload.publicId)).status).toBe('ATTACHED');

    const dropped = await request(app).put(`/api/vendors/${space.id}`).set(headersFor(vendor)).send({ imageUrl: null, imagePublicId: null });
    expect(dropped.status).toBe(200);
    expect(await prisma.vendorSpace.findUniqueOrThrow({ where: { id: space.id } })).toMatchObject({ imageUrl: null, imagePublicId: null });
    const file = await storedFile(upload.publicId);
    expect(file.deleteRequestedAt).not.toBeNull();
    expect(['DELETE_REQUESTED', 'DELETED']).toContain(file.status);
  });

  it("refuses an event cover of the same organisation as a listing image (wrong kind)", async () => {
    const space = await createSpace(orgA.tenantId, orgA.admin.id);
    const cover = await signedUpload({ kind: 'COVER', tenantId: orgA.tenantId, eventId: null, uploadedBy: { userId: orgA.admin.id } });

    const res = await request(app).put(`/api/vendors/${space.id}`).set(headersFor(orgA.admin)).send(image(cover));
    expect(res.status).toBe(422);
    expect(res.body.code).toBe('UPLOAD_NOT_FOUND');
    expect((await storedFile(cover.publicId)).status).toBe('SIGNED'); // untouched
    expect((await prisma.vendorSpace.findUniqueOrThrow({ where: { id: space.id } })).imagePublicId).toBeNull();
  });

  it("refuses another organisation's vendor image, and one signed for another space of the same organisation", async () => {
    const space = await createSpace(orgA.tenantId, orgA.admin.id);
    const sibling = await createSpace(orgA.tenantId, orgA.admin.id);
    const foreignSpace = await createSpace(orgB.tenantId, orgB.admin.id);
    const foreign = await signedUpload({ kind: 'VENDOR_SPACE', tenantId: orgB.tenantId, eventId: null, vendorSpaceId: foreignSpace.id, uploadedBy: { userId: orgB.admin.id } });
    const siblings = await signedUpload({ kind: 'VENDOR_SPACE', tenantId: orgA.tenantId, eventId: null, vendorSpaceId: sibling.id, uploadedBy: { userId: orgA.admin.id } });

    for (const upload of [foreign, siblings]) {
      const res = await request(app).put(`/api/vendors/${space.id}`).set(headersFor(orgA.admin)).send(image(upload));
      expect(res.status).toBe(422);
      expect(res.body.code).toBe('UPLOAD_NOT_FOUND');
      expect((await storedFile(upload.publicId)).status).toBe('SIGNED'); // untouched
    }
  });

  it('refuses a link that is not the upload\'s own, measuring nothing (VENDOR_MEDIA_INVALID)', async () => {
    const space = await createSpace(orgA.tenantId, orgA.admin.id);
    const upload = await uploadThroughRoute(orgA.admin, { purpose: 'VENDOR_SPACE', vendorSpaceId: space.id });
    const res = await request(app)
      .put(`/api/vendors/${space.id}`)
      .set(headersFor(orgA.admin))
      .send({ imageUrl: 'https://example.com/elsewhere.jpg', imagePublicId: upload.publicId });
    expect(res.status).toBe(422);
    expect(res.body.code).toBe('VENDOR_MEDIA_INVALID');
    expect((await storedFile(upload.publicId)).status).toBe('SIGNED');
  });


  it('refuses an image over 5MB by its measured size, and requests its deletion (VENDOR_MEDIA_TOO_LARGE)', async () => {
    const space = await createSpace(orgA.tenantId, orgA.admin.id);
    const upload = await uploadThroughRoute(orgA.admin, { purpose: 'VENDOR_SPACE', vendorSpaceId: space.id }, VENDOR_MEDIA_MAX_BYTES + 1);
    const res = await request(app).put(`/api/vendors/${space.id}`).set(headersFor(orgA.admin)).send(image(upload));
    expect(res.status).toBe(422);
    expect(res.body.code).toBe('VENDOR_MEDIA_TOO_LARGE');
    expect((await storedFile(upload.publicId)).deleteRequestedAt).not.toBeNull();
  });

  it("creates a space with a new listing's images, tying them to the new space", async () => {
    const upload = await uploadThroughRoute(orgA.admin, { purpose: 'VENDOR_SPACE' });
    const res = await request(app)
      .post('/api/vendors')
      .set(headersFor(orgA.admin))
      .send({ name: 'New Vendor', email: 'new-vendor@test.invalid', latitude: -33.9, longitude: 18.4, ...image(upload) });
    expect(res.status).toBe(201);
    expect(await storedFile(upload.publicId)).toMatchObject({ status: 'ATTACHED', vendorSpaceId: res.body.data.id, tenantId: orgA.tenantId });
  });

  it("creates a product with images signed for its service, and refuses one signed for another service", async () => {
    const space = await createSpace(orgA.tenantId, orgA.admin.id);
    const service = await createService(space.id, orgA.admin.id);
    const otherService = await createService(space.id, orgA.admin.id);
    const vendor = await createVendor(orgA.tenantId, [space.id], orgA.admin.id);
    const mine = await uploadThroughRoute(vendor, { purpose: 'VENDOR_PRODUCT', vendorSpaceId: space.id, vendorServiceId: service.id });
    const others = await uploadThroughRoute(vendor, { purpose: 'VENDOR_PRODUCT', vendorSpaceId: space.id, vendorServiceId: otherService.id });
    const path = `/api/vendors/${space.id}/services/${service.id}/products`;

    const refused = await request(app).post(path).set(headersFor(vendor)).send({ name: 'Cake', ...image(others) });
    expect(refused.status).toBe(422);
    expect(refused.body.code).toBe('UPLOAD_NOT_FOUND');

    const created = await request(app).post(path).set(headersFor(vendor)).send({ name: 'Cake', ...image(mine) });
    expect(created.status).toBe(201);
    expect(await storedFile(mine.publicId)).toMatchObject({ status: 'ATTACHED', vendorServiceId: service.id, productId: created.body.data.id });
  });
});

// ─────────────────────────────────────────
//  TICKET 16, ROUND 4: ONE IMAGE per space, service and product, in
//  imageUrl and imagePublicId (as an event's cover). Setting, replacing and
//  removing it; the replaced or removed file retired through the stored-file
//  path; the old lists refused; never in a response; the website in every
//  tenant and super admin response.
// ─────────────────────────────────────────

// Signed through the service (the route's rate limit is the signing tests').
const vendorUpload = (
  actor: Actor,
  kind: 'VENDOR_SPACE' | 'VENDOR_SERVICE' | 'VENDOR_PRODUCT',
  owner: { vendorSpaceId: string; vendorServiceId?: string; productId?: string }
) => signedUpload({ kind, tenantId: orgA.tenantId, eventId: null, ...owner, uploadedBy: { userId: actor.id } });

const retired = async (publicId: string) => {
  const file = await storedFile(publicId);
  expect(file.deleteRequestedAt, publicId).not.toBeNull();
  expect(['DELETE_REQUESTED', 'DELETED']).toContain(file.status);
};

describe('one image per space, service and product (Ticket 16, Round 4)', () => {
  it("a space: set, replaced (the old file retired, the new one attached), then removed (retired too)", async () => {
    const space = await createSpace(orgA.tenantId, orgA.admin.id);
    const first = await vendorUpload(orgA.admin, 'VENDOR_SPACE', { vendorSpaceId: space.id });
    const second = await vendorUpload(orgA.admin, 'VENDOR_SPACE', { vendorSpaceId: space.id });
    const put = (body: Record<string, unknown>) => request(app).put(`/api/vendors/${space.id}`).set(headersFor(orgA.admin)).send(body);

    const set = await put(image(first));
    expect(set.status, JSON.stringify(set.body)).toBe(200);
    expect(set.body.data).toMatchObject(image(first));
    expect((await storedFile(first.publicId)).status).toBe('ATTACHED');

    const replaced = await put(image(second));
    expect(replaced.status).toBe(200);
    expect(replaced.body.data).toMatchObject(image(second));
    expect(await prisma.vendorSpace.findUniqueOrThrow({ where: { id: space.id } })).toMatchObject(image(second));
    await retired(first.publicId);
    expect(await storedFile(second.publicId)).toMatchObject({ status: 'ATTACHED', vendorSpaceId: space.id });

    const removed = await put({ imageUrl: null, imagePublicId: null });
    expect(removed.status).toBe(200);
    expect(removed.body.data).toMatchObject({ imageUrl: null, imagePublicId: null });
    await retired(second.publicId);
  });

  it('a service: created with its image, replaced and removed, each old file retired', async () => {
    const space = await createSpace(orgA.tenantId, orgA.admin.id);
    const vendor = await createVendor(orgA.tenantId, [space.id], orgA.admin.id);
    const first = await vendorUpload(vendor, 'VENDOR_SERVICE', { vendorSpaceId: space.id });
    const created = await request(app).post(`/api/vendors/${space.id}/services`).set(headersFor(vendor)).send({ name: 'Cakes', category: 'CATERING', ...image(first) });
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    expect(created.body.data).toMatchObject(image(first));
    const id = created.body.data.id as string;
    expect(await storedFile(first.publicId)).toMatchObject({ status: 'ATTACHED', vendorServiceId: id });

    const second = await vendorUpload(vendor, 'VENDOR_SERVICE', { vendorSpaceId: space.id, vendorServiceId: id });
    const replaced = await request(app).put(`/api/vendors/${space.id}/services/${id}`).set(headersFor(vendor)).send(image(second));
    expect(replaced.status, JSON.stringify(replaced.body)).toBe(200);
    expect(await prisma.vendorService.findUniqueOrThrow({ where: { id } })).toMatchObject(image(second));
    await retired(first.publicId);

    const removed = await request(app).put(`/api/vendors/${space.id}/services/${id}`).set(headersFor(vendor)).send({ imageUrl: null, imagePublicId: null });
    expect(removed.status).toBe(200);
    expect(await prisma.vendorService.findUniqueOrThrow({ where: { id } })).toMatchObject({ imageUrl: null, imagePublicId: null });
    await retired(second.publicId);
  });

  it('a product: created with its image, replaced and removed, each old file retired', async () => {
    const space = await createSpace(orgA.tenantId, orgA.admin.id);
    const service = await createService(space.id, orgA.admin.id);
    const base = `/api/vendors/${space.id}/services/${service.id}/products`;
    const first = await vendorUpload(orgA.admin, 'VENDOR_PRODUCT', { vendorSpaceId: space.id, vendorServiceId: service.id });
    const created = await request(app).post(base).set(headersFor(orgA.admin)).send({ name: 'Cake', ...image(first) });
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    const id = created.body.data.id as string;
    expect(await prisma.product.findUniqueOrThrow({ where: { id } })).toMatchObject(image(first));

    const second = await vendorUpload(orgA.admin, 'VENDOR_PRODUCT', { vendorSpaceId: space.id, vendorServiceId: service.id, productId: id });
    const replaced = await request(app).put(`${base}/${id}`).set(headersFor(orgA.admin)).send(image(second));
    expect(replaced.status, JSON.stringify(replaced.body)).toBe(200);
    expect(replaced.body.data).toMatchObject(image(second));
    await retired(first.publicId);
    expect((await storedFile(second.publicId)).status).toBe('ATTACHED');

    const removed = await request(app).put(`${base}/${id}`).set(headersFor(orgA.admin)).send({ imageUrl: null, imagePublicId: null });
    expect(removed.status).toBe(200);
    expect(await prisma.product.findUniqueOrThrow({ where: { id } })).toMatchObject({ imageUrl: null, imagePublicId: null });
    await retired(second.publicId);
  });

  it('refuses the old lists and half an image (422 VENDOR_MEDIA_INVALID), changing nothing', async () => {
    const space = await createSpace(orgA.tenantId, orgA.admin.id);
    const kept = await vendorUpload(orgA.admin, 'VENDOR_SPACE', { vendorSpaceId: space.id });
    expect((await request(app).put(`/api/vendors/${space.id}`).set(headersFor(orgA.admin)).send(image(kept))).status).toBe(200);
    const upload = await vendorUpload(orgA.admin, 'VENDOR_SPACE', { vendorSpaceId: space.id });

    for (const body of [
      { imageUrls: [upload.url], imagePublicIds: [upload.publicId] },
      { imageUrls: [], imagePublicIds: [] },
      { ...image(upload), imagePublicIds: [upload.publicId] },
      { imageUrl: upload.url },
      { imagePublicId: upload.publicId },
      { imageUrl: null, imagePublicId: upload.publicId },
      { imageUrl: upload.url, imagePublicId: null },
    ]) {
      const res = await request(app).put(`/api/vendors/${space.id}`).set(headersFor(orgA.admin)).send({ name: 'Never saved', ...body });
      expect(res.status, JSON.stringify(body)).toBe(422);
      expect(res.body.code).toBe('VENDOR_MEDIA_INVALID');
    }
    expect(await prisma.vendorSpace.findUniqueOrThrow({ where: { id: space.id } })).toMatchObject({ ...image(kept), name: space.name });
    expect((await storedFile(upload.publicId)).status).toBe('SIGNED'); // never accepted
    expect((await storedFile(kept.publicId)).status).toBe('ATTACHED');
  });

  it('no tenant or super admin response carries the old lists; each space response has its website', async () => {
    const space = await createSpace(orgA.tenantId, orgA.admin.id, {
      imageUrl: 'https://res.cloudinary.com/x/image/upload/v1/one.jpg',
      imagePublicId: 'p/one',
      oldImageLists: { imageUrls: ['https://res.cloudinary.com/x/image/upload/v1/old.jpg'], imagePublicIds: ['p/old'] },
    });
    await prisma.vendorSpace.update({ where: { id: space.id }, data: { website: 'https://cakes.example.test' } });
    const service = await prisma.vendorService.create({
      data: { vendorSpaceId: space.id, name: 'Cakes', category: 'CATERING', imageUrl: 'https://res.cloudinary.com/x/image/upload/v1/s.jpg', imageUrls: ['old'], imagePublicIds: ['old'], createdBy: orgA.admin.id, updatedBy: orgA.admin.id },
    });
    const product = await prisma.product.create({
      data: { vendorServiceId: service.id, name: 'Cake', imageUrl: 'https://res.cloudinary.com/x/image/upload/v1/p.jpg', imageUrls: ['old'], imagePublicIds: ['old'], createdBy: orgA.admin.id, updatedBy: orgA.admin.id },
    });
    const vendor = await createVendor(orgA.tenantId, [space.id], orgA.admin.id);
    const svc = `/api/vendors/${space.id}/services`;
    const prd = `${svc}/${service.id}/products`;

    const calls: [Actor, 'get' | 'put', string, boolean][] = [
      // [who, method, path, is a space response (has its website)]
      [orgA.admin, 'get', '/api/vendors', true],
      [orgA.admin, 'get', '/api/vendors?state=ALL', true],
      [orgA.admin, 'get', `/api/vendors/${space.id}`, true],
      [orgA.admin, 'put', `/api/vendors/${space.id}`, true],
      [vendor, 'get', '/api/vendors/mine', true],
      [vendor, 'get', `/api/vendors/${space.id}`, true],
      [orgA.admin, 'get', svc, false],
      [orgA.admin, 'get', `${svc}/${service.id}`, false],
      [orgA.admin, 'put', `${svc}/${service.id}`, false],
      [orgA.admin, 'get', prd, false],
      [orgA.admin, 'get', `${prd}/${product.id}`, false],
      [orgA.admin, 'put', `${prd}/${product.id}`, false],
      [superAdmin, 'get', `/api/admin/vendors?tenantId=${orgA.tenantId}`, true],
      [superAdmin, 'get', `/api/admin/vendors/${space.id}`, true],
      [superAdmin, 'get', `/api/admin/vendors/${space.id}/services`, false],
      [superAdmin, 'get', `/api/admin/vendors/${space.id}/services/${service.id}/products`, false],
    ];
    for (const [actor, method, path, isSpace] of calls) {
      const res = method === 'get'
        ? await request(app).get(path).set(headersFor(actor))
        : await request(app).put(path).set(headersFor(actor)).send({ description: 'Edited' });
      expect(res.status, `${method} ${path} ${JSON.stringify(res.body)}`).toBe(200);
      const text = JSON.stringify(res.body.data);
      expect(text, path).not.toContain('"imageUrls"');
      expect(text, path).not.toContain('"imagePublicIds"');
      expect(text, path).not.toContain('old.jpg');
      // The single field (the super admin list: as its card's picture).
      expect(text, path).toMatch(/"(imageUrl|cardImageUrl)":"https:/);
      if (isSpace) expect(text, path).toContain('"website":"https://cakes.example.test"');
    }
  });
});
