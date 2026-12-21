import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, vi } from 'vitest';
import request from 'supertest';

// ─────────────────────────────────────────
//  VENDOR FIX ROUND, STEP 3: archiving and the 30 days.
//
//  Archiving a space, service or product records archivedAt and requests
//  its unsaved uploads at once; its saved images stay. The storage
//  retention sweep (rule 6) deletes an archived owner's images 30 days
//  after archivedAt: not at 29 days, and never once it is restored.
//
//  Each sweep runs over the whole test database, so assertions look at
//  this file's own records only. The sweep is told it has been running all
//  along (as tests/storage-retention does), so the resume floor never holds
//  a deletion back.
// ─────────────────────────────────────────

import app from '../../src/app.js';
import { createActor, headersFor, installFirebaseMock, prisma, type Actor } from '../helpers/team.js';
import { saveTierConfigs, writeTierConfig } from '../helpers/tier-config.js';
import { signedUpload, storedFile } from '../helpers/storage.js';
import { storageRetentionService } from '../../src/modules/storage-retention/storage-retention.service.js';
import { createService, createSpace, createVendor, createVendorOrg, deleteVendorOrgs, type VendorOrg } from './helpers.js';

vi.setConfig({ testTimeout: 60_000 });

const DAY_MS = 24 * 60 * 60 * 1000;
const MINUTE = 60_000;
const tenantIds: string[] = [];
const extraUserIds: string[] = [];
let org: VendorOrg;
let superAdmin: Actor;
let restoreTiers: () => Promise<void> = async () => undefined;
let savedState: Awaited<ReturnType<typeof prisma.storageRetentionState.findUnique>> = null;

const STATE = { id: 'singleton' };
const sweep = async (now: Date) => {
  const state = { lastSweptAt: new Date(now.getTime() - MINUTE), resumedAt: new Date(now.getTime() - 60 * DAY_MS) };
  await prisma.storageRetentionState.upsert({ where: STATE, create: { ...STATE, ...state }, update: state });
  return storageRetentionService.sweep(now);
};

beforeAll(async () => {
  restoreTiers = await saveTierConfigs(['ELEVATE']);
  await writeTierConfig('ELEVATE', { vendorMarketplace: true, maxVendorSpaces: null });
  savedState = await prisma.storageRetentionState.findUnique({ where: STATE });
  org = await createVendorOrg(tenantIds);
  superAdmin = await createActor('SUPER_ADMIN', null);
  extraUserIds.push(superAdmin.id);
}, 60_000);

beforeEach(() => installFirebaseMock());
afterEach(() => vi.unstubAllEnvs());

afterAll(async () => {
  // The sweep's record, put back as found.
  if (savedState) await prisma.storageRetentionState.update({ where: STATE, data: savedState });
  else await prisma.storageRetentionState.deleteMany({ where: STATE });
  await deleteVendorOrgs(tenantIds.splice(0), extraUserIds);
  await restoreTiers();
}, 120_000);

// A space with one saved listing image, as a save leaves it.
const spaceWithImage = async (opts: { archivedAt?: Date } = {}) => {
  const space = await createSpace(org.tenantId, org.admin.id);
  const upload = await signedUpload({ kind: 'VENDOR_SPACE', tenantId: org.tenantId, eventId: null, vendorSpaceId: space.id, uploadedBy: { userId: org.admin.id } });
  await prisma.storedFile.update({ where: { id: upload.fileId }, data: { status: 'ATTACHED', uploadedAt: new Date(), attachedAt: new Date() } });
  const updated = await prisma.vendorSpace.update({
    where: { id: space.id },
    data: {
      imageUrls: [upload.url],
      imagePublicIds: [upload.publicId],
      ...(opts.archivedAt && { isArchived: true, archivedAt: opts.archivedAt }),
    },
  });
  return { space: updated, upload };
};

describe('archiving records archivedAt', () => {
  it("archives a space with archivedAt, requests its unsaved uploads now and keeps its saved images", async () => {
    const { space, upload: saved } = await spaceWithImage();
    const unsaved = await signedUpload({ kind: 'VENDOR_SPACE', tenantId: org.tenantId, eventId: null, vendorSpaceId: space.id, uploadedBy: { userId: org.admin.id } });

    const before = Date.now();
    const res = await request(app).delete(`/api/vendors/${space.id}`).set(headersFor(org.admin));
    expect(res.status).toBe(200);

    const row = await prisma.vendorSpace.findUniqueOrThrow({ where: { id: space.id } });
    expect(row.isArchived).toBe(true);
    expect(row.archivedAt).not.toBeNull();
    expect(row.archivedAt!.getTime()).toBeGreaterThanOrEqual(before - 1000);
    expect(row.imagePublicIds).toEqual([saved.publicId]);
    expect((await storedFile(saved.publicId)).status).toBe('ATTACHED');
    expect((await storedFile(unsaved.publicId)).deleteRequestedAt).not.toBeNull();
  });

  it('archives a service and a product with archivedAt', async () => {
    const space = await createSpace(org.tenantId, org.admin.id);
    const service = await createService(space.id, org.admin.id);
    const product = await prisma.product.create({ data: { vendorServiceId: service.id, name: 'Cake', imageUrls: [], createdBy: org.admin.id, updatedBy: org.admin.id } });
    const vendor = await createVendor(org.tenantId, [space.id], org.admin.id);

    const p = await request(app).delete(`/api/vendors/${space.id}/services/${service.id}/products/${product.id}`).set(headersFor(vendor));
    const s = await request(app).delete(`/api/vendors/${space.id}/services/${service.id}`).set(headersFor(vendor));
    expect(p.status).toBe(200);
    expect(s.status).toBe(200);
    expect((await prisma.product.findUniqueOrThrow({ where: { id: product.id } })).archivedAt).not.toBeNull();
    expect((await prisma.vendorService.findUniqueOrThrow({ where: { id: service.id } })).archivedAt).not.toBeNull();
  });
});

describe('storage retention, rule 6: archived vendor images 30 days after archiving', () => {
  it('deletes them at 31 days: the listing emptied, the file requested, the purge reported', async () => {
    const now = new Date();
    const { space, upload } = await spaceWithImage({ archivedAt: new Date(now.getTime() - 31 * DAY_MS) });

    const result = await sweep(now);
    expect(result.vendorImagePurges).toContainEqual({ owner: 'SPACE', id: space.id, requestedCount: 1 });
    const row = await prisma.vendorSpace.findUniqueOrThrow({ where: { id: space.id } });
    expect(row.imageUrls).toEqual([]);
    expect(row.imagePublicIds).toEqual([]);
    expect(row.isArchived).toBe(true);
    expect((await storedFile(upload.publicId)).deleteRequestedAt).not.toBeNull();
  });

  it('keeps them at 29 days', async () => {
    const now = new Date();
    const { space, upload } = await spaceWithImage({ archivedAt: new Date(now.getTime() - 29 * DAY_MS) });

    const result = await sweep(now);
    expect(result.vendorImagePurges.map((p) => p.id)).not.toContain(space.id);
    expect((await prisma.vendorSpace.findUniqueOrThrow({ where: { id: space.id } })).imagePublicIds).toEqual([upload.publicId]);
    expect((await storedFile(upload.publicId)).status).toBe('ATTACHED');
  });

  it('keeps a space restored before its 30 days, even when the sweep runs after them', async () => {
    const now = new Date();
    const { space, upload } = await spaceWithImage({ archivedAt: new Date(now.getTime() - 20 * DAY_MS) });

    const restored = await request(app).post(`/api/admin/vendors/${space.id}/reactivate`).set(headersFor(superAdmin));
    expect(restored.status).toBe(200);
    expect(await prisma.vendorSpace.findUniqueOrThrow({ where: { id: space.id } })).toMatchObject({ isArchived: false, archivedAt: null });

    const result = await sweep(new Date(now.getTime() + 15 * DAY_MS));
    expect(result.vendorImagePurges.map((p) => p.id)).not.toContain(space.id);
    expect((await storedFile(upload.publicId)).status).toBe('ATTACHED');
  });

  it('deletes nothing with storageRetention switched off', async () => {
    const now = new Date();
    const { space, upload } = await spaceWithImage({ archivedAt: new Date(now.getTime() - 40 * DAY_MS) });
    vi.stubEnv('FEATURES_DISABLED', 'storageRetention');

    await sweep(now);
    expect((await prisma.vendorSpace.findUniqueOrThrow({ where: { id: space.id } })).imagePublicIds).toEqual([upload.publicId]);
    expect((await storedFile(upload.publicId)).status).toBe('ATTACHED');
  });
});
