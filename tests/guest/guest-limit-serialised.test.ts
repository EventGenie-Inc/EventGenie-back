import { describe, it, expect, beforeAll, beforeEach, afterAll } from 'vitest';
import { randomUUID } from 'crypto';
import request from 'supertest';
import { type SubscriptionTierConfig } from '@prisma/client';
import app from '../../src/app.js';
import {
  createTenant,
  createActor,
  createEventWithDay,
  deleteTenantsDeep,
  headersFor,
  installFirebaseMock,
  prisma,
  type Actor,
} from '../helpers/team.js';

// ─────────────────────────────────────────
//  THE PLAN'S GUEST NUMBER NO LONGER LIMITS (Ticket 14, Round 5)
//
//  Adding guests is never blocked by the plan's per-event guest number
//  (maxGuestsPerEvent): restoring an archived guest, an organiser's add and
//  an import all go past it, together too. Only the 5,000 safety cap still
//  refuses (tests/safety-limits/guest-ceiling.test.ts, which also covers
//  the event's row lock these paths take). Before Round 5 this file proved
//  the opposite: each was refused at the number. The fixtures' plan
//  (ELEVATE) is set to 3 guests per event and put back afterwards.
// ─────────────────────────────────────────

const LIMIT = 3;
const tenantIds: string[] = [];
let savedElevate: SubscriptionTierConfig | null = null;
let organiser: Actor;

beforeAll(async () => {
  savedElevate = await prisma.subscriptionTierConfig.findUnique({ where: { tier: 'ELEVATE' } });
  await prisma.subscriptionTierConfig.upsert({
    where: { tier: 'ELEVATE' },
    create: { tier: 'ELEVATE', maxGuestsPerEvent: LIMIT },
    update: { maxGuestsPerEvent: LIMIT },
  });
  const tenant = await createTenant();
  tenantIds.push(tenant.id);
  organiser = await createActor('TENANT_ADMIN', tenant.id);
}, 60000);

beforeEach(() => installFirebaseMock());

afterAll(async () => {
  await deleteTenantsDeep(tenantIds.splice(0));
  if (savedElevate) {
    // The whole saved row, updatedAt included: back exactly as found.
    const { tier: _tier, ...values } = savedElevate;
    await prisma.subscriptionTierConfig.upsert({ where: { tier: 'ELEVATE' }, create: savedElevate, update: values });
  } else {
    await prisma.subscriptionTierConfig.deleteMany({ where: { tier: 'ELEVATE' } });
  }
  await prisma.$disconnect();
}, 60000);

// An event with `count` live primary guests (no contact: the unique index
// is on email, which the database allows).
const eventWithGuests = async (count: number) => {
  const { event, day } = await createEventWithDay(organiser.tenantId!, organiser.id);
  for (let i = 0; i < count; i++) await prisma.guest.create({ data: { eventId: event.id, firstName: `Guest ${i}` } });
  return { eventId: event.id, dayId: day.id };
};

const archivedGuest = (eventId: string, hostGuestId?: string) =>
  prisma.guest.create({ data: { eventId, firstName: 'Archived', isArchived: true, ...(hostGuestId && { hostGuestId }) } });

const liveCount = (eventId: string) => prisma.guest.count({ where: { eventId, isArchived: false } });

describe("restoring a guest isn't held to the plan's guest number", () => {
  it('restores past the number', async () => {
    const { eventId } = await eventWithGuests(LIMIT);
    const guest = await archivedGuest(eventId);
    const res = await request(app).post(`/api/guests/${guest.id}/reactivate`).set(headersFor(organiser));
    expect(res.status).toBe(200);
    expect((await prisma.guest.findUniqueOrThrow({ where: { id: guest.id } })).isArchived).toBe(false);
    expect(await liveCount(eventId)).toBe(LIMIT + 1);
  }, 60000);

  it('restores a plus-one too', async () => {
    const { eventId } = await eventWithGuests(LIMIT);
    const host = await prisma.guest.findFirstOrThrow({ where: { eventId } });
    const plusOne = await archivedGuest(eventId, host.id);
    const res = await request(app).post(`/api/guests/${plusOne.id}/reactivate`).set(headersFor(organiser));
    expect(res.status).toBe(200);
  }, 60000);
});

describe("adding guests isn't held to the plan's guest number", () => {
  it('two organiser adds at the number: both are added', async () => {
    const { eventId, dayId } = await eventWithGuests(LIMIT);
    const add = () =>
      request(app)
        .post(`/api/events/${eventId}/guests`)
        .set(headersFor(organiser))
        .send({ firstName: 'Racer', email: `racer-${randomUUID()}@test.invalid`, eventDayIds: [dayId] });
    const statuses = (await Promise.all([add(), add()])).map((r) => r.status).sort();
    expect(statuses).toEqual([201, 201]);
    expect(await liveCount(eventId)).toBe(LIMIT + 2);
  }, 60000);

  it('two imports at the number: both import', async () => {
    const { eventId } = await eventWithGuests(LIMIT);
    const csv = () =>
      Buffer.from(`First Name,Surname,Email or Phone,Day,Plus-ones\nImported,Guest,imp-${randomUUID()}@test.invalid,Day 1,0\n`);
    const importOne = () =>
      request(app)
        .post(`/api/events/${eventId}/guests/import`)
        .set(headersFor(organiser))
        .attach('file', csv(), { filename: 'guests.csv', contentType: 'text/csv' });
    const statuses = (await Promise.all([importOne(), importOne()])).map((r) => r.status).sort();
    expect(statuses).toEqual([200, 200]);
    expect(await liveCount(eventId)).toBe(LIMIT + 2);
  }, 60000);
});
