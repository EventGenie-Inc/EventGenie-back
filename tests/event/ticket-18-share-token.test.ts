import { randomBytes, randomUUID } from 'crypto';
import { readFileSync } from 'fs';
import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, vi } from 'vitest';
import request from 'supertest';
import { type Prisma } from '@prisma/client';
import app from '../../src/app.js';
import { createActor, installFirebaseMock, headersFor, deleteTenantsDeep, prisma, type Actor } from '../helpers/team.js';
import { saveTierConfigs, writeTierConfig } from '../helpers/tier-config.js';
import { createOrganisation } from '../event-calendar/helpers.js';
import { ALLOWED, inDays, makePublicKey, publicGet } from '../public-api/helpers.js';

// ─────────────────────────────────────────
//  Ticket 18, Round 2 (Levy, 23 Dec): an event on e-velope's website links
//  to its public page, so it needs a share token. Turning "Show on
//  e-velope's website" on makes one when the event has none (a re-send
//  too), never replacing one already shared; the backfill migration gives
//  one to every event already switched on without, in the app's own format
//  and strength (32 random bytes, 64 hex digits).
// ─────────────────────────────────────────

const HEX_TOKEN = /^[0-9a-f]{64}$/;
const tenantIds: string[] = [];
let superAdmin: Actor;
let org: { tenantId: string; admin: Actor };
let key: string;
let restoreTiers: () => Promise<void>;

beforeAll(async () => {
  restoreTiers = await saveTierConfigs(['CELEBRATE']);
  await writeTierConfig('CELEBRATE', { publicEventsEnabled: true, publicEventsOnWebsite: true });
  superAdmin = await createActor('SUPER_ADMIN', null);
  key = (await makePublicKey(superAdmin.id)).key;
  org = await createOrganisation(tenantIds, 'CELEBRATE');
}, 60_000);

afterAll(async () => {
  await deleteTenantsDeep(tenantIds);
  await prisma.apiKey.deleteMany({ where: { createdByUserId: superAdmin.id } });
  await prisma.termsAcceptance.deleteMany({ where: { userId: superAdmin.id } });
  await prisma.user.delete({ where: { id: superAdmin.id } });
  await restoreTiers();
}, 180_000);

beforeEach(() => {
  installFirebaseMock();
  vi.stubEnv('ALLOWED_ORIGINS', ALLOWED);
  vi.stubEnv('FRONTEND_BASE_URL', 'https://www.e-velope.co.za');
  vi.stubEnv('SHARE_BASE_URL', '');
  vi.stubEnv('PUBLIC_API_CACHE_TTL_MS', '0');
});
afterEach(() => vi.unstubAllEnvs());

const makeEvent = async (data: Partial<Prisma.EventUncheckedCreateInput> = {}) => {
  const userId = org.admin.id;
  const event = await prisma.event.create({
    data: {
      tenantId: org.tenantId,
      createdByUserId: userId,
      name: `Token ${randomUUID().slice(0, 8)}`,
      hostName: 'The Hosts',
      status: 'PUBLISHED',
      visibility: 'PUBLIC',
      createdBy: userId,
      updatedBy: userId,
      ...data,
    },
  });
  await prisma.eventDay.create({
    data: { eventId: event.id, label: 'Day 1', date: inDays(10), location: 'Hall', address: '1 Road, Cape Town', createdBy: userId, updatedBy: userId },
  });
  return event;
};

const token = async (id: string) => (await prisma.event.findUniqueOrThrow({ where: { id } })).shareToken;
const website = (id: string, showOnWebsite: boolean) =>
  request(app).put(`/api/events/${id}/website`).set(headersFor(org.admin)).send({ showOnWebsite });

describe('switching the website on makes the share token', () => {
  it('none yet: made on switching on, in the app\'s format; the event is then listed with its page; the organiser\'s share link is the same', async () => {
    const event = await makeEvent();
    expect(await token(event.id)).toBeNull();
    const res = await website(event.id, true);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const made = await token(event.id);
    expect(made).toMatch(HEX_TOKEN);

    const listed = await publicGet('/public/v1/events', key, { q: event.name, pageSize: 100 });
    expect(listed.body.data.find((e: { id: string }) => e.id === event.id)?.url).toBe(`https://www.e-velope.co.za/register?token=${made}`);
    const share = await request(app).get(`/api/events/${event.id}/share-link`).set(headersFor(org.admin));
    expect(share.body.data.url).toBe(`https://www.e-velope.co.za/register?token=${made}`);

    // Switched off: the token stays (an organiser may have shared it).
    await website(event.id, false);
    expect(await token(event.id)).toBe(made);
    // On again: the same token.
    await website(event.id, true);
    expect(await token(event.id)).toBe(made);
  }, 60_000);

  it('one already shared is kept; a re-send while on with none (from before this round) makes one', async () => {
    const shared = randomBytes(32).toString('hex');
    const withToken = await makeEvent({ shareToken: shared });
    await website(withToken.id, true);
    expect(await token(withToken.id)).toBe(shared);

    const onWithout = await makeEvent({ showOnWebsite: true });
    expect((await website(onWithout.id, true)).status).toBe(200);
    expect(await token(onWithout.id)).toMatch(HEX_TOKEN);
  }, 60_000);

  it('a refused switch makes none: private, or off the plan', async () => {
    const privateEvent = await makeEvent({ visibility: 'PRIVATE' });
    expect((await website(privateEvent.id, true)).status).toBe(422);
    expect(await token(privateEvent.id)).toBeNull();
    await writeTierConfig('CELEBRATE', { publicEventsEnabled: true, publicEventsOnWebsite: false });
    try {
      const offPlan = await makeEvent();
      expect((await website(offPlan.id, true)).status).toBe(403);
      expect(await token(offPlan.id)).toBeNull();
    } finally {
      await writeTierConfig('CELEBRATE', { publicEventsEnabled: true, publicEventsOnWebsite: true });
    }
  }, 60_000);

  it('switching off makes none', async () => {
    const event = await makeEvent();
    expect((await website(event.id, false)).status).toBe(200);
    expect(await token(event.id)).toBeNull();
  }, 60_000);
});

describe('the backfill migration (20261223230000_ticket_18_share_token_backfill)', () => {
  it('gives every event switched on without a token one, in the app\'s format and strength; touches nothing else', async () => {
    const sql = readFileSync('prisma/migrations/20261223230000_ticket_18_share_token_backfill/migration.sql', 'utf8');
    const without = [];
    for (let i = 0; i < 40; i++) without.push(await makeEvent({ showOnWebsite: true }));
    const shared = randomBytes(32).toString('hex');
    const kept = await makeEvent({ showOnWebsite: true, shareToken: shared });
    const notOn = await makeEvent({ showOnWebsite: false });

    await prisma.$executeRawUnsafe(sql);

    const tokens = await Promise.all(without.map((e) => token(e.id)));
    for (const t of tokens) expect(t).toMatch(HEX_TOKEN);
    expect(new Set(tokens).size).toBe(tokens.length);
    expect(await token(kept.id)).toBe(shared);
    expect(await token(notOn.id)).toBeNull();

    // Every digit is random: no UUID's fixed version digit or half-fixed
    // variant digit left in place (at the 13th and 17th, or anywhere).
    for (const position of [12, 16, 30, 44, 63]) {
      const digits = new Set(tokens.map((t) => t![position]));
      expect(digits.size, `digit ${position + 1}`).toBeGreaterThan(4);
    }
    const all = tokens.join('');
    for (const digit of '0123456789abcdef') expect(all.includes(digit), digit).toBe(true);
  }, 120_000);
});
