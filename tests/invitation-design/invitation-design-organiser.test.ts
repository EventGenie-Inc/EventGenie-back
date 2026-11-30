import { describe, it, expect, beforeAll, beforeEach, afterAll } from 'vitest';
import request from 'supertest';
import jwt from 'jsonwebtoken';
import app from '../../src/app.js';
import { mockVerifyIdToken } from '../setup.js';
import { eventRepository } from '../../src/modules/event/event.repository.js';
import { signedUpload, storedFile } from '../helpers/storage.js';
import {
  createTestTenant,
  deleteTestTenant,
  createTestUserRow,
  deleteTestUserRow,
  createTestEvent,
  deleteTestEvent,
  prisma,
} from '../helpers/fixtures.js';

// ─────────────────────────────────────────
//  INVITATION DESIGNS — organiser endpoints for an UPLOAD design, over HTTP
//  (a CANVAS design has its own: canvas-design-organiser.test.ts; a retired
//  kind, retired-design-kind.test.ts)
//
//  Real Express app, real test database; only Firebase's verifyIdToken is
//  stubbed (tests/setup.ts). The session JWT is signed here with the same
//  JWT_SECRET the authenticate middleware verifies, so requests go through
//  the real authenticate + requireEventAdmin + router + service path, and
//  status codes come from the real global error handler.
// ─────────────────────────────────────────

type Actor = { id: string; firebaseUid: string; email: string; role: 'TENANT_ADMIN' | 'EVENT_ADMIN'; tenantId: string };

const tokens = new Map<string, string>(); // firebase token -> uid

const headersFor = (actor: Actor) => {
  const firebaseToken = `inv-design-${actor.id}`;
  tokens.set(firebaseToken, actor.firebaseUid);
  const session = jwt.sign(
    { userId: actor.id, firebaseUid: actor.firebaseUid, email: actor.email, role: actor.role, tenantId: actor.tenantId },
    process.env.JWT_SECRET as string,
    { expiresIn: '15m' }
  );
  return { Authorization: `Bearer ${firebaseToken}`, 'X-Session-Token': session };
};

let ownerTenantId: string;
let otherTenantId: string;
let owner: Actor;
let outsider: Actor;
let eventId: string;
let cancelledEventId: string;

const url = (id: string) => `/api/events/${id}/invitation-design`;

// A real signed upload for event `id` of `tenantId` (its StoredFile, and
// the file in the fake Cloudinary at `bytes`, Cloudinary's own figure),
// then the body that saves it.
const uploadBodyFor = async (id: string, tenantId: string, overrides: Record<string, unknown> = {}, bytes = 2 * 1024 * 1024) => {
  const up = await signedUpload({ kind: 'INVITATION_DESIGN', tenantId, eventId: id, uploadedBy: { userId: owner.id }, bytes, format: 'png' });
  return {
    kind: 'UPLOAD',
    imageUrl: up.url,
    cloudinaryPublicId: up.publicId,
    width: 1080,
    height: 1350,
    altText: 'Our wedding invitation',
    ...overrides,
  };
};

beforeAll(async () => {
  const t1 = await createTestTenant();
  const t2 = await createTestTenant();
  ownerTenantId = t1.id;
  otherTenantId = t2.id;
  const u1 = await createTestUserRow({ role: 'TENANT_ADMIN', tenantId: t1.id });
  const u2 = await createTestUserRow({ role: 'EVENT_ADMIN', tenantId: t2.id });
  owner = { id: u1.id, firebaseUid: u1.firebaseUid, email: u1.email, role: 'TENANT_ADMIN', tenantId: t1.id };
  outsider = { id: u2.id, firebaseUid: u2.firebaseUid, email: u2.email, role: 'EVENT_ADMIN', tenantId: t2.id };

  eventId = (await createTestEvent(t1.id, u1.id)).id;
  cancelledEventId = (await createTestEvent(t1.id, u1.id)).id;
  await eventRepository.updateStatus(cancelledEventId, u1.id, 'CANCELLED');
}, 60000);

beforeEach(() => {
  mockVerifyIdToken.mockImplementation(async (token: string) => {
    const uid = tokens.get(token);
    if (uid) return { uid };
    throw Object.assign(new Error('Decoding Firebase ID token failed'), { code: 'auth/argument-error' });
  });
});

afterAll(async () => {
  await prisma.invitationDesign.deleteMany({ where: { eventId: { in: [eventId, cancelledEventId] } } });
  await deleteTestEvent(eventId);
  await deleteTestEvent(cancelledEventId);
  await deleteTestUserRow(owner.id);
  await deleteTestUserRow(outsider.id);
  await deleteTestTenant(ownerTenantId);
  await deleteTestTenant(otherTenantId);
  await prisma.$disconnect();
}, 60000);

describe('invitation design — tenant scoping', () => {
  it("another tenant's event is a 404 on GET, PUT and upload-signature, and nothing is written", async () => {
    const h = headersFor(outsider);

    const get = await request(app).get(url(eventId)).set(h);
    expect(get.status).toBe(404);

    const put = await request(app).put(url(eventId)).set(h).send(await uploadBodyFor(eventId, ownerTenantId));
    expect(put.status).toBe(404);

    const sig = await request(app).post(`${url(eventId)}/upload-signature`).set(h).send();
    expect(sig.status).toBe(404);

    expect(await prisma.invitationDesign.count({ where: { eventId } })).toBe(0);
  }, 30000);
});

describe('invitation design — cancelled event', () => {
  it('PUT and upload-signature on a CANCELLED event are 409; GET still works', async () => {
    const h = headersFor(owner);

    const put = await request(app).put(url(cancelledEventId)).set(h).send(await uploadBodyFor(cancelledEventId, ownerTenantId));
    expect(put.status).toBe(409);
    expect(put.body.message).toMatch(/cancelled/i);

    const sig = await request(app).post(`${url(cancelledEventId)}/upload-signature`).set(h).send();
    expect(sig.status).toBe(409);

    const get = await request(app).get(url(cancelledEventId)).set(h);
    expect(get.status).toBe(200);
    expect(get.body.data).toBeNull();
  }, 30000);
});

describe('invitation design — validation (422)', () => {
  const put = (body: unknown) => request(app).put(url(eventId)).set(headersFor(owner)).send(body as object);

  it.each([
    ['an unknown key on the PUT body', { customCss: 'x' }],
    ['a CANVAS field on an upload body', { svg: '<svg/>' }],
  ])('rejects %s', async (_label, patch) => {
    const res = await put({ ...(await uploadBodyFor(eventId, ownerTenantId)), ...patch });
    expect(res.status).toBe(422);
    expect(res.body.message).toMatch(/can't be saved/);
  });

  it('rejects an unknown kind, and a body that is not an object', async () => {
    const unknown = await put({ kind: 'SVG' });
    expect(unknown.status).toBe(422);
    expect(unknown.body.message).toBe("The design kind must be 'UPLOAD' or 'CANVAS'.");
    expect((await put(['UPLOAD'])).status).toBe(422);
  });

  // The retired template engine's kind is now an unknown kind like any other
  // (20261130090000_design_cleanup dropped it from the enum).
  it('rejects TEMPLATE as an unknown kind, with no code of its own', async () => {
    for (const body of [{ kind: 'TEMPLATE', templateId: 'wedding', templateVersion: 1, overrides: { elements: {} } }, { kind: 'TEMPLATE' }]) {
      const res = await put(body);
      expect(res.status).toBe(422);
      expect(res.body.message).toBe("The design kind must be 'UPLOAD' or 'CANVAS'.");
      expect(res.body.code).toBeUndefined();
    }
  });

  it.each([
    ['another host entirely', { imageUrl: 'https://evil.example.com/a.png' }],
    ['another Cloudinary account', { imageUrl: 'https://res.cloudinary.com/someone-else/image/upload/v1/x.png' }],
    ['http, not https', {}], // imageUrl patched below
  ])('rejects a foreign image URL: %s', async (label, patch) => {
    let body = await uploadBodyFor(eventId, ownerTenantId, patch);
    if (label === 'http, not https') body = { ...body, imageUrl: body.imageUrl.replace('https://', 'http://') };
    const res = await put(body);
    expect(res.status).toBe(422);
    expect(res.body.message).toMatch(/image link/);
  });

  it("rejects an image URL that doesn't match the publicId", async () => {
    const a = await uploadBodyFor(eventId, ownerTenantId);
    const b = await uploadBodyFor(eventId, ownerTenantId);
    const res = await put({ ...a, imageUrl: b.imageUrl });
    expect(res.status).toBe(422);
  });

  it("rejects a publicId from another event's or another tenant's folder, even with a matching URL", async () => {
    const otherEvent = await uploadBodyFor(cancelledEventId, ownerTenantId);
    expect((await put(otherEvent)).status).toBe(422);

    const otherTenant = await uploadBodyFor(eventId, otherTenantId);
    const res = await put(otherTenant);
    expect(res.status).toBe(422);
    expect(res.body.message).toMatch(/wasn't uploaded for this event/);
  });

  it('rejects an upload over 10MB by its real size, whatever the browser says, and requests its deletion', async () => {
    const body = await uploadBodyFor(eventId, ownerTenantId, { bytes: 1000 }, 10 * 1024 * 1024 + 1);
    const res = await put(body);
    expect(res.status).toBe(422);
    expect(res.body.message).toMatch(/too large/);
    expect((await storedFile(body.cloudinaryPublicId)).status).toBe('DELETE_REQUESTED');
  });

  it('wrote nothing for any rejected request', async () => {
    expect(await prisma.invitationDesign.count({ where: { eventId } })).toBe(0);
  });
});

describe('invitation design — create and replace', () => {
  it('PUT creates, a second PUT replaces the SAME record', async () => {
    const h = headersFor(owner);

    const empty = await request(app).get(url(eventId)).set(h);
    expect(empty.status).toBe(200);
    expect(empty.body.data).toBeNull();

    const first = await uploadBodyFor(eventId, ownerTenantId);
    const created = await request(app).put(url(eventId)).set(h).send(first);
    expect(created.status).toBe(200);
    expect(created.body.data).toMatchObject({ kind: 'UPLOAD', cloudinaryPublicId: first.cloudinaryPublicId, editable: true });
    const id = created.body.data.id as string;

    const upload = await uploadBodyFor(eventId, ownerTenantId);
    const replaced = await request(app).put(url(eventId)).set(h).send(upload);
    expect(replaced.status).toBe(200);
    expect(replaced.body.data.id).toBe(id);
    expect(replaced.body.data).toMatchObject({
      kind: 'UPLOAD',
      imageUrl: upload.imageUrl,
      cloudinaryPublicId: upload.cloudinaryPublicId,
      width: 1080,
      height: 1350,
      altText: 'Our wedding invitation',
      document: null,
      svgMarkup: null,
      pngStoredFileId: null,
    });
    expect(replaced.body.data).not.toHaveProperty('bytes');

    expect(await prisma.invitationDesign.count({ where: { eventId } })).toBe(1);
  }, 30000);

  it('upload-signature signs into the per-event folder with a server-chosen publicId', async () => {
    const res = await request(app).post(`${url(eventId)}/upload-signature`).set(headersFor(owner)).send({ folder: 'elsewhere' });
    expect(res.status).toBe(200);
    expect(res.body.data.folder).toBe(`dev/t/${ownerTenantId}/e/${eventId}/design`);
    expect(res.body.data.publicId).toMatch(/^[0-9a-f-]{36}$/);
    const row = await storedFile(`${res.body.data.folder}/${res.body.data.publicId}`);
    expect(row).toMatchObject({ kind: 'INVITATION_DESIGN', status: 'SIGNED', eventId, tenantId: ownerTenantId, uploadedByUserId: owner.id });
    expect(res.body.data.allowedFormats).toBe('jpg,png,webp');
    expect(res.body.data.maxFileSizeBytes).toBe(10 * 1024 * 1024);
  });

  it('the database refuses a second active design for the same event (partial unique index)', async () => {
    const existing = await prisma.invitationDesign.findFirstOrThrow({ where: { eventId, isArchived: false } });
    await expect(
      prisma.invitationDesign.create({
        data: {
          eventId, kind: 'UPLOAD', imageUrl: existing.imageUrl, cloudinaryPublicId: existing.cloudinaryPublicId,
          width: 1080, height: 1350, createdBy: owner.id, updatedBy: owner.id,
        },
      })
    ).rejects.toMatchObject({ code: 'P2002' });
    expect(existing.isArchived).toBe(false);
  });
});

describe('invitation design — only the current image is kept', () => {
  const put = (body: unknown) => request(app).put(url(eventId)).set(headersFor(owner)).send(body as object);

  it('re-saving the stored upload (no bytes) keeps it; a too-large replacement is refused and deleted, the stored one untouched', async () => {
    const upload = await uploadBodyFor(eventId, ownerTenantId);
    const first = await put(upload);
    expect(first.status).toBe(200);
    expect(await storedFile(upload.cloudinaryPublicId)).toMatchObject({ status: 'ATTACHED', bytes: 2 * 1024 * 1024 });

    const resaved = await put({ ...upload, altText: 'Sarah & Tom, 12 June' });
    expect(resaved.status).toBe(200);
    expect(resaved.body.data).toMatchObject({ id: first.body.data.id, kind: 'UPLOAD', cloudinaryPublicId: upload.cloudinaryPublicId, altText: 'Sarah & Tom, 12 June' });
    expect((await storedFile(upload.cloudinaryPublicId)).status).toBe('ATTACHED');

    // The browser says 1 byte; Cloudinary holds 11 MB.
    const big = await uploadBodyFor(eventId, ownerTenantId, { bytes: 1 }, 11 * 1024 * 1024);
    expect((await put(big)).status).toBe(422);
    expect((await storedFile(big.cloudinaryPublicId)).status).toBe('DELETE_REQUESTED');
    const after = await prisma.invitationDesign.findFirstOrThrow({ where: { eventId, isArchived: false } });
    expect(after.cloudinaryPublicId).toBe(upload.cloudinaryPublicId);
    expect((await storedFile(upload.cloudinaryPublicId)).status).toBe('ATTACHED');
  }, 30000);

  it('a replacement requests the old image deleted; resetting to default requests the last one deleted', async () => {
    const before = await prisma.invitationDesign.findFirstOrThrow({ where: { eventId, isArchived: false } });
    const replacement = await uploadBodyFor(eventId, ownerTenantId);
    expect((await put(replacement)).status).toBe(200);
    expect((await storedFile(before.cloudinaryPublicId as string)).status).toBe('DELETE_REQUESTED');
    const replaced = await storedFile(replacement.cloudinaryPublicId);
    expect(replaced.status).toBe('ATTACHED');
    expect((await prisma.invitationDesign.findFirstOrThrow({ where: { eventId, isArchived: false } })).storedFileId).toBe(replaced.id);

    expect((await request(app).delete(url(eventId)).set(headersFor(owner))).status).toBe(200);
    expect((await storedFile(replacement.cloudinaryPublicId)).status).toBe('DELETE_REQUESTED');
    expect(await prisma.invitationDesign.count({ where: { eventId, isArchived: false } })).toBe(0);
  }, 30000);

  it('an upload that was never made (signed, nothing in Cloudinary) is a 422', async () => {
    const up = await signedUpload({ kind: 'INVITATION_DESIGN', tenantId: ownerTenantId, eventId, uploadedBy: { userId: owner.id }, uploaded: false, format: 'png' });
    const res = await put({ kind: 'UPLOAD', imageUrl: up.url, cloudinaryPublicId: up.publicId, width: 10, height: 10 });
    expect(res.status).toBe(422);
    expect(res.body.message).toMatch(/wasn't uploaded for this event/);
  }, 30000);
});
