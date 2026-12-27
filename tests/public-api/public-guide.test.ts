import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, vi } from 'vitest';
import { createActor, installFirebaseMock, prisma, type Actor } from '../helpers/team.js';
import { clearPublicCache } from '../../src/modules/public-website/public-cache.util.js';
import { call, cleanGuide, makeFolder, makeVideo } from '../guide/helpers.js';
import { ALLOWED, makePublicKey, publicGet } from './helpers.js';

// ─────────────────────────────────────────
//  Ticket 19, Round 1: GET /public/v1/guide — published folders in order,
//  each with its published videos in order, with the public API's key,
//  origin and limits, and working while publicWebsite is off.
// ─────────────────────────────────────────

let admin: Actor;
let key: string;

beforeAll(async () => {
  admin = await createActor('SUPER_ADMIN', null);
  key = (await makePublicKey(admin.id)).key;
}, 60_000);
beforeEach(() => {
  installFirebaseMock();
  vi.stubEnv('ALLOWED_ORIGINS', ALLOWED);
  vi.stubEnv('PUBLIC_API_CACHE_TTL_MS', '0');
  clearPublicCache();
});
afterEach(() => {
  vi.unstubAllEnvs();
  clearPublicCache();
});
afterAll(async () => {
  await cleanGuide([admin.id]);
  await prisma.apiKey.deleteMany({ where: { createdByUserId: admin.id } });
  await prisma.user.delete({ where: { id: admin.id } });
}, 60_000);

type Folder = { id: string; videos: { id: string }[] } & Record<string, unknown>;
const guide = async (ids: string[]) => {
  const res = await publicGet('/public/v1/guide', key);
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return (res.body.data as Folder[]).filter((f) => ids.includes(f.id));
};

describe('GET /public/v1/guide', () => {
  it('published folders and videos only, in their order, with exactly the public fields', async () => {
    const shown = await makeFolder(admin, { name: 'Shown', description: 'About', isPublished: true });
    const hidden = await makeFolder(admin, { name: 'Hidden' });
    const empty = await makeFolder(admin, { name: 'Empty', isPublished: true });
    const a = await makeVideo(admin, shown, { title: 'A', isPublished: true });
    const draft = await makeVideo(admin, shown, { title: 'Draft' });
    const b = await makeVideo(admin, shown, { title: 'B', isPublished: true });
    await makeVideo(admin, hidden, { title: 'In a hidden folder', isPublished: true });
    const mine = [shown, hidden, empty];

    let folders = await guide(mine);
    expect(folders.map((f) => f.id)).toEqual([shown, empty]);
    expect(folders[1]!.videos).toEqual([]);
    expect(folders[0]!.videos.map((v) => v.id)).toEqual([a.id, b.id]);
    expect(folders[0]).toEqual({
      id: shown, name: 'Shown', description: 'About',
      videos: [a, b].map((v, i) => ({
        id: v.id, title: ['A', 'B'][i], description: null, durationSeconds: 61, width: 1080, height: 1920,
        posterUrl: v.data.posterUrl, playbackUrl: v.data.playbackUrl, fallbackUrl: v.data.fallbackUrl,
      })),
    });

    await call(admin, 'put', `/folders/${shown}/videos/order`, { videoIds: [b.id, draft.id, a.id] });
    const all = (await call(admin, 'get')).body.data.map((f: { id: string }) => f.id) as string[];
    await call(admin, 'put', '/folders/order', { folderIds: [...all].reverse() });
    folders = await guide(mine);
    expect(folders.map((f) => f.id)).toEqual([empty, shown]);
    expect(folders[1]!.videos.map((v) => v.id)).toEqual([b.id, a.id]);

    await call(admin, 'put', `/videos/${b.id}`, { isPublished: false });
    await call(admin, 'put', `/folders/${empty}`, { isPublished: false });
    folders = await guide(mine);
    expect(folders.map((f) => [f.id, f.videos.map((v) => v.id)])).toEqual([[shown, [a.id]]]);
  });

  it('works while publicWebsite is off, when the rest of the public API is gone', async () => {
    const id = await makeFolder(admin, { isPublished: true });
    vi.stubEnv('FEATURES_DISABLED', 'publicWebsite,publicEvents,vendors');
    expect((await guide([id])).map((f) => f.id)).toEqual([id]);
    for (const path of ['ping', 'events', 'vendors']) expect((await publicGet(`/public/v1/${path}`, key)).status, path).toBe(404);
  });

  it('needs the key and its origin, publicWebsite on or off', async () => {
    for (const off of ['', 'publicWebsite']) {
      vi.stubEnv('FEATURES_DISABLED', off);
      expect((await publicGet('/public/v1/guide', null)).body.code).toBe('API_KEY_REQUIRED');
      expect((await publicGet('/public/v1/guide', 'evl_pk_wrong')).body.code).toBe('API_KEY_INVALID');
      expect((await publicGet('/public/v1/guide', key, {}, 'http://localhost:4200')).body.code).toBe('API_KEY_ORIGIN_NOT_ALLOWED');
    }
  });

  it('counts against the visitor’s limit', async () => {
    vi.stubEnv('PUBLIC_API_RATE_LIMIT_PER_IP', '2');
    const ask = () => publicGet('/public/v1/guide', key).set('X-Forwarded-For', '203.0.113.77');
    expect([(await ask()).status, (await ask()).status, (await ask()).status]).toEqual([200, 200, 429]);
  });

  it('is cached like the other reads', async () => {
    vi.stubEnv('PUBLIC_API_CACHE_TTL_MS', '60000');
    const id = await makeFolder(admin, { name: 'Before', isPublished: true });
    const res = await publicGet('/public/v1/guide', key);
    expect(res.headers['cache-control']).toBe('public, max-age=60');
    expect(res.headers['vary']).toContain('X-Api-Key');
    await call(admin, 'put', `/folders/${id}`, { name: 'After' });
    expect((await guide([id]))[0]!['name']).toBe('Before');
    clearPublicCache();
    expect((await guide([id]))[0]!['name']).toBe('After');
  });
});
