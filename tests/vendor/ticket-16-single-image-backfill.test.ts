import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { readFileSync } from 'fs';
import { prisma } from '../helpers/team.js';
import { signedUpload } from '../helpers/storage.js';
import { createService, createSpace, createVendorOrg, deleteVendorOrgs, type VendorOrg } from './helpers.js';

// ─────────────────────────────────────────
//  TICKET 16, ROUND 4: the migration that gives every vendor space, service
//  and product ONE image (20261222200000_ticket_16_single_image_fields).
//
//  Its own SQL, run here against records still holding the old lists: the
//  single fields take the first item (the public id only when the lists
//  pair up), and every other image's file is retired as a removed image is
//  (DELETE_REQUESTED, for the storage worker), only when it is this kind,
//  this organisation and this space's, still kept, and not some record's
//  image now. The old lists are left as they were.
//
//  The statements run inside a transaction that is rolled back at the end,
//  so the shared test database keeps nothing of them.
// ─────────────────────────────────────────

vi.setConfig({ testTimeout: 60_000 });

const MIGRATION = 'prisma/migrations/20261222200000_ticket_16_single_image_fields/migration.sql';

// The migration's data statements (the backfill and the retirement), not
// its ALTER TABLEs, which the test database already ran.
const dataStatements = (): string[] => {
  const sql = readFileSync(MIGRATION, 'utf8')
    .split(/\r?\n/)
    .filter((line) => !line.trim().startsWith('--'))
    .join('\n');
  const statements = sql.split(';').map((s) => s.trim()).filter(Boolean);
  const data = statements.filter((s) => !s.startsWith('ALTER TABLE'));
  expect(statements.filter((s) => s.startsWith('ALTER TABLE'))).toHaveLength(3);
  expect(data).toHaveLength(4);
  return data;
};

const ROLLBACK = new Error('rolled back on purpose');

const tenantIds: string[] = [];
let org: VendorOrg;
let other: VendorOrg;

beforeAll(async () => {
  org = await createVendorOrg(tenantIds);
  other = await createVendorOrg(tenantIds);
}, 60_000);

afterAll(async () => {
  await deleteVendorOrgs(tenantIds.splice(0));
}, 120_000);

// A saved vendor image: its StoredFile ATTACHED to its owner, as applyImage
// leaves it.
const savedFile = async (
  kind: 'VENDOR_SPACE' | 'VENDOR_SERVICE' | 'VENDOR_PRODUCT',
  tenantId: string,
  owner: { vendorSpaceId: string; vendorServiceId?: string; productId?: string },
  userId: string
) => {
  const upload = await signedUpload({ kind, tenantId, eventId: null, vendorSpaceId: owner.vendorSpaceId, vendorServiceId: owner.vendorServiceId ?? null, uploadedBy: { userId } });
  await prisma.storedFile.update({
    where: { id: upload.fileId },
    data: { status: 'ATTACHED', attachedAt: new Date(), vendorServiceId: owner.vendorServiceId ?? null, productId: owner.productId ?? null },
  });
  return upload;
};

describe('the single image migration (Ticket 16, Round 4)', () => {
  it('takes the first image of each list, and retires the files of the images beyond it', async () => {
    const admin = org.admin.id;

    // A space with three images, a service with two, a product with two,
    // and an older product whose links predate imagePublicIds.
    const space = await createSpace(org.tenantId, admin);
    const s = await Promise.all([1, 2, 3].map(() => savedFile('VENDOR_SPACE', org.tenantId, { vendorSpaceId: space.id }, admin)));
    await prisma.vendorSpace.update({ where: { id: space.id }, data: { imageUrls: s.map((u) => u.url), imagePublicIds: s.map((u) => u.publicId) } });

    const service = await createService(space.id, admin);
    const v = await Promise.all([1, 2].map(() => savedFile('VENDOR_SERVICE', org.tenantId, { vendorSpaceId: space.id, vendorServiceId: service.id }, admin)));
    // A third, listed here too but the image of a sibling service: it is
    // some record's image after the backfill, so it is never retired.
    const sibling = await createService(space.id, admin);
    const shared = await savedFile('VENDOR_SERVICE', org.tenantId, { vendorSpaceId: space.id, vendorServiceId: sibling.id }, admin);
    await prisma.vendorService.update({ where: { id: sibling.id }, data: { imageUrls: [shared.url], imagePublicIds: [shared.publicId] } });
    await prisma.vendorService.update({
      where: { id: service.id },
      data: { imageUrls: [...v, shared].map((u) => u.url), imagePublicIds: [...v, shared].map((u) => u.publicId) },
    });

    const product = await prisma.product.create({ data: { vendorServiceId: service.id, name: 'Cake', createdBy: admin, updatedBy: admin } });
    const p = await Promise.all([1, 2].map(() => savedFile('VENDOR_PRODUCT', org.tenantId, { vendorSpaceId: space.id, vendorServiceId: service.id, productId: product.id }, admin)));
    await prisma.product.update({ where: { id: product.id }, data: { imageUrls: p.map((u) => u.url), imagePublicIds: p.map((u) => u.publicId) } });

    const legacy = await prisma.product.create({
      data: { vendorServiceId: service.id, name: 'Old cake', imageUrls: ['https://example.com/a.jpg', 'https://example.com/b.jpg'], imagePublicIds: [], createdBy: admin, updatedBy: admin },
    });

    // Never touched: a space with no images, and another organisation's
    // file named among a space's extras.
    const empty = await createSpace(org.tenantId, admin);
    const otherSpace = await createSpace(other.tenantId, other.admin.id);
    const foreign = await savedFile('VENDOR_SPACE', other.tenantId, { vendorSpaceId: otherSpace.id }, other.admin.id);
    const withDecoy = await createSpace(org.tenantId, admin);
    const own = await savedFile('VENDOR_SPACE', org.tenantId, { vendorSpaceId: withDecoy.id }, admin);
    await prisma.vendorSpace.update({
      where: { id: withDecoy.id },
      data: { imageUrls: [own.url, foreign.url], imagePublicIds: [own.publicId, foreign.publicId] },
    });

    const outcome = await prisma
      .$transaction(async (tx) => {
        for (const statement of dataStatements()) await tx.$executeRawUnsafe(statement);

        const row = (model: 'vendorSpace' | 'vendorService' | 'product', id: string) =>
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          (tx[model] as any).findUniqueOrThrow({ where: { id }, select: { imageUrl: true, imagePublicId: true, imageUrls: true, imagePublicIds: true } });
        const status = async (publicId: string) => (await tx.storedFile.findUniqueOrThrow({ where: { publicId } })).status;

        // The first of each list.
        expect(await row('vendorSpace', space.id)).toMatchObject({ imageUrl: s[0]!.url, imagePublicId: s[0]!.publicId });
        expect(await row('vendorService', service.id)).toMatchObject({ imageUrl: v[0]!.url, imagePublicId: v[0]!.publicId });
        expect(await row('product', product.id)).toMatchObject({ imageUrl: p[0]!.url, imagePublicId: p[0]!.publicId });
        // Links with no public ids: the first link, no public id.
        expect(await row('product', legacy.id)).toMatchObject({ imageUrl: 'https://example.com/a.jpg', imagePublicId: null });
        expect(await row('vendorSpace', empty.id)).toMatchObject({ imageUrl: null, imagePublicId: null });
        // The old lists stay as they were.
        expect((await row('vendorSpace', space.id)).imagePublicIds).toEqual(s.map((u) => u.publicId));

        // The first images kept; every other one retired, as a removed image is.
        for (const kept of [s[0]!, v[0]!, p[0]!, own, shared]) expect(await status(kept.publicId), kept.publicId).toBe('ATTACHED');
        for (const extra of [s[1]!, s[2]!, v[1]!, p[1]!]) {
          const file = await tx.storedFile.findUniqueOrThrow({ where: { publicId: extra.publicId } });
          expect(file.status, extra.publicId).toBe('DELETE_REQUESTED');
          expect(file.deleteRequestedAt).not.toBeNull();
          expect(file.nextDeleteAttemptAt).toBeNull();
        }
        // Another organisation's file is never this space's to retire.
        expect(await status(foreign.publicId)).toBe('ATTACHED');
        throw ROLLBACK;
      }, { timeout: 60_000 })
      .catch((err: unknown) => err);
    expect(outcome).toBe(ROLLBACK);

    // Rolled back: the shared database is as it was.
    expect((await prisma.vendorSpace.findUniqueOrThrow({ where: { id: space.id } })).imageUrl).toBeNull();
    expect((await prisma.storedFile.findUniqueOrThrow({ where: { publicId: s[1]!.publicId } })).status).toBe('ATTACHED');
  });
});
