import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import { createActor, installFirebaseMock, type Actor } from '../helpers/team.js';
import { fakeCloudinary } from '../helpers/fake-cloudinary.js';
import { storedFile } from '../helpers/storage.js';
import { createOrganisation } from '../event-calendar/helpers.js';
import { signCloudinaryParams } from '../../src/shared/cloudinary/cloudinary-signature.util.js';
import { reconcile } from '../../src/modules/storage/storage-reconciliation.service.js';
import { storageDeletionWorker } from '../../src/modules/storage/storage-deletion.worker.js';
import { addEntry, cleanUp, del, get, history, makeActivity, post, prisma, put, usePlans } from './helpers.js';

// ─────────────────────────────────────────
//  EG-84, Round 4: PROOFS. Signed for one entry, kept so that no address
//  opens one, read by a short-lived link, deleted by the storage worker.
//  Cloudinary is the fake one (tests/helpers/fake-cloudinary.ts).
// ─────────────────────────────────────────

const MB = 1024 * 1024;
const tenantIds: string[] = [];
let restoreTiers: () => Promise<void>;
let admin: Actor;
let outsider: Actor;
let eventAdmin: Actor;
let activityId: string;
let entryId: string;

beforeAll(async () => {
  installFirebaseMock();
  restoreTiers = await usePlans();
  const org = await createOrganisation(tenantIds);
  admin = org.admin;
  outsider = (await createOrganisation(tenantIds)).admin;
  eventAdmin = await createActor('EVENT_ADMIN', org.tenantId);
}, 120_000);

afterAll(async () => {
  await cleanUp(tenantIds);
  await restoreTiers();
}, 120_000);

beforeEach(async () => {
  installFirebaseMock();
  activityId = await makeActivity(eventAdmin);
  entryId = await addEntry(admin, activityId);
});

const entryPath = (entry = entryId, activity = activityId) => `/api/activities/${activity}/budget/entries/${entry}`;

// As the browser does it: sign, send Cloudinary the file with every field
// the signature came with, then save the public id.
const upload = async (actor: Actor, asset: { bytes?: number; format?: string } = {}, path = entryPath()) => {
  const res = await post(actor, `${path}/proofs/signature`);
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  const { params, uploadUrl } = res.body.data;
  const publicId = `${params.folder}/${params.public_id}`;
  fakeCloudinary.put(publicId, { bytes: asset.bytes ?? 5000, format: asset.format ?? 'pdf', type: params.type ?? 'upload', resourceType: uploadUrl.includes('/image/') ? 'image' : 'raw' });
  return publicId;
};
const save = (actor: Actor, publicId: string, fileName = 'Invoice 12.pdf', path = entryPath()) => post(actor, `${path}/proofs`, { publicId, fileName });
const addProof = async (actor = admin): Promise<{ id: string; publicId: string }> => {
  const publicId = await upload(actor);
  const res = await save(actor, publicId);
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return { id: res.body.data.entry.proofs.at(-1).id, publicId };
};

describe('the signature', () => {
  it('is for a protected PDF, JPG or PNG of this entry, at most 10 MB, and covers all of it', async () => {
    const { params, ...rest } = (await post(admin, `${entryPath()}/proofs/signature`)).body.data;
    expect(rest).toMatchObject({ allowedFormats: 'pdf,jpg,png', maxFileSizeBytes: 10 * MB });
    expect(rest.uploadUrl).toMatch(/\/image\/upload$/);
    expect(params).toMatchObject({ type: 'authenticated', allowed_formats: 'pdf,jpg,png' });
    expect(params.folder).toContain(`/t/${admin.tenantId}/a/${activityId}/proof`);
    const { api_key: _key, signature, ...signed } = params;
    expect(signature).toBe(signCloudinaryParams(signed, process.env['CLOUDINARY_API_SECRET']!));
    expect(await storedFile(`${params.folder}/${params.public_id}`)).toMatchObject({
      kind: 'ACTIVITY_PROOF', status: 'SIGNED', deliveryType: 'AUTHENTICATED', resourceType: 'IMAGE', tenantId: admin.tenantId, eventId: null, activityEntryId: entryId, uploadedByUserId: admin.id,
    });
  });
});

describe('saving', () => {
  it('attaches the file with its name and size, and gives out no address', async () => {
    const publicId = await upload(admin, { bytes: 4321, format: 'jpg' });
    const res = await save(admin, publicId, '../../Slip\u202e.jpg');
    expect(res.status).toBe(201);
    expect(res.body.data.entry.proofs).toMatchObject([{ fileName: 'Slip.jpg', format: 'jpg', sizeBytes: 4321 }]);
    expect(JSON.stringify(res.body)).not.toMatch(/cloudinary|\/proof\//);
    expect(await storedFile(publicId)).toMatchObject({ status: 'ATTACHED', bytes: 4321, format: 'jpg' });
    expect((await history(activityId)).at(-1)).toMatchObject({ action: 'BUDGET_PROOF_ADDED', money: true });
    // Once.
    expect((await save(admin, publicId)).status).toBe(422);
  });

  it('refuses a file over 10 MB or of another type, and has it deleted', async () => {
    for (const [asset, code] of [[{ bytes: 10 * MB + 1 }, 'BUDGET_PROOF_TOO_LARGE'], [{ format: 'svg' }, 'BUDGET_PROOF_TYPE_NOT_ALLOWED']] as const) {
      const publicId = await upload(admin, asset);
      const res = await save(admin, publicId);
      expect([res.status, res.body.code]).toEqual([422, code]);
      expect((await storedFile(publicId)).status).toBe('DELETE_REQUESTED');
    }
    expect((await save(admin, await upload(admin, { bytes: 10 * MB }))).status).toBe(201);
  });

  it("refuses a file signed for another entry, another organisation's, or never uploaded", async () => {
    const otherEntry = await addEntry(admin, activityId);
    const forOther = await upload(admin, {}, entryPath(otherEntry));
    expect((await save(admin, forOther)).body.code).toBe('UPLOAD_NOT_FOUND');
    // Still there for the entry it is for.
    expect((await save(admin, forOther, 'a.pdf', entryPath(otherEntry))).status).toBe(201);

    const theirActivity = await makeActivity(outsider);
    const theirEntry = await addEntry(outsider, theirActivity);
    const theirs = await upload(outsider, {}, entryPath(theirEntry, theirActivity));
    expect((await save(admin, theirs)).body.code).toBe('UPLOAD_NOT_FOUND');

    const { params } = (await post(admin, `${entryPath()}/proofs/signature`)).body.data;
    expect((await save(admin, `${params.folder}/${params.public_id}`)).body.code).toBe('UPLOAD_NOT_FOUND');
    for (const publicId of [undefined, 5, 'nothing']) expect((await post(admin, `${entryPath()}/proofs`, { publicId })).status).toBe(422);
  });

  it('takes ten files an entry, however they arrive', async () => {
    const waiting = await upload(admin);
    for (let i = 0; i < 9; i++) await addProof();
    const spare = await upload(admin);
    const both = await Promise.all([save(admin, waiting), save(admin, spare)]);
    expect(both.map((r) => r.status).sort()).toEqual([201, 409]);
    expect((await post(admin, `${entryPath()}/proofs/signature`)).body.code).toBe('BUDGET_PROOF_LIMIT');
    expect(await prisma.activityBudgetProof.count({ where: { entryId } })).toBe(10);
  });
});

describe('reading', () => {
  it('is by a signed link that stops working after five minutes', async () => {
    const { id, publicId } = await addProof();
    const before = Date.now();
    const res = await get(admin, `${entryPath()}/proofs/${id}/link`);
    expect(res.status).toBe(200);
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.body.data.fileName).toBe('Invoice 12.pdf');
    const url = new URL(res.body.data.url);
    expect(url.host + url.pathname).toMatch(/^api\.cloudinary\.com\/v1_1\/[^/]+\/image\/download$/);
    const { signature, api_key: _key, ...signed } = Object.fromEntries(url.searchParams);
    expect(signed).toMatchObject({ public_id: publicId, type: 'authenticated', format: 'pdf', attachment: 'true' });
    expect(signature).toBe(signCloudinaryParams(signed, process.env['CLOUDINARY_API_SECRET']!));
    const life = Number(signed['expires_at']) * 1000 - before;
    expect(life).toBeGreaterThan(4 * 60_000);
    expect(life).toBeLessThanOrEqual(5 * 60_000 + 1000);
    expect(new Date(res.body.data.expiresAt).getTime()).toBeLessThanOrEqual(Date.now() + 5 * 60_000);
  });

  it('and every other proof route, is for whoever sees the money, while they do', async () => {
    const { id } = await addProof();
    const publicId = await upload(admin);
    const calls = (actor: Actor) => [
      () => get(actor, `${entryPath()}/proofs/${id}/link`),
      () => post(actor, `${entryPath()}/proofs/signature`),
      () => save(actor, publicId),
      () => del(actor, `${entryPath()}/proofs/${id}`),
    ];
    const statuses = async (actor: Actor) => {
      const out: number[] = [];
      for (const call of calls(actor)) out.push((await call()).status);
      return out;
    };
    // They made the activity, and manage it.
    expect(await statuses(eventAdmin)).toEqual([403, 403, 403, 403]);
    expect(await statuses(outsider)).toEqual([404, 404, 404, 404]);
    const grant = `/api/activities/${activityId}/money-access/${eventAdmin.id}`;
    await put(admin, grant);
    expect((await calls(eventAdmin)[0]!()).status).toBe(200);
    await del(admin, grant);
    expect(await statuses(eventAdmin)).toEqual([403, 403, 403, 403]);
    // Their own upload doesn't let them back in either.
    expect(await prisma.activityBudgetProof.count({ where: { entryId } })).toBe(1);
  });
});

describe('deleting', () => {
  it('a proof has the worker delete its file, tried again when Cloudinary fails', async () => {
    const [gone, kept] = [await addProof(), await addProof()];
    const res = await del(admin, `${entryPath()}/proofs/${gone.id}`);
    expect(res.body.data.entry.proofs.map((p: { id: string }) => p.id)).toEqual([kept.id]);
    expect((await storedFile(gone.publicId)).status).toBe('DELETE_REQUESTED');
    expect((await get(admin, `${entryPath()}/proofs/${gone.id}/link`)).status).toBe(404);

    const { id: fileId } = await storedFile(gone.publicId);
    fakeCloudinary.failDestroy.add(gone.publicId);
    await storageDeletionWorker.deleteNow([fileId]);
    expect(await storedFile(gone.publicId)).toMatchObject({ status: 'DELETE_REQUESTED', deleteAttempts: 1 });
    fakeCloudinary.failDestroy.clear();
    await storageDeletionWorker.deleteNow([fileId], new Date(Date.now() + 60 * 60_000));
    expect((await storedFile(gone.publicId)).status).toBe('DELETED');
    expect(fakeCloudinary.callsTo('destroy').at(-1)).toMatchObject({ resourceType: 'image', params: { type: 'authenticated', public_id: gone.publicId } });
    expect(fakeCloudinary.assets.has(gone.publicId)).toBe(false);
    expect((await storedFile(kept.publicId)).status).toBe('ATTACHED');
  });

  it('an entry has every file of it deleted, and none of another; restored, it has none', async () => {
    const [a, b] = [await addProof(), await addProof()];
    const other = await addEntry(admin, activityId);
    const otherFile = await upload(admin, {}, entryPath(other));
    await save(admin, otherFile, 'a.pdf', entryPath(other));
    expect((await del(admin, entryPath())).status).toBe(200);
    expect([(await storedFile(a.publicId)).status, (await storedFile(b.publicId)).status, (await storedFile(otherFile)).status]).toEqual(['DELETE_REQUESTED', 'DELETE_REQUESTED', 'ATTACHED']);
    expect((await get(admin, `${entryPath()}/proofs/${a.id}/link`)).status).toBe(404);
    expect((await post(admin, `${entryPath()}/restore`)).body.data.entry.proofs).toEqual([]);
  });

  it("the weekly storage report finds proofs where they are, and doesn't call them missing", async () => {
    const { publicId } = await addProof();
    const { details } = await reconcile();
    expect(details.missing.map((m) => m.publicId)).not.toContain(publicId);
  });
});
