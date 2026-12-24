import { createHash, randomUUID } from 'crypto';
import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, vi } from 'vitest';
import request from 'supertest';
import app from '../../src/app.js';
import { createActor, createTenant, installFirebaseMock, headersFor, deleteTenantsDeep, prisma, type Actor } from '../helpers/team.js';

// ─────────────────────────────────────────
//  Ticket 18, Round 1: THE PUBLIC API'S KEYS
//
//  The super admin makes a publishable key (the full key shown once, stored
//  only as a hash with a short visible prefix), lists keys (prefix only) and
//  revokes them, every change audited. GET /public/v1/ping proves the gate:
//  a valid, unrevoked key from the X-Api-Key header, used from one of its
//  allowed origins, rate-limited per caller and per key, its last use
//  recorded.
// ─────────────────────────────────────────

const WWW = 'https://www.e-velope.co.za';
const STAGING = 'https://staging.e-velope.co.za';
const tenantIds: string[] = [];
const startedAt = new Date();
let superAdmin: Actor;
let tenantAdmin: Actor;

const asSuper = () => headersFor(superAdmin);
const sha256 = (value: string) => createHash('sha256').update(value).digest('hex');

beforeAll(async () => {
  superAdmin = await createActor('SUPER_ADMIN', null);
  const tenant = await createTenant();
  tenantIds.push(tenant.id);
  tenantAdmin = await createActor('TENANT_ADMIN', tenant.id);
}, 60_000);

afterAll(async () => {
  // A key the tenant admin made too (only if the gate were broken), so
  // their user can still be removed.
  await prisma.apiKey.deleteMany({ where: { createdByUserId: { in: [superAdmin.id, tenantAdmin.id] } } });
  await prisma.adminAuditEntry.deleteMany({ where: { actorUserId: superAdmin.id } });
  await deleteTenantsDeep(tenantIds);
  await prisma.termsAcceptance.deleteMany({ where: { userId: superAdmin.id } });
  await prisma.user.delete({ where: { id: superAdmin.id } });
}, 60_000);

beforeEach(() => {
  installFirebaseMock();
  // The CORS allowlist these tests run against: two of e-velope's sites.
  vi.stubEnv('ALLOWED_ORIGINS', `${WWW},${STAGING},http://localhost:4200`);
});

afterEach(() => {
  vi.unstubAllEnvs();
});

const makeKey = async (body: Record<string, unknown> = {}) => {
  const res = await request(app)
    .post('/api/admin/api-keys')
    .set(asSuper())
    .send({ name: `Website ${randomUUID().slice(0, 6)}`, allowedOrigins: [WWW], ...body });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body.data as { id: string; key: string; keyPrefix: string; name: string; rateLimitPerMinute: number };
};

// Each call from its own IP unless told, so the per-caller limit never
// mixes tests up.
const ping = (key: string | null, origin: string | null = WWW, ip = `10.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}`) => {
  const req = request(app).get('/public/v1/ping').set('X-Forwarded-For', ip);
  if (key !== null) req.set('X-Api-Key', key);
  if (origin !== null) req.set('Origin', origin);
  return req;
};

describe('making a key', () => {
  it('shows the full key once; stores only its hash and prefix; lists the prefix only; audited without the key', async () => {
    const res = await request(app)
      .post('/api/admin/api-keys')
      .set(asSuper())
      .send({ name: '  Public website  ', allowedOrigins: [WWW, STAGING, WWW] });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    expect(res.headers['cache-control']).toBe('no-store');
    const created = res.body.data;
    expect(created.key).toMatch(/^evl_pk_[A-Za-z0-9_-]{43}$/);
    expect(created).toMatchObject({
      name: 'Public website',
      kind: 'PUBLISHABLE',
      keyPrefix: created.key.slice(0, 14),
      allowedOrigins: [WWW, STAGING],
      rateLimitPerMinute: 10_000,
      createdBy: { id: superAdmin.id, email: superAdmin.email },
      lastUsedAt: null,
      revokedAt: null,
      status: 'ACTIVE',
    });
    expect(created).not.toHaveProperty('keyHash');

    // Stored hashed: the SHA-256, never the key, anywhere in the row.
    const row = await prisma.apiKey.findUniqueOrThrow({ where: { id: created.id } });
    expect(row.keyHash).toBe(sha256(created.key));
    expect(JSON.stringify(row)).not.toContain(created.key);
    expect(row.keyPrefix).toBe(created.key.slice(0, 14));
    expect(row.rateLimitPerMinute).toBe(10_000);

    // The list: the prefix, never the key or the hash.
    const list = await request(app).get('/api/admin/api-keys').set(asSuper());
    expect(list.status).toBe(200);
    const listed = list.body.data.find((k: { id: string }) => k.id === created.id);
    expect(listed).toMatchObject({ keyPrefix: created.keyPrefix, status: 'ACTIVE', rateLimitPerMinute: 10_000 });
    expect(listed).not.toHaveProperty('key');
    expect(listed).not.toHaveProperty('keyHash');
    expect(JSON.stringify(list.body)).not.toContain(created.key);
    expect(JSON.stringify(list.body)).not.toContain(row.keyHash);

    // Audited, platform-wide, with neither the key nor its hash; the
    // catch-all adds nothing on top.
    const entries = await prisma.adminAuditEntry.findMany({ where: { actorUserId: superAdmin.id, action: { in: ['API_KEY_CREATED', 'API_WRITE'] } } });
    const entry = entries.find((e) => e.action === 'API_KEY_CREATED' && (e.details as { apiKeyId?: string }).apiKeyId === created.id);
    expect(entry?.tenantId).toBeNull();
    expect(entry?.details).toEqual({ apiKeyId: created.id, name: 'Public website', kind: 'PUBLISHABLE', keyPrefix: created.keyPrefix, allowedOrigins: [WWW, STAGING], rateLimitPerMinute: 10_000 });
    expect(JSON.stringify(entries)).not.toContain(created.key);
    expect(JSON.stringify(entries)).not.toContain(row.keyHash);
    expect(entries.some((e) => e.action === 'API_WRITE' && JSON.stringify(e.details).includes('/api/admin/api-keys'))).toBe(false);

    // Never shown again: no later answer carries it.
    const revoked = await request(app).post(`/api/admin/api-keys/${created.id}/revoke`).set(asSuper());
    expect(JSON.stringify(revoked.body)).not.toContain(created.key);
  }, 60_000);

  it('two keys are different, each its own hash', async () => {
    const a = await makeKey();
    const b = await makeKey();
    expect(a.key).not.toBe(b.key);
    const rows = await prisma.apiKey.findMany({ where: { id: { in: [a.id, b.id] } } });
    expect(new Set(rows.map((r) => r.keyHash)).size).toBe(2);
  }, 60_000);

  it('refuses a bad name, a secret key, an unknown kind and bad origins (422, nothing made)', async () => {
    const before = await prisma.apiKey.count();
    const refused = async (body: Record<string, unknown>, code: string) => {
      const res = await request(app).post('/api/admin/api-keys').set(asSuper()).send({ name: 'Key', allowedOrigins: [WWW], ...body });
      expect(res.status, JSON.stringify(body)).toBe(422);
      expect(res.body.code, JSON.stringify(body)).toBe(code);
      expect(JSON.stringify(res.body)).not.toMatch(/evl_[ps]k_/);
    };
    await refused({ name: undefined }, 'API_KEY_NAME_REQUIRED');
    await refused({ name: '   ' }, 'API_KEY_NAME_REQUIRED');
    await refused({ name: 'x'.repeat(61) }, 'API_KEY_NAME_REQUIRED');
    await refused({ kind: 'SECRET' }, 'API_KEY_KIND_NOT_AVAILABLE');
    await refused({ kind: 'publishable' }, 'API_KEY_KIND_INVALID');
    await refused({ allowedOrigins: undefined }, 'API_KEY_ORIGINS_INVALID');
    await refused({ allowedOrigins: [] }, 'API_KEY_ORIGINS_INVALID');
    await refused({ allowedOrigins: WWW }, 'API_KEY_ORIGINS_INVALID');
    await refused({ allowedOrigins: [`${WWW}/`] }, 'API_KEY_ORIGINS_INVALID');
    await refused({ allowedOrigins: [`${WWW}/events`] }, 'API_KEY_ORIGINS_INVALID');
    await refused({ allowedOrigins: ['www.e-velope.co.za'] }, 'API_KEY_ORIGINS_INVALID');
    await refused({ allowedOrigins: ['ftp://www.e-velope.co.za'] }, 'API_KEY_ORIGINS_INVALID');
    await refused({ allowedOrigins: [42] }, 'API_KEY_ORIGINS_INVALID');
    // Not one of this server's own sites (the CORS allowlist).
    await refused({ allowedOrigins: [WWW, 'https://example.com'] }, 'API_KEY_ORIGINS_INVALID');
    await refused({ allowedOrigins: Array.from({ length: 11 }, () => WWW) }, 'API_KEY_ORIGINS_INVALID');
    for (const rateLimitPerMinute of [0, -1, 1.5, '100', null, 1_000_001, true]) {
      await refused({ rateLimitPerMinute }, 'API_KEY_RATE_LIMIT_INVALID');
    }
    expect(await prisma.apiKey.count()).toBe(before);
  }, 60_000);

  it('a key may be made with its own rate limit, audited', async () => {
    const key = await makeKey({ rateLimitPerMinute: 250 });
    expect(key).toMatchObject({ rateLimitPerMinute: 250 });
    expect((await prisma.apiKey.findUniqueOrThrow({ where: { id: key.id } })).rateLimitPerMinute).toBe(250);
    const entry = await prisma.adminAuditEntry.findFirstOrThrow({
      where: { action: 'API_KEY_CREATED', details: { path: ['apiKeyId'], equals: key.id } },
    });
    expect(entry.details).toMatchObject({ rateLimitPerMinute: 250 });
    expect((await makeKey({ rateLimitPerMinute: 1_000_000 })).rateLimitPerMinute).toBe(1_000_000);
  }, 60_000);

  it('a key may name the frontend\'s own origin (FRONTEND_BASE_URL), which CORS always allows', async () => {
    vi.stubEnv('ALLOWED_ORIGINS', '');
    vi.stubEnv('FRONTEND_BASE_URL', 'https://dev.e-velope.co.za');
    const key = await makeKey({ allowedOrigins: ['https://dev.e-velope.co.za'] });
    expect((await ping(key.key, 'https://dev.e-velope.co.za')).status).toBe(200);
  }, 60_000);
});

describe('only the super admin manages keys', () => {
  it('anyone else gets the global 404 (or 401 signed out), and nothing changes', async () => {
    const key = await makeKey();
    const asTenant = headersFor(tenantAdmin);
    for (const res of [
      await request(app).get('/api/admin/api-keys').set(asTenant),
      await request(app).post('/api/admin/api-keys').set(asTenant).send({ name: 'Mine', allowedOrigins: [WWW] }),
      await request(app).post(`/api/admin/api-keys/${key.id}/revoke`).set(asTenant),
      await request(app).patch(`/api/admin/api-keys/${key.id}`).set(asTenant).send({ rateLimitPerMinute: 1 }),
    ]) {
      expect(res.status).toBe(404);
      expect(res.body).toEqual({ status: 'error', message: 'Route not found' });
    }
    expect((await request(app).get('/api/admin/api-keys')).status).toBe(401);
    expect((await request(app).post('/api/admin/api-keys').send({ name: 'Anon', allowedOrigins: [WWW] })).status).toBe(401);
    expect((await request(app).patch(`/api/admin/api-keys/${key.id}`).send({ rateLimitPerMinute: 1 })).status).toBe(401);
    expect(await prisma.apiKey.findUniqueOrThrow({ where: { id: key.id } })).toMatchObject({ revokedAt: null, rateLimitPerMinute: 10_000 });
    expect(await prisma.apiKey.count({ where: { createdByUserId: tenantAdmin.id } })).toBe(0);
    expect(await prisma.apiKey.count({ where: { name: { in: ['Mine', 'Anon'] }, createdAt: { gte: startedAt } } })).toBe(0);
  }, 60_000);

  it('behind publicWebsite: off, a tenant admin still gets 404 and the super admin still manages keys', async () => {
    vi.stubEnv('FEATURES_DISABLED', 'publicWebsite');
    expect((await request(app).get('/api/admin/api-keys').set(headersFor(tenantAdmin))).status).toBe(404);
    expect((await request(app).get('/api/admin/api-keys').set(asSuper())).status).toBe(200);
  }, 60_000);
});

describe('changing a key', () => {
  it('its rate limit and name: saved, audited with what changed; the key itself unchanged', async () => {
    const key = await makeKey({ name: 'Website' });
    const res = await request(app).patch(`/api/admin/api-keys/${key.id}`).set(asSuper()).send({ rateLimitPerMinute: 25_000, name: '  Website (www)  ' });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.data).toMatchObject({ id: key.id, name: 'Website (www)', rateLimitPerMinute: 25_000, keyPrefix: key.keyPrefix, status: 'ACTIVE' });
    expect(res.body.data).not.toHaveProperty('key');
    expect(JSON.stringify(res.body)).not.toContain(key.key);
    expect(await prisma.apiKey.findUniqueOrThrow({ where: { id: key.id } })).toMatchObject({ name: 'Website (www)', rateLimitPerMinute: 25_000, keyHash: sha256(key.key) });

    const entries = await prisma.adminAuditEntry.findMany({ where: { action: 'API_KEY_UPDATED', details: { path: ['apiKeyId'], equals: key.id } } });
    expect(entries).toHaveLength(1);
    expect(entries[0]!.actorUserId).toBe(superAdmin.id);
    expect(entries[0]!.tenantId).toBeNull();
    expect(entries[0]!.details).toEqual({
      apiKeyId: key.id,
      keyPrefix: key.keyPrefix,
      changes: { name: { from: 'Website', to: 'Website (www)' }, rateLimitPerMinute: { from: 10_000, to: 25_000 } },
    });
    // The catch-all adds nothing on top.
    expect(await prisma.adminAuditEntry.count({ where: { actorUserId: superAdmin.id, action: 'API_WRITE', details: { path: ['path'], string_contains: key.id } } })).toBe(0);

    // Only the rate limit: only it in the entry.
    await request(app).patch(`/api/admin/api-keys/${key.id}`).set(asSuper()).send({ rateLimitPerMinute: 5_000 });
    const second = await prisma.adminAuditEntry.findMany({ where: { action: 'API_KEY_UPDATED', details: { path: ['apiKeyId'], equals: key.id } }, orderBy: { createdAt: 'desc' } });
    expect(second).toHaveLength(2);
    expect((second[0]!.details as { changes: unknown }).changes).toEqual({ rateLimitPerMinute: { from: 25_000, to: 5_000 } });

    // The same values again: nothing saved, nothing recorded.
    const same = await request(app).patch(`/api/admin/api-keys/${key.id}`).set(asSuper()).send({ rateLimitPerMinute: 5_000, name: 'Website (www)' });
    expect(same.status).toBe(200);
    expect(same.body.data.rateLimitPerMinute).toBe(5_000);
    expect(await prisma.adminAuditEntry.count({ where: { action: 'API_KEY_UPDATED', details: { path: ['apiKeyId'], equals: key.id } } })).toBe(2);
  }, 60_000);

  it('refuses bad values, an empty change, a revoked key (409) and an unknown one (404), changing nothing', async () => {
    const key = await makeKey();
    const patch = (body: unknown, id = key.id) => request(app).patch(`/api/admin/api-keys/${id}`).set(asSuper()).send(body as object);
    for (const rateLimitPerMinute of [0, -5, 2.5, '600', null, 1_000_001, false]) {
      const res = await patch({ rateLimitPerMinute });
      expect(res.status, String(rateLimitPerMinute)).toBe(422);
      expect(res.body.code).toBe('API_KEY_RATE_LIMIT_INVALID');
    }
    expect((await patch({ name: '  ' })).body.code).toBe('API_KEY_NAME_REQUIRED');
    const empty = await patch({});
    expect(empty.status).toBe(422);
    expect(empty.body.code).toBe('API_KEY_NOTHING_TO_UPDATE');
    // The origins and kind aren't changed here.
    expect((await patch({ allowedOrigins: [STAGING] })).body.code).toBe('API_KEY_NOTHING_TO_UPDATE');
    const unknown = await patch({ rateLimitPerMinute: 5 }, 'not-a-key');
    expect(unknown.status).toBe(404);
    expect(unknown.body.code).toBe('API_KEY_NOT_FOUND');

    await request(app).post(`/api/admin/api-keys/${key.id}/revoke`).set(asSuper());
    const revoked = await patch({ rateLimitPerMinute: 5 });
    expect(revoked.status).toBe(409);
    expect(revoked.body.code).toBe('API_KEY_ALREADY_REVOKED');

    expect(await prisma.apiKey.findUniqueOrThrow({ where: { id: key.id } })).toMatchObject({ rateLimitPerMinute: 10_000, allowedOrigins: [WWW] });
    expect(await prisma.adminAuditEntry.count({ where: { action: 'API_KEY_UPDATED', details: { path: ['apiKeyId'], equals: key.id } } })).toBe(0);
  }, 60_000);
});

describe('revoking a key', () => {
  it('refuses it from then on, audited; a second revoke is a 409; an unknown key a 404', async () => {
    const key = await makeKey();
    expect((await ping(key.key)).status).toBe(200);

    const res = await request(app).post(`/api/admin/api-keys/${key.id}/revoke`).set(asSuper());
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.data).toMatchObject({ id: key.id, status: 'REVOKED' });
    expect(res.body.data.revokedAt).not.toBeNull();

    const refused = await ping(key.key);
    expect(refused.status).toBe(401);
    expect(refused.body.code).toBe('API_KEY_INVALID');

    const entry = await prisma.adminAuditEntry.findFirstOrThrow({
      where: { actorUserId: superAdmin.id, action: 'API_KEY_REVOKED', details: { path: ['apiKeyId'], equals: key.id } },
    });
    expect(entry.tenantId).toBeNull();
    expect(entry.details).toEqual({ apiKeyId: key.id, name: key.name, keyPrefix: key.keyPrefix });

    const again = await request(app).post(`/api/admin/api-keys/${key.id}/revoke`).set(asSuper());
    expect(again.status).toBe(409);
    expect(again.body.code).toBe('API_KEY_ALREADY_REVOKED');
    expect(await prisma.adminAuditEntry.count({ where: { action: 'API_KEY_REVOKED', details: { path: ['apiKeyId'], equals: key.id } } })).toBe(1);

    const unknown = await request(app).post('/api/admin/api-keys/not-a-key/revoke').set(asSuper());
    expect(unknown.status).toBe(404);
    expect(unknown.body.code).toBe('API_KEY_NOT_FOUND');
  }, 60_000);
});

describe('GET /public/v1/ping: the key gate', () => {
  it('a valid key from an allowed origin passes', async () => {
    const key = await makeKey();
    const res = await ping(key.key);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body).toEqual({ status: 'ok', data: { ok: true } });
    // The browser may read the answer.
    expect(res.headers['access-control-allow-origin']).toBe(WWW);
  }, 60_000);

  it('no key, a wrong key, a key off by one character, and a revoked key are refused (401)', async () => {
    const key = await makeKey();
    const none = await ping(null);
    expect(none.status).toBe(401);
    expect(none.body.code).toBe('API_KEY_REQUIRED');
    const blank = await ping('   ');
    expect(blank.body.code).toBe('API_KEY_REQUIRED');

    for (const wrong of ['evl_pk_nope', `${key.key}x`, key.key.slice(0, -1), key.keyPrefix, sha256(key.key)]) {
      const res = await ping(wrong);
      expect(res.status, wrong).toBe(401);
      expect(res.body.code).toBe('API_KEY_INVALID');
    }

    await prisma.apiKey.update({ where: { id: key.id }, data: { revokedAt: new Date() } });
    const revoked = await ping(key.key);
    expect(revoked.status).toBe(401);
    expect(revoked.body).toEqual({ status: 'error', message: "This API key isn't valid.", code: 'API_KEY_INVALID' });
  }, 60_000);

  it('a SECRET key is reserved: refused even when one exists', async () => {
    const raw = `evl_sk_${randomUUID()}`;
    await prisma.apiKey.create({
      data: { name: 'Reserved', kind: 'SECRET', keyHash: sha256(raw), keyPrefix: raw.slice(0, 14), allowedOrigins: [WWW], createdByUserId: superAdmin.id },
    });
    const res = await ping(raw);
    expect(res.status).toBe(401);
    expect(res.body.code).toBe('API_KEY_INVALID');
  }, 60_000);

  it('the origin check: only the key\'s own origins, exactly; none at all is refused', async () => {
    const key = await makeKey({ allowedOrigins: [WWW] });
    // Another of e-velope's sites (CORS lets it through), but not this key's.
    const other = await ping(key.key, STAGING);
    expect(other.status).toBe(403);
    expect(other.body.code).toBe('API_KEY_ORIGIN_NOT_ALLOWED');
    // A server-side call with no Origin.
    const noOrigin = await ping(key.key, null);
    expect(noOrigin.status).toBe(403);
    expect(noOrigin.body.code).toBe('API_KEY_ORIGIN_NOT_ALLOWED');
    // Near misses.
    for (const origin of ['https://www.e-velope.co.za:8443', 'http://www.e-velope.co.za', 'https://e-velope.co.za']) {
      vi.stubEnv('ALLOWED_ORIGINS', `${WWW},${origin}`);
      expect((await ping(key.key, origin)).body.code, origin).toBe('API_KEY_ORIGIN_NOT_ALLOWED');
    }
    // A site this server doesn't serve at all: CORS refuses it first.
    vi.stubEnv('ALLOWED_ORIGINS', WWW);
    expect((await ping(key.key, 'https://example.com')).status).toBe(403);
    // The key's own origin still passes.
    expect((await ping(key.key, WWW)).status).toBe(200);

    // A key for two origins works from both.
    vi.stubEnv('ALLOWED_ORIGINS', `${WWW},${STAGING}`);
    const both = await makeKey({ allowedOrigins: [WWW, STAGING] });
    expect((await ping(both.key, WWW)).status).toBe(200);
    expect((await ping(both.key, STAGING)).status).toBe(200);
  }, 60_000);

  it('a browser\'s preflight from an allowed site may send the key header', async () => {
    const res = await request(app)
      .options('/public/v1/ping')
      .set('Origin', WWW)
      .set('Access-Control-Request-Method', 'GET')
      .set('Access-Control-Request-Headers', 'x-api-key');
    expect(res.status).toBe(204);
    expect(res.headers['access-control-allow-origin']).toBe(WWW);
    expect(res.headers['access-control-allow-headers']).toMatch(/x-api-key/i);
  }, 60_000);

  it('switched off (publicWebsite): 404 for everyone, a valid key included', async () => {
    const key = await makeKey();
    vi.stubEnv('FEATURES_DISABLED', 'publicWebsite');
    const res = await ping(key.key);
    expect(res.status).toBe(404);
    expect(res.body).toEqual({ status: 'error', message: 'Route not found' });
  }, 60_000);
});

describe('the rate limits', () => {
  it('per caller on a key: over the limit is a 429; another caller, or the same caller on another key, goes on', async () => {
    vi.stubEnv('PUBLIC_API_RATE_LIMIT_PER_IP', '3');
    const key = await makeKey();
    const other = await makeKey();
    const ip = '203.0.113.7';
    for (let i = 0; i < 3; i++) expect((await ping(key.key, WWW, ip)).status, `request ${i + 1}`).toBe(200);
    const limited = await ping(key.key, WWW, ip);
    expect(limited.status).toBe(429);
    expect(limited.body).toEqual({ status: 'error', message: 'Too many requests. Please try again in a minute.', code: 'API_KEY_RATE_LIMITED' });
    expect(limited.headers['ratelimit-limit'] ?? limited.headers['ratelimit']).toBeDefined();
    expect((await ping(key.key, WWW, '203.0.113.8')).status).toBe(200);
    expect((await ping(other.key, WWW, ip)).status).toBe(200);
  }, 60_000);

  it('per visitor, by default: 60 a minute', async () => {
    const key = await makeKey();
    const ip = '203.0.113.60';
    for (let i = 0; i < 60; i++) expect((await ping(key.key, WWW, ip)).status, `request ${i + 1}`).toBe(200);
    expect((await ping(key.key, WWW, ip)).status).toBe(429);
  }, 60_000);

  it('per key: the key\'s own rateLimitPerMinute, the whole key\'s budget across callers; another key goes on', async () => {
    const key = await makeKey({ rateLimitPerMinute: 4 });
    // Another key, its own (default) budget.
    const other = await makeKey();
    for (let i = 0; i < 4; i++) expect((await ping(key.key, WWW, `198.51.100.${i + 1}`)).status, `request ${i + 1}`).toBe(200);
    const limited = await ping(key.key, WWW, '198.51.100.99');
    expect(limited.status).toBe(429);
    expect(limited.body.code).toBe('API_KEY_RATE_LIMITED');
    expect((await ping(other.key, WWW, '198.51.100.99')).status).toBe(200);
  }, 60_000);

  it('the default (10,000) doesn\'t throttle a busy website: 600 visitors\' requests and more pass', async () => {
    const key = await makeKey();
    // 11 visitors, 55 requests each (under the per-visitor 60): 605 in all.
    for (let v = 0; v < 11; v++) {
      const ip = `198.18.${v}.1`;
      const statuses = await Promise.all(Array.from({ length: 55 }, () => ping(key.key, WWW, ip).then((r) => r.status)));
      expect(statuses.filter((s) => s !== 200), `visitor ${v + 1}`).toEqual([]);
    }
  }, 120_000);

  it('a change to a key\'s limit applies at once', async () => {
    const key = await makeKey({ rateLimitPerMinute: 10 });
    for (let i = 0; i < 3; i++) expect((await ping(key.key, WWW, `198.19.0.${i + 1}`)).status).toBe(200);
    // Lowered to 3: the fourth request is over it.
    await request(app).patch(`/api/admin/api-keys/${key.id}`).set(asSuper()).send({ rateLimitPerMinute: 3 });
    expect((await ping(key.key, WWW, '198.19.0.50')).status).toBe(429);
    // Raised again: through.
    await request(app).patch(`/api/admin/api-keys/${key.id}`).set(asSuper()).send({ rateLimitPerMinute: 50 });
    expect((await ping(key.key, WWW, '198.19.0.51')).status).toBe(200);
  }, 60_000);

  it('refused requests (a wrong origin) don\'t spend the budget', async () => {
    vi.stubEnv('PUBLIC_API_RATE_LIMIT_PER_IP', '2');
    const key = await makeKey();
    const ip = '192.0.2.44';
    for (let i = 0; i < 5; i++) expect((await ping(key.key, STAGING, ip)).status).toBe(403);
    expect((await ping(key.key, WWW, ip)).status).toBe(200);
    expect((await ping(key.key, WWW, ip)).status).toBe(200);
    expect((await ping(key.key, WWW, ip)).status).toBe(429);
  }, 60_000);
});

describe('last used', () => {
  it('is recorded on a passing request, never on a refused one, and at most once a minute', async () => {
    const key = await makeKey();
    const lastUsed = async () => (await prisma.apiKey.findUniqueOrThrow({ where: { id: key.id } })).lastUsedAt;
    expect(await lastUsed()).toBeNull();

    expect((await ping(key.key, STAGING)).status).toBe(403);
    expect(await lastUsed()).toBeNull();

    const before = Date.now();
    expect((await ping(key.key)).status).toBe(200);
    const first = await lastUsed();
    expect(first).not.toBeNull();
    expect(first!.getTime()).toBeGreaterThanOrEqual(before - 1000);
    expect(first!.getTime()).toBeLessThanOrEqual(Date.now() + 1000);

    // Within the minute: not written again.
    const recent = new Date(Date.now() - 10_000);
    await prisma.apiKey.update({ where: { id: key.id }, data: { lastUsedAt: recent } });
    expect((await ping(key.key)).status).toBe(200);
    expect((await lastUsed())!.getTime()).toBe(recent.getTime());

    // Older: brought up to date.
    const old = new Date(Date.now() - 2 * 60 * 60 * 1000);
    await prisma.apiKey.update({ where: { id: key.id }, data: { lastUsedAt: old } });
    expect((await ping(key.key)).status).toBe(200);
    expect((await lastUsed())!.getTime()).toBeGreaterThan(Date.now() - 5000);

    // The super admin's list shows it.
    const list = await request(app).get('/api/admin/api-keys').set(asSuper());
    expect(list.body.data.find((k: { id: string }) => k.id === key.id).lastUsedAt).not.toBeNull();
  }, 60_000);
});
