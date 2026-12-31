import { describe, it, expect, beforeAll, beforeEach, afterAll, vi } from 'vitest';
import request from 'supertest';
import app from '../../src/app.js';
import { headersFor, installFirebaseMock } from '../helpers/team.js';
import { cleanupPublicEventFixtures, createPublicEvent, freshEmail, prisma, register, view, type PublicEventFixture } from '../public-events/helpers.js';
import { eventPublicRepository } from '../../src/modules/event-public/event-public.repository.js';
import { eventRepository } from '../../src/modules/event/event.repository.js';
import { eventDayRepository } from '../../src/modules/event-day/event-day.repository.js';
import { dashboardRepository } from '../../src/modules/dashboard/dashboard.repository.js';
import { adminConsoleRepository } from '../../src/modules/admin-console/admin-console.repository.js';
import { messageCreditRepository } from '../../src/modules/message-credit/message-credit.repository.js';
import { ticketSalesOrdersService } from '../../src/modules/ticket-sales/ticket-sales-orders.service.js';
import { guestRepository } from '../../src/modules/guest/guest.repository.js';
import { countDoor, countRosterGuests, countRosterTickets, findGuestPage, findTicketPage } from '../../src/modules/check-in/roster.repository.js';

// ─────────────────────────────────────────
//  COUNTING GUESTS JUST AFTER THOUSANDS ARRIVE (EG-80, Round 3d)
//
//  An event gains 95,000 guests (91,000 who bought a ticket, 4,000 the
//  organiser's) while Postgres still believes what it saw when the tables
//  were all but empty: every count is wanted before it looks again. Its
//  belief is set here (pg_restore_relation_stats, Postgres 18) and
//  autovacuum kept from correcting it.
//
//  A join that goes wrong here doesn't take a little longer: it reads the
//  table once per guest, and meets the 15-second transaction limit. So the
//  time allowed is generous, and the best of three tries counts: a busy
//  laptop doesn't fail this, a wrong plan can't pass it.
// ─────────────────────────────────────────

// Registering and restoring; then pages and counts, some several counts long.
const ALLOWED_MS = 1500;
const PAGE_ALLOWED_MS = 4000;
const TABLES = ['Guest', 'Invite', 'InviteEventDay', 'Attendance', 'CheckIn', 'TicketOrder', 'TicketOrderItem', 'IssuedTicket', 'TicketCheckIn'];

vi.setConfig({ testTimeout: 120_000 });

const believeEmpty = async () => {
  for (const t of TABLES) await prisma.$executeRawUnsafe(`SELECT pg_restore_relation_stats('schemaname', 'public', 'relname', '${t}', 'relpages', 4, 'reltuples', 0::real)`);
};

let ev: PublicEventFixture;
let dayId: string;

const people = (prefix: string, count: number, cols: string, values: string) =>
  prisma.$executeRawUnsafe(
    `INSERT INTO "Guest" ("id", "eventId", "firstName", "updatedAt", ${cols}) SELECT '${prefix}' || n || '-${ev.eventId}', '${ev.eventId}', '${prefix}' || n, now(), ${values} FROM generate_series(1, ${count}) n`
  );

beforeAll(async () => {
  installFirebaseMock();
  ev = await createPublicEvent({ event: { registrationCap: 4000 } });
  dayId = ev.dayIds[0]!;
  for (const t of TABLES) await prisma.$executeRawUnsafe(`ALTER TABLE "${t}" SET (autovacuum_enabled = false)`);
  // 1,000 registered with a plus-one each, 2,000 invited; the rest bought.
  await people('host', 1000, '"selfRegisteredAt"', 'now()');
  await people('one', 1000, '"hostGuestId"', `'host' || n || '-${ev.eventId}'`);
  await people('invited', 2000, '"plusOnesAllowed"', '0');
  await people('buyer', 91_000, '"source"', `'TICKET_PURCHASE'::"GuestSource"`);
  const e = ev.eventId;
  await prisma.$executeRawUnsafe(`INSERT INTO "Invite" ("id", "eventId", "guestId", "token", "status", "deliveryMethod", "updatedAt", "createdBy", "updatedBy")
    SELECT 'i' || "id", "eventId", "id", 't' || "id", 'ACCEPTED', 'EMAIL', now(), 'test', 'test' FROM "Guest" WHERE "eventId" = '${e}'`);
  for (const t of ['InviteEventDay', 'Attendance']) {
    await prisma.$executeRawUnsafe(`INSERT INTO "${t}" ("id", "inviteId", "eventDayId") SELECT 'd' || "id", "id", '${dayId}' FROM "Invite" WHERE "eventId" = '${e}'`);
  }
  // An order of one ticket for every buyer.
  await prisma.ticket.create({ data: { id: `type-${e}`, eventId: e, name: 'General', price: 1, priceCents: 100, createdBy: 'test', updatedBy: 'test' } });
  await prisma.$executeRawUnsafe(`INSERT INTO "TicketOrder" ("id", "eventId", "tenantId", "guestId", "status", "buyerName", "buyerEmail", "termsVersion", "subtotalCents", "totalCents", "commissionBps", "commissionCents", "platformFixedFeeCents", "processingFeeCents", "transactionChargeCents", "subaccountCode", "holdExpiresAt", "idempotencyKey", "requestFingerprint", "updatedAt")
    SELECT 'o' || "id", "eventId", '${ev.tenantId}', "id", 'PAID', "firstName", 'b@test.invalid', '1', 100, 100, 0, 0, 0, 0, 0, 'test', now(), "id", 'test', now() FROM "Guest" WHERE "eventId" = '${e}' AND "source" IS NOT NULL`);
  await prisma.$executeRawUnsafe(`INSERT INTO "TicketOrderItem" ("id", "orderId", "ticketTypeId", "typeName", "unitPriceCents", "quantity", "admitsAllDays") SELECT 'l' || "id", "id", 'type-${e}', 'General', 100, 1, true FROM "TicketOrder" WHERE "eventId" = '${e}'`);
  await prisma.$executeRawUnsafe(`INSERT INTO "IssuedTicket" ("id", "orderId", "orderItemId", "eventId", "ticketTypeId", "number", "indexInOrder") SELECT 't' || "id", "id", 'l' || "id", '${e}', 'type-${e}', 'N' || "id", 1 FROM "TicketOrder" WHERE "eventId" = '${e}'`);
  await believeEmpty();
}, 180_000);

beforeEach(() => installFirebaseMock());

afterAll(async () => {
  for (const t of TABLES) await prisma.$executeRawUnsafe(`ALTER TABLE "${t}" RESET (autovacuum_enabled)`);
  const mine = `"inviteId" IN (SELECT "id" FROM "Invite" WHERE "eventId" = '${ev.eventId}')`;
  await prisma.$executeRawUnsafe('ANALYZE');
  for (const t of ['IssuedTicket', 'TicketOrder', 'Ticket']) await prisma.$executeRawUnsafe(`DELETE FROM "${t}" WHERE "eventId" = '${ev.eventId}'`);
  for (const t of ['Attendance', 'InviteEventDay']) await prisma.$executeRawUnsafe(`DELETE FROM "${t}" WHERE ${mine}`);
  await prisma.$executeRawUnsafe(`DELETE FROM "Invite" WHERE "eventId" = '${ev.eventId}' AND "createdBy" = 'test'`);
  await prisma.$executeRawUnsafe(`DELETE FROM "Guest" WHERE "eventId" = '${ev.eventId}' AND "email" IS NULL`);
  await cleanupPublicEventFixtures();
  for (const t of TABLES) await prisma.$executeRawUnsafe(`ANALYZE "${t}"`);
}, 180_000);

const best = async <T>(run: () => Promise<T>, allowed: number): Promise<{ ms: number; last: T }> => {
  let ms = Infinity;
  for (let i = 0; ; i++) {
    const from = performance.now();
    const last = await run();
    ms = Math.min(ms, performance.now() - from);
    if (ms < allowed || i === 2) return { ms, last };
  }
};
const quick = async <T>(run: () => Promise<T>, allowed = PAGE_ALLOWED_MS): Promise<T> => {
  const { ms, last } = await best(run, allowed);
  expect(ms).toBeLessThan(allowed);
  return last;
};

describe('95,000 guests Postgres has not looked at yet', () => {
  it('someone registers, and the seats count them', async () => {
    const before = await eventPublicRepository.countSeats(ev.eventId);
    expect(before).toEqual({ primaryGuests: 3000, registeredSeats: 2000, totalGuests: 4000 });
    const res = await quick(() => register(ev.shareToken, { email: freshEmail(), eventDayIds: [dayId] }), ALLOWED_MS);
    expect(res.status).toBe(201);
    const registered = await prisma.guest.count({ where: { eventId: ev.eventId, email: { not: null } } });
    expect(await eventPublicRepository.countSeats(ev.eventId)).toEqual({
      primaryGuests: 3000 + registered,
      registeredSeats: 2000 + registered,
      totalGuests: 4000 + registered,
    });
  });

  it('a removed guest is restored, held to the cap', async () => {
    const id = `host1-${ev.eventId}`;
    const before = (await eventPublicRepository.countSeats(ev.eventId)).registeredSeats;
    const res = await quick(async () => {
      await prisma.guest.update({ where: { id }, data: { isArchived: true } });
      return request(app).post(`/api/guests/${id}/reactivate`).set(headersFor(ev.organiser));
    }, ALLOWED_MS);
    expect(res.status).toBe(200);
    expect((await eventPublicRepository.countSeats(ev.eventId)).registeredSeats).toBe(before);

    await prisma.guest.update({ where: { id }, data: { isArchived: true } });
    await prisma.event.update({ where: { id: ev.eventId }, data: { registrationCap: 100 } });
    const over = await request(app).post(`/api/guests/${id}/reactivate`).set(headersFor(ev.organiser));
    expect(over.status).toBe(422);
    await prisma.event.update({ where: { id: ev.eventId }, data: { registrationCap: 4000 } });
    await prisma.guest.update({ where: { id }, data: { isArchived: false } });
  });

  it('the public page, the event and the dashboard open', async () => {
    expect((await quick(() => view(ev.shareToken))).status).toBe(200);
    expect((await quick(() => request(app).get(`/api/events/${ev.eventId}`).set(headersFor(ev.organiser)))).status).toBe(200);
    expect((await quick(() => request(app).get('/api/dashboard/summary').set(headersFor(ev.organiser)))).status).toBe(200);
  });

  const page = (search: string) => ({ eventId: ev.eventId, dayId, search, status: 'all' as const, limit: 101, after: null });
  const lists: [string, () => Promise<{ length: number }>, number][] = [
    ['the door list: guests', () => findGuestPage(page('')), 101],
    ['the door list: tickets', () => findTicketPage(page('')), 101],
    ['the door list: a buyer searched for', () => findTicketPage(page('buyer90999')), 1],
    ['the guest list, its first part', async () => (await guestRepository.findAllForEvent(ev.eventId).next()).value ?? [], 250],
  ];
  it.each(lists)('%s', async (_name, list, length) => {
    expect((await quick(list)).length).toBe(length);
  });

  // Each is one of its own: a count left with an ordinary join fails alone.
  const scope = () => ({ tenantId: ev.tenantId, eventIds: undefined });
  const wide = [new Date('2020-01-01'), new Date('2040-01-01')] as const;
  const counts: [string, () => Promise<unknown>, (guests: number) => unknown][] = [
    ['accepted guests', () => eventRepository.countAcceptedInvitesForEvent(ev.eventId), (n) => n],
    ['pending approval', () => eventRepository.countPendingApprovalForEvent(ev.eventId), () => ({ registrations: 0, guests: 0 })],
    ['attending a day', async () => (await eventDayRepository.countAttendingByDay([dayId])).get(dayId), (n) => n],
    ['dashboard: invitations', async () => (await dashboardRepository.countInvites(scope(), new Date('2020-01-01'))).byAnswer.ACCEPTED, () => 2000],
    ['dashboard: check-ins', async () => (await dashboardRepository.countCheckIns(scope(), ...wide)).expected, (n) => n + 91_000],
    ['dashboard: ticket holders', () => dashboardRepository.countTicketHolders(scope(), new Date('2020-01-01')), () => 91_000],
    ['tickets by day', async () => (await eventDayRepository.countTicketsByDay([dayId], true)).get(dayId), () => ({ sold: 91_000, held: 0 })],
    ['sales summary', async () => (await ticketSalesOrdersService.summary(ev.eventId, 'TENANT_ADMIN', ev.tenantId)).totals, () => ({ sold: 91_000, revenueCents: 9_100_000 })],
    ['console: invitations', async () => (await adminConsoleRepository.countInvites([ev.eventId])).get(ev.eventId)!.byStatus.ACCEPTED, (n) => n + 91_000],
    ['credits: the largest event', () => messageCreditRepository.largestGuestCounts([ev.eventId]), (n) => ({ largestPendingGuests: 0, largestEventGuests: n - 1000 + 91_000 })],
    ['door: guests', async () => (await countRosterGuests(ev.eventId, dayId)).expected, (n) => n],
    ['door: tickets', () => countRosterTickets(ev.eventId, dayId), () => ({ valid: 91_000, arrived: 0 })],
    ["the scanner's numbers", async () => (await countDoor(ev.eventId, dayId)).expected, (n) => n + 91_000],
  ];
  it.each(counts)('%s', async (_name, count, expected) => {
    const mine = await prisma.guest.count({ where: { eventId: ev.eventId, isArchived: false, source: null } });
    expect(await quick(count)).toEqual(expected(mine));
  });
});

describe('who holds a seat', () => {
  it('registrants who have not declined, once each, and their live plus-ones', async () => {
    const small = await createPublicEvent();
    const guest = (id: string, data: Record<string, unknown>, invites: { status: 'PENDING' | 'ACCEPTED' | 'DECLINED'; isArchived?: boolean }[] = [{ status: 'ACCEPTED' }]) =>
      prisma.guest.create({
        data: {
          id: `${id}-${small.eventId}`,
          eventId: small.eventId,
          ...data,
          invites: { create: invites.map((i, n) => ({ ...i, eventId: small.eventId, token: `${id}${n}-${small.eventId}`, deliveryMethod: 'EMAIL' as const, createdBy: 't', updatedBy: 't' })) },
        },
      });
    const registered = { selfRegisteredAt: new Date() };
    const of = (host: string) => ({ hostGuestId: `${host}-${small.eventId}` });
    await guest('coming', registered);
    await guest('comingOne', of('coming'));
    await guest('comingGone', { ...of('coming'), isArchived: true });
    await guest('twoInvites', registered, [{ status: 'ACCEPTED' }, { status: 'PENDING' }]);
    await guest('saidNo', registered, [{ status: 'DECLINED' }]);
    await guest('saidNoOne', of('saidNo'));
    await guest('inviteRemoved', registered, [{ status: 'ACCEPTED', isArchived: true }]);
    await guest('removed', { ...registered, isArchived: true });
    await guest('removedOne', of('removed'));
    await guest('invited', {});
    await guest('invitedOne', of('invited'));
    await guest('buyer', { source: 'TICKET_PURCHASE' });
    // Seats: coming and theirs, twoInvites once, and saidNo's plus-one.
    expect(await eventPublicRepository.countSeats(small.eventId)).toEqual({ primaryGuests: 5, registeredSeats: 4, totalGuests: 9 });
  });
});
