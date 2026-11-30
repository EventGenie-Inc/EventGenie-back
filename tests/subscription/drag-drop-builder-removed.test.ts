import { describe, it, expect, beforeAll, beforeEach, afterAll } from 'vitest';
import request from 'supertest';
import { randomUUID } from 'crypto';
import { type SubscriptionTierConfig } from '@prisma/client';
import app from '../../src/app.js';
import { createActor, headersFor, installFirebaseMock, prisma, type Actor } from '../helpers/team.js';
import { PLAN_SWITCH_KEYS, resolveStandardPlan } from '../../src/modules/subscription-tier-config/effective-plan.util.js';

// ─────────────────────────────────────────
//  dragDropBuilder: a plan setting nothing ever used, gone from the code
//  (its columns stay until the design clean-up migration drops them). The
//  super admin's tier and custom tier responses no longer carry it, a plan
//  no longer resolves it, and sending it changes nothing.
// ─────────────────────────────────────────

let superAdmin: Actor;
let savedCelebrate: SubscriptionTierConfig | null = null;
const customTierIds: string[] = [];

beforeAll(async () => {
  savedCelebrate = await prisma.subscriptionTierConfig.findUnique({ where: { tier: 'CELEBRATE' } });
  await prisma.subscriptionTierConfig.upsert({ where: { tier: 'CELEBRATE' }, create: { tier: 'CELEBRATE' }, update: {} });
  superAdmin = await createActor('SUPER_ADMIN', null);
}, 60_000);

beforeEach(() => installFirebaseMock());

afterAll(async () => {
  await prisma.adminAuditEntry.deleteMany({ where: { actorUserId: superAdmin.id } });
  await prisma.customTier.deleteMany({ where: { id: { in: customTierIds } } });
  await prisma.termsAcceptance.deleteMany({ where: { userId: superAdmin.id } });
  await prisma.user.delete({ where: { id: superAdmin.id } });
  if (savedCelebrate) {
    const { tier: _tier, ...values } = savedCelebrate;
    await prisma.subscriptionTierConfig.upsert({ where: { tier: 'CELEBRATE' }, create: savedCelebrate, update: values });
  } else {
    await prisma.subscriptionTierConfig.deleteMany({ where: { tier: 'CELEBRATE' } });
  }
}, 60_000);

describe('dragDropBuilder is gone', () => {
  it('is not a plan setting', async () => {
    expect(PLAN_SWITCH_KEYS).not.toContain('dragDropBuilder');
    expect((await resolveStandardPlan('CELEBRATE')).values).not.toHaveProperty('dragDropBuilder');
  });

  it('the standard tiers\' responses leave it out, and sending it changes nothing', async () => {
    const list = await request(app).get('/api/subscription-tiers').set(headersFor(superAdmin));
    expect(list.status).toBe(200);
    expect(list.body.data.length).toBeGreaterThan(0);
    for (const row of list.body.data) expect(row).not.toHaveProperty('dragDropBuilder');

    const put = await request(app).put('/api/subscription-tiers/CELEBRATE').set(headersFor(superAdmin)).send({ dragDropBuilder: true, maxEvents: 7 });
    expect(put.status, JSON.stringify(put.body)).toBe(200);
    expect(put.body.data).toMatchObject({ tier: 'CELEBRATE', maxEvents: 7 });
    expect(put.body.data).not.toHaveProperty('dragDropBuilder');
  }, 30_000);

  it('a custom tier\'s responses leave it out, and sending it changes nothing', async () => {
    const created = await request(app)
      .post('/api/admin/custom-tiers')
      .set(headersFor(superAdmin))
      .send({ name: `No builder ${randomUUID().slice(0, 8)}`, dragDropBuilder: true, memoryHubEnabled: true });
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    customTierIds.push(created.body.data.id);
    expect(created.body.data).toMatchObject({ memoryHubEnabled: true });
    expect(created.body.data).not.toHaveProperty('dragDropBuilder');

    const got = await request(app).get(`/api/admin/custom-tiers/${created.body.data.id}`).set(headersFor(superAdmin));
    expect(got.status).toBe(200);
    expect(got.body.data).not.toHaveProperty('dragDropBuilder');

    const list = await request(app).get('/api/admin/custom-tiers').set(headersFor(superAdmin));
    for (const row of list.body.data) expect(row).not.toHaveProperty('dragDropBuilder');
  }, 30_000);
});
