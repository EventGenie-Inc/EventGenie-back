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

const CLOUD = () => `https://res.cloudinary.com/${process.env['CLOUDINARY_CLOUD_NAME']}/video/upload`;
const poster = (publicId: string, width: number) => `${CLOUD()}/c_limit,w_${width}/so_auto/f_auto/q_auto/${publicId}.jpg`;
const srcSet = (publicId: string, sizes: [asked: number, real: number][]) => sizes.map(([asked, real]) => `${poster(publicId, asked)} ${real}w`).join(', ');
const posters = (publicId: string) => ({ posterUrl: poster(publicId, 640), posterSrcSet: srcSet(publicId, [[320, 320], [640, 640], [960, 960]]) });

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
        ...posters(v.publicId), playbackUrl: v.data.playbackUrl, fallbackUrl: v.data.fallbackUrl,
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

  it('posters by width, for landscape and upright, never said to be wider than the video', async () => {
    const id = await makeFolder(admin, { isPublished: true });
    const cases: [width: number | null, height: number | null, sizes: [number, number][]][] = [
      [1920, 1080, [[320, 320], [640, 640], [960, 960]]],
      [1080, 1920, [[320, 320], [640, 640], [960, 960]]],
      [720, 1280, [[320, 320], [640, 640], [960, 720]]],
      [640, 360, [[320, 320], [640, 640]]],
      [480, 848, [[320, 320], [640, 480]]],
      [null, null, [[320, 320], [640, 640], [960, 960]]],
    ];
    const made: { publicId: string }[] = [];
    for (const [width, height] of cases) {
      const video = await makeVideo(admin, id, { isPublished: true });
      await prisma.guideVideo.update({ where: { id: video.id }, data: { width, height } });
      made.push(video);
    }
    const videos = (await guide([id]))[0]!.videos as unknown as { posterUrl: string; posterSrcSet: string }[];
    cases.forEach(([width, , sizes], i) => {
      expect(videos[i]!.posterUrl, String(width)).toBe(poster(made[i]!.publicId, 640));
      expect(videos[i]!.posterSrcSet, String(width)).toBe(srcSet(made[i]!.publicId, sizes));
    });
  });

  it('every poster size is made at the upload, in each format f_auto serves', async () => {
    const id = await makeFolder(admin, { isPublished: true });
    const { publicId } = await makeVideo(admin, id, { isPublished: true });
    const eager = ((await call(admin, 'post', '/videos/upload-signature', {})).body.data.params.eager as string).split('|');
    const video = (await guide([id]))[0]!.videos[0] as unknown as { posterUrl: string; posterSrcSet: string };
    const urls = [video.posterUrl, ...video.posterSrcSet.split(', ').map((part) => part.split(' ')[0]!)];
    expect(urls).toHaveLength(4);
    for (const url of urls) {
      const version = url.slice(CLOUD().length + 1).replace(`/${publicId}.`, '/');
      // The exact stored versions f_auto reuses, as measured on Cloudinary.
      for (const format of ['f_avif,fl_aavif', 'f_webp', 'f_auto']) expect(eager).toContain(version.replace('f_auto', format));
    }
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
