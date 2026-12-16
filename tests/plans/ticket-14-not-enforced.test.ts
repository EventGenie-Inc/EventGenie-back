import { randomUUID } from 'crypto';
import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import request from 'supertest';
import app from '../../src/app.js';
import { createTenant, createActor, createEventWithDay, deleteTenantsDeep, headersFor, installFirebaseMock, prisma, type Actor } from '../helpers/team.js';
import { createCustomTier, onCustomTier, deleteCustomTierFixtures } from '../custom-tiers/custom-tier-fixtures.js';
import { resolveTenantPlan } from '../../src/modules/subscription-tier-config/effective-plan.util.js';

// ─────────────────────────────────────────
//  Ticket 14, Round 1's settings, as each round enforces them
//
//  A plan that says 0 for reminder rounds and announcements. Round 1 left
//  them unenforced; since Round 6 a reminder and an announcement are refused
//  with the upgrade message (CREDITS_NOT_IN_PLAN; the rules are in
//  ticket-14-reminders-announcements.test.ts). Seats are enforced since
//  Round 3 (ticket-14-seats.test.ts) and email credits since Round 5
//  (ticket-14-credits.test.ts), so this plan leaves both unlimited: team
//  invitations, a directly added member and invitations go through.
// ─────────────────────────────────────────

const tenantIds: string[] = [];
const customTierIds: string[] = [];
let tenantId: string;
let admin: Actor;
let eventId: string;

beforeAll(async () => {
  tenantId = (await createTenant()).id;
  tenantIds.push(tenantId);
  admin = await createActor('TENANT_ADMIN', tenantId);
  await prisma.tenant.update({ where: { id: tenantId }, data: { creatorUserId: admin.id } });
  const tier = await createCustomTier({ maxSeats: null, emailCredits: null, reminderRoundsPerPeriod: 0, announcementsPerPeriod: 0 });
  customTierIds.push(tier.id);
  await onCustomTier(tenantId, tier.id);

  const { event, day } = await createEventWithDay(tenantId, admin.id, `Not enforced ${randomUUID()}`);
  eventId = event.id;
  for (let i = 0; i < 2; i++) {
    const guest = await prisma.guest.create({ data: { eventId, firstName: `Guest${i}`, email: `t14-guest-${randomUUID()}@test.invalid` } });
    const invite = await prisma.invite.create({
      data: { eventId, guestId: guest.id, token: `t14-${randomUUID()}`, status: 'PENDING', deliveryMethod: 'EMAIL', createdBy: admin.id, updatedBy: admin.id },
    });
    await prisma.inviteEventDay.create({ data: { inviteId: invite.id, eventDayId: day.id } });
  }
}, 120_000);

afterAll(async () => {
  await prisma.announcementDelivery.deleteMany({ where: { announcement: { eventId } } });
  await prisma.announcement.deleteMany({ where: { eventId } });
  await prisma.inviteReminderLog.deleteMany({ where: { eventId } });
  await deleteCustomTierFixtures({ tenantIds, customTierIds });
  await deleteTenantsDeep(tenantIds);
}, 180_000);

beforeEach(() => {
  installFirebaseMock();
});

const post = (path: string, body: object) => request(app).post(path).set(headersFor(admin)).send(body);

it('the plan really says 0 for the two (seats and email credits unlimited)', async () => {
  const tenant = await prisma.tenant.findUniqueOrThrow({ where: { id: tenantId } });
  const plan = await resolveTenantPlan(tenant);
  expect(plan.values).toMatchObject({ maxSeats: null, emailCredits: null, reminderRoundsPerPeriod: 0, announcementsPerPeriod: 0 });
}, 60_000);

describe('with reminder rounds and announcements at 0', () => {
  it('team invitations and a directly added member go through (seats unlimited)', async () => {
    for (const role of ['EVENT_ADMIN', 'TENANT_ADMIN']) {
      const res = await post('/api/users/invites', { email: `t14-seat-${randomUUID()}@test.invalid`, role });
      expect(res.status, JSON.stringify(res.body)).toBe(201);
    }
    const added = await post('/api/users', { firebaseUid: `t14-${randomUUID()}`, email: `t14-direct-${randomUUID()}@test.invalid`, username: 'Direct', role: 'EVENT_ADMIN' });
    expect(added.status, JSON.stringify(added.body)).toBe(201);
    expect(await prisma.teamInvite.count({ where: { tenantId, acceptedAt: null, revokedAt: null } })).toBe(2);
  }, 60_000);

  it('invitations are sent; since Round 6 the reminder and the announcement are refused (none in the plan)', async () => {
    const guests = await prisma.guest.findMany({ where: { eventId }, select: { id: true } });
    const sent = await post(`/api/events/${eventId}/invites/send`, { guestIds: guests.map((g) => g.id) });
    expect(sent.status, JSON.stringify(sent.body)).toBe(200);
    expect(sent.body.data).toMatchObject({ queued: 2, failed: 0 });

    await prisma.invite.updateMany({ where: { eventId }, data: { deliveredAt: new Date(Date.now() - 2 * 24 * 3600_000) } });
    const reminded = await post(`/api/events/${eventId}/invites/remind`, {});
    expect(reminded.status, JSON.stringify(reminded.body)).toBe(403);
    expect(reminded.body.code).toBe('CREDITS_NOT_IN_PLAN');

    const announced = await post(`/api/events/${eventId}/announcements`, { subject: 'Buses', body: 'Buses leave at 18:00', audience: 'EVERYONE' });
    expect(announced.status, JSON.stringify(announced.body)).toBe(403);
    expect(announced.body.code).toBe('CREDITS_NOT_IN_PLAN');
  }, 60_000);
});
