import { createHash } from 'crypto';
import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, vi } from 'vitest';
import request from 'supertest';
import app from '../../src/app.js';
import { createActor, createTenant, deleteTenantsDeep, headersFor, installFirebaseMock, prisma, type Actor } from '../helpers/team.js';
import { storedFile } from '../helpers/storage.js';
import { fakeCloudinary } from '../helpers/fake-cloudinary.js';
import { assertGuideCloudinaryConfigValid } from '../../src/shared/cloudinary/cloudinary.client.js';
import { isNotificationSignatureValid, signNotification } from '../../src/shared/cloudinary/cloudinary-notification.util.js';
import { reconcile } from '../../src/modules/storage/storage-reconciliation.service.js';
import { storageDeletionWorker } from '../../src/modules/storage/storage-deletion.worker.js';
import { GUIDE, INTERNAL, MB, call, cleanGuide, makeFolder, makeVideo, uploadVideo } from './helpers.js';

// ─────────────────────────────────────────
//  Ticket 19, Round 1: the Get Started Guide's super admin routes: folders
//  and videos, their order and moves, the signed video upload, the file
//  gone with its video, the audit log, and the guide's own Cloudinary
//  account. Cloudinary is the in-memory fake: nothing is ever uploaded.
// ─────────────────────────────────────────

const tenantIds: string[] = [];
let admin: Actor;

beforeAll(async () => {
  admin = await createActor('SUPER_ADMIN', null);
}, 60_000);
beforeEach(() => installFirebaseMock());
afterEach(() => vi.unstubAllEnvs());
afterAll(async () => {
  await cleanGuide([admin.id]);
  await deleteTenantsDeep(tenantIds);
  await prisma.user.delete({ where: { id: admin.id } });
}, 60_000);

const list = async () => (await call(admin, 'get')).body.data as { id: string; name: string; isPublished: boolean; videos: { id: string }[] }[];
const folderOf = async (id: string) => (await list()).find((f) => f.id === id)!;
const videoIdsOf = async (id: string) => (await folderOf(id)).videos.map((v) => v.id);
const audits = async (key: 'folderId' | 'videoId', id: string) =>
  (await prisma.adminAuditEntry.findMany({ where: { actorUserId: admin.id }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] }))
    .filter((e) => (e.details as Record<string, unknown>)[key] === id);

describe('super admin only', () => {
  it('anyone else gets the global 404 on every route, and nothing is written', async () => {
    const folderId = await makeFolder(admin);
    const video = await makeVideo(admin, folderId);
    const tenant = await createTenant();
    tenantIds.push(tenant.id);
    const before = JSON.stringify(await list());
    const files = await prisma.storedFile.count({ where: { kind: 'GUIDE_VIDEO' } });
    for (const role of ['TENANT_ADMIN', 'EVENT_ADMIN', 'EVENT_VENDOR'] as const) {
      const actor = await createActor(role, tenant.id);
      const calls = [
        call(actor, 'get'),
        call(actor, 'post', '/folders', { name: 'x' }),
        call(actor, 'put', '/folders/order', { folderIds: [folderId] }),
        call(actor, 'put', `/folders/${folderId}`, { name: 'x' }),
        call(actor, 'delete', `/folders/${folderId}`),
        call(actor, 'put', `/folders/${folderId}/videos/order`, { videoIds: [video.id] }),
        call(actor, 'post', '/videos/upload-signature', {}),
        call(actor, 'post', '/videos', { folderId, publicId: video.publicId, title: 'x' }),
        call(actor, 'put', `/videos/${video.id}`, { title: 'x' }),
        call(actor, 'delete', `/videos/${video.id}`),
      ];
      for (const c of calls) {
        const res = await c;
        expect(res.status, role).toBe(404);
        expect(res.body).toEqual({ status: 'error', message: 'Route not found' });
      }
    }
    expect((await request(app).get(GUIDE)).status).toBe(401);
    expect(JSON.stringify(await list())).toBe(before);
    expect(await prisma.storedFile.count({ where: { kind: 'GUIDE_VIDEO' } })).toBe(files);
  }, 60_000);

  it('works while publicWebsite is off', async () => {
    vi.stubEnv('FEATURES_DISABLED', 'publicWebsite');
    expect((await call(admin, 'get')).status).toBe(200);
  });
});

describe('folders', () => {
  it('created unpublished and last, renamed, published, each change audited with what changed', async () => {
    const first = await makeFolder(admin, { name: '  Start here  ', description: ' The basics ' });
    const second = await makeFolder(admin, { name: 'Guests' });
    const order = (await list()).map((f) => f.id);
    expect(order.slice(-2)).toEqual([first, second]);
    expect(await folderOf(first)).toMatchObject({ name: 'Start here', description: 'The basics', isPublished: false, videos: [] });

    const res = await call(admin, 'put', `/folders/${first}`, { name: 'Welcome', isPublished: true, description: '' });
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ id: first, name: 'Welcome', isPublished: true, description: null });
    const entries = await audits('folderId', first);
    expect(entries.map((e) => e.action)).toEqual(['GUIDE_FOLDER_CREATED', 'GUIDE_FOLDER_UPDATED']);
    expect(entries.every((e) => e.tenantId === null)).toBe(true);
    expect(entries[1]!.details).toMatchObject({
      changes: { name: { from: 'Start here', to: 'Welcome' }, isPublished: { from: false, to: true }, description: { from: 'The basics', to: null } },
    });
  });

  it('refuses a missing or long name, an unknown key, a wrong type and nothing to change', async () => {
    const id = await makeFolder(admin);
    for (const body of [{}, { name: ' ' }, { name: 'x'.repeat(81) }, { name: 'a\nb' }, { name: 'a', sortOrder: 3 }, { name: 'a', isPublished: 'yes' }]) {
      const res = await call(admin, 'post', '/folders', body);
      expect([res.status, res.body.code], JSON.stringify(body)).toEqual([422, 'GUIDE_FIELD_INVALID']);
    }
    expect((await call(admin, 'put', `/folders/${id}`, {})).status).toBe(422);
    expect((await call(admin, 'put', '/folders/none', { name: 'a' })).body.code).toBe('GUIDE_FOLDER_NOT_FOUND');
  });

  it('put in order, only by naming every folder once', async () => {
    await makeFolder(admin);
    await makeFolder(admin);
    const ids = (await list()).map((f) => f.id);
    const reversed = [...ids].reverse();
    const res = await call(admin, 'put', '/folders/order', { folderIds: reversed });
    expect(res.status).toBe(200);
    expect(res.body.data.map((f: { id: string }) => f.id)).toEqual(reversed);
    for (const folderIds of [ids.slice(1), [...ids.slice(1), ids[1]], [...ids, 'other'], 'x', undefined]) {
      const bad = await call(admin, 'put', '/folders/order', { folderIds });
      expect([bad.status, bad.body.code]).toEqual([422, 'GUIDE_ORDER_INVALID']);
    }
    expect((await list()).map((f) => f.id)).toEqual(reversed);
    // A new one still goes last, whatever the order now is.
    const added = await makeFolder(admin);
    expect((await list()).map((f) => f.id)).toEqual([...reversed, added]);
    expect(await prisma.adminAuditEntry.count({ where: { actorUserId: admin.id, action: 'GUIDE_FOLDERS_REORDERED' } })).toBe(1);
  });

  it('removed only when empty: 409 with the count, and nothing changes', async () => {
    const id = await makeFolder(admin);
    const video = await makeVideo(admin, id);
    const refused = await call(admin, 'delete', `/folders/${id}`);
    expect([refused.status, refused.body.code]).toEqual([409, 'GUIDE_FOLDER_NOT_EMPTY']);
    expect(refused.body.message).toBe('This folder still has 1 video. Move or remove it first.');
    expect(await videoIdsOf(id)).toEqual([video.id]);
    expect((await storedFile(video.publicId)).status).toBe('ATTACHED');

    expect((await call(admin, 'delete', `/videos/${video.id}`)).status).toBe(200);
    expect((await call(admin, 'delete', `/folders/${id}`)).status).toBe(200);
    expect(await folderOf(id)).toBeUndefined();
    expect((await call(admin, 'delete', `/folders/${id}`)).status).toBe(404);
    expect((await audits('folderId', id)).map((e) => e.action)).toContain('GUIDE_FOLDER_DELETED');
  });
});

describe('the signed upload', () => {
  it('is for a video, in the guide folder, with its playback versions, and says the size limit', async () => {
    const res = await call(admin, 'post', '/videos/upload-signature', {});
    expect(res.status).toBe(200);
    const d = res.body.data;
    expect(d.uploadUrl).toMatch(/\/video\/upload$/);
    expect(d.folder).toBe('dev/platform/guide');
    expect(d.maxFileSizeBytes).toBe(100 * MB);
    const { api_key: _key, signature, ...signed } = d.params as Record<string, string>;
    expect(signed).toMatchObject({ allowed_formats: 'mp4,mov,webm', folder: 'dev/platform/guide', eager_async: 'true' });
    expect(signed['eager']!.split('|')).toHaveLength(13);
    // Every field is under the signature: none can be changed or dropped.
    const text = Object.keys(signed).sort().map((k) => `${k}=${signed[k]}`).join('&');
    expect(signature).toBe(createHash('sha1').update(text + process.env['CLOUDINARY_API_SECRET']).digest('hex'));
    expect(await storedFile(`${d.folder}/${d.publicId}`)).toMatchObject({
      kind: 'GUIDE_VIDEO', resourceType: 'VIDEO', status: 'SIGNED', tenantId: INTERNAL, uploadedByUserId: admin.id, cloudName: process.env['CLOUDINARY_CLOUD_NAME'],
    });
  });

  it('the limit can be lowered, never raised over 100 MB; a wrong value is the default', async () => {
    for (const [value, mb] of [['20', 20], ['500', 100], ['nonsense', 100], ['0', 100]] as const) {
      vi.stubEnv('GUIDE_VIDEO_MAX_MB', value);
      expect((await call(admin, 'post', '/videos/upload-signature', {})).body.data.maxFileSizeBytes, value).toBe(mb * MB);
    }
  });
});

describe('videos', () => {
  it('saved from the upload, with Cloudinary’s own size and length, unpublished and last', async () => {
    const folderId = await makeFolder(admin);
    const first = await makeVideo(admin, folderId);
    const file = await uploadVideo(admin, { bytes: 34 * MB, duration: 92.6 });
    const res = await call(admin, 'post', '/videos', { folderId, publicId: file.publicId, title: 'Invite guests', description: 'One\nTwo', durationSeconds: 5 });
    expect(res.status).toBe(201);
    expect(res.body.data).toMatchObject({
      folderId, title: 'Invite guests', description: 'One\nTwo', isPublished: false, bytes: 34 * MB, durationSeconds: 93, width: 1080, height: 1920, publicId: file.publicId,
    });
    expect(await videoIdsOf(folderId)).toEqual([first.id, res.body.data.id]);
    expect((await storedFile(file.publicId)).status).toBe('ATTACHED');
    expect((await audits('videoId', res.body.data.id)).map((e) => e.action)).toEqual(['GUIDE_VIDEO_CREATED']);
  });

  it('takes the browser’s length only when Cloudinary gives none', async () => {
    const folderId = await makeFolder(admin);
    const file = await uploadVideo(admin);
    const res = await call(admin, 'post', '/videos', { folderId, publicId: file.publicId, title: 'A', durationSeconds: 40.2 });
    expect(res.body.data.durationSeconds).toBe(40);
  });

  it('every address names exactly a version made at the upload', async () => {
    const folderId = await makeFolder(admin);
    const { data, publicId } = await makeVideo(admin, folderId);
    const signed = (await call(admin, 'post', '/videos/upload-signature', {})).body.data.params.eager.split('|') as string[];
    const base = `https://res.cloudinary.com/${process.env['CLOUDINARY_CLOUD_NAME']}/video/upload/`;
    const versionOf = (url: string) => {
      expect(url.startsWith(base)).toBe(true);
      const [transformation, extension] = url.slice(base.length).split(`/${publicId}.`);
      return `${transformation}/${extension}`;
    };
    expect(signed).toContain(versionOf(data.posterUrl));
    expect(versionOf(data.posterUrl)).toMatch(/so_auto.*\/jpg$/);
    expect(signed).toContain(versionOf(data.fallbackUrl));
    // f_auto stands for each codec that was made.
    const playback = versionOf(data.playbackUrl);
    expect(playback).toContain('/f_auto/q_auto/');
    for (const codec of ['f_webm,vc_vp9', 'f_mp4,vc_h265', 'f_mp4,vc_h264']) expect(signed).toContain(playback.replace('f_auto', codec));
  });

  it('over the limit: refused, and the file deleted', async () => {
    vi.stubEnv('GUIDE_VIDEO_MAX_MB', '20');
    const folderId = await makeFolder(admin);
    const file = await uploadVideo(admin, { bytes: 20 * MB + 1 });
    const res = await call(admin, 'post', '/videos', { folderId, publicId: file.publicId, title: 'Big' });
    expect([res.status, res.body.code]).toEqual([422, 'GUIDE_VIDEO_TOO_LARGE']);
    expect((await storedFile(file.publicId)).status).toBe('DELETE_REQUESTED');
    const fits = await uploadVideo(admin, { bytes: 20 * MB });
    expect((await call(admin, 'post', '/videos', { folderId, publicId: fits.publicId, title: 'Fits' })).status).toBe(201);
  });

  it('refuses an upload that isn’t a guide video’s, was never sent, or is already used', async () => {
    const folderId = await makeFolder(admin);
    const unsent = await uploadVideo(admin, { uploaded: false });
    const used = await makeVideo(admin, folderId);
    // An image sent where the video was signed.
    const image = await uploadVideo(admin);
    fakeCloudinary.assets.get(image.publicId)!.resourceType = 'image';
    for (const publicId of ['dev/platform/guide/unknown', unsent.publicId, used.publicId, image.publicId]) {
      const res = await call(admin, 'post', '/videos', { folderId, publicId, title: 'A' });
      expect([res.status, res.body.code], publicId).toEqual([422, 'UPLOAD_NOT_FOUND']);
    }
    const ok = await uploadVideo(admin);
    expect((await call(admin, 'post', '/videos', { folderId: 'none', publicId: ok.publicId, title: 'A' })).body.code).toBe('GUIDE_FOLDER_NOT_FOUND');
    expect((await call(admin, 'post', '/videos', { folderId, publicId: ok.publicId })).body.code).toBe('GUIDE_FIELD_INVALID');
    expect(await videoIdsOf(folderId)).toEqual([used.id]);
  });

  it('edited and published, audited with what changed', async () => {
    const folderId = await makeFolder(admin);
    const video = await makeVideo(admin, folderId);
    const res = await call(admin, 'put', `/videos/${video.id}`, { title: 'New title', isPublished: true });
    expect(res.body.data).toMatchObject({ title: 'New title', isPublished: true, folderId });
    const [, updated] = await audits('videoId', video.id);
    expect(updated).toMatchObject({ action: 'GUIDE_VIDEO_UPDATED', details: { changes: { title: { from: 'Create an event', to: 'New title' }, isPublished: { from: false, to: true } } } });
    expect((await call(admin, 'put', `/videos/${video.id}`, { publicId: 'x' })).status).toBe(422);
    expect((await call(admin, 'put', '/videos/none', { title: 'x' })).body.code).toBe('GUIDE_VIDEO_NOT_FOUND');
  });

  it('ordered in a folder, and moved to the end of another', async () => {
    const from = await makeFolder(admin);
    const to = await makeFolder(admin);
    const [a, b, c] = [await makeVideo(admin, from), await makeVideo(admin, from), await makeVideo(admin, from)];
    const [x, y] = [await makeVideo(admin, to), await makeVideo(admin, to)];
    const ordered = await call(admin, 'put', `/folders/${from}/videos/order`, { videoIds: [c.id, a.id, b.id] });
    expect(ordered.body.data.videos.map((v: { id: string }) => v.id)).toEqual([c.id, a.id, b.id]);
    const foreign = await call(admin, 'put', `/folders/${from}/videos/order`, { videoIds: [c.id, a.id, x.id] });
    expect([foreign.status, foreign.body.code]).toEqual([422, 'GUIDE_ORDER_INVALID']);

    expect((await call(admin, 'put', `/videos/${c.id}`, { folderId: to })).status).toBe(200);
    expect(await videoIdsOf(from)).toEqual([a.id, b.id]);
    expect(await videoIdsOf(to)).toEqual([x.id, y.id, c.id]);
    expect((await call(admin, 'put', `/videos/${c.id}`, { folderId: 'none' })).body.code).toBe('GUIDE_FOLDER_NOT_FOUND');
    // Its own folder again isn't a move.
    await call(admin, 'put', `/videos/${x.id}`, { folderId: to });
    expect(await videoIdsOf(to)).toEqual([x.id, y.id, c.id]);
    // A new one goes last, whatever the order now is.
    await call(admin, 'put', `/folders/${to}/videos/order`, { videoIds: [c.id, x.id, y.id] });
    const added = await makeVideo(admin, to);
    expect(await videoIdsOf(to)).toEqual([c.id, x.id, y.id, added.id]);
  });

  it('removed with its file at Cloudinary; a failed delete is retried', async () => {
    const folderId = await makeFolder(admin);
    const video = await makeVideo(admin, folderId);
    expect((await call(admin, 'delete', `/videos/${video.id}`)).status).toBe(200);
    expect(await videoIdsOf(folderId)).toEqual([]);
    expect(fakeCloudinary.callsTo('destroy').map((c) => [c.resourceType, c.publicIds[0], c.params['invalidate']])).toEqual([['video', video.publicId, 'true']]);
    expect(fakeCloudinary.assets.has(video.publicId)).toBe(false);
    expect((await storedFile(video.publicId)).status).toBe('DELETED');
    expect((await audits('videoId', video.id)).map((e) => e.action)).toEqual(['GUIDE_VIDEO_CREATED', 'GUIDE_VIDEO_DELETED']);
    expect((await call(admin, 'delete', `/videos/${video.id}`)).status).toBe(404);

    const stuck = await makeVideo(admin, folderId);
    fakeCloudinary.failDestroy.add(stuck.publicId);
    expect((await call(admin, 'delete', `/videos/${stuck.id}`)).status).toBe(200);
    expect((await storedFile(stuck.publicId)).status).toBe('DELETE_REQUESTED');
    fakeCloudinary.failDestroy.clear();
    await storageDeletionWorker.deleteNow([stuck.fileId], new Date(Date.now() + 5 * 60_000));
    expect((await storedFile(stuck.publicId)).status).toBe('DELETED');
  });

  it('changes wait their turn: one held, another waits', async () => {
    let release!: () => void;
    const held = new Promise<void>((r) => { release = r; });
    let taken!: () => void;
    const isTaken = new Promise<void>((r) => { taken = r; });
    const holder = prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended('get-started-guide', 0))`;
      taken();
      await held;
    }, { timeout: 20_000 });
    await isTaken;
    let done = false;
    const pending = makeFolder(admin, { name: 'Waits' }).then((id) => { done = true; return id; });
    await new Promise((r) => setTimeout(r, 700));
    expect(done).toBe(false);
    release();
    await holder;
    expect((await folderOf(await pending)).name).toBe('Waits');
  });
});

describe('the guide’s own Cloudinary account', () => {
  const separate = () => {
    vi.stubEnv('GUIDE_CLOUDINARY_CLOUD_NAME', 'guide-cloud');
    vi.stubEnv('GUIDE_CLOUDINARY_API_KEY', 'guide-key');
    vi.stubEnv('GUIDE_CLOUDINARY_API_SECRET', 'guide-secret');
  };
  const MAIN = () => process.env['CLOUDINARY_CLOUD_NAME'];

  it('new videos go there; earlier ones still play from and are deleted from the main one', async () => {
    const folderId = await makeFolder(admin);
    const before = await makeVideo(admin, folderId);
    separate();
    const sign = (await call(admin, 'post', '/videos/upload-signature', {})).body.data;
    expect([sign.cloudName, sign.apiKey]).toEqual(['guide-cloud', 'guide-key']);
    expect(sign.uploadUrl).toBe('https://api.cloudinary.com/v1_1/guide-cloud/video/upload');
    fakeCloudinary.calls = [];
    const after = await makeVideo(admin, folderId);
    expect(fakeCloudinary.callsTo('explicit').map((c) => [c.cloudName, c.params['api_key']])).toEqual([['guide-cloud', 'guide-key']]);
    const videos = (await folderOf(folderId)).videos as unknown as { playbackUrl: string; posterUrl: string }[];
    expect(videos.map((v) => v.playbackUrl.split('/')[3])).toEqual([MAIN(), 'guide-cloud']);
    expect(videos.map((v) => v.posterUrl.split('/')[3])).toEqual([MAIN(), 'guide-cloud']);
    await call(admin, 'delete', `/videos/${before.id}`);
    await call(admin, 'delete', `/videos/${after.id}`);
    expect(fakeCloudinary.callsTo('destroy').map((c) => [c.cloudName, c.publicIds[0]])).toEqual([[MAIN(), before.publicId], ['guide-cloud', after.publicId]]);
  });

  it('half set stops the start; its notifications are accepted; the weekly report reads both accounts', async () => {
    expect(() => assertGuideCloudinaryConfigValid()).not.toThrow();
    vi.stubEnv('GUIDE_CLOUDINARY_CLOUD_NAME', 'guide-cloud');
    expect(() => assertGuideCloudinaryConfigValid()).toThrow(/GUIDE_CLOUDINARY_API_KEY/);
    const now = String(Math.floor(Date.now() / 1000));
    vi.unstubAllEnvs();
    const signature = signNotification('{}', now, 'sha1', 'guide-secret');
    expect(isNotificationSignatureValid('{}', signature, now)).toBe(false);
    separate();
    expect(isNotificationSignatureValid('{}', signature, now)).toBe(true);
    expect(isNotificationSignatureValid('{}', signNotification('{}', now), now)).toBe(true);
    expect(isNotificationSignatureValid('{}', signNotification('{}', now, 'sha1', 'other'), now)).toBe(false);
    fakeCloudinary.calls = [];
    await reconcile();
    const listed = fakeCloudinary.callsTo('list').filter((c) => c.params['prefix'] === 'dev/');
    expect(new Set(listed.map((c) => c.cloudName))).toEqual(new Set([MAIN(), 'guide-cloud']));
  });
});
