import { randomUUID } from 'crypto';
import { type InviteStatus, type Prisma } from '@prisma/client';
import { testPgPool } from '../../src/shared/prisma/prisma.client.js';
import { sastDay } from '../../src/shared/utils/sast-date.util.js';
import { syncEventActivity } from '../../src/modules/activity/event-activity.sync.js';
import { createCalendarEvent, type DaySpec } from '../event-calendar/helpers.js';
import { cleanUp, get, prisma } from '../activity/helpers.js';
import { type Actor } from '../helpers/team.js';

// ─────────────────────────────────────────
//  The dashboard's fixtures (EG-87): events around today, guests with an
//  answer, tickets, vendors, and the SQL the app really sends.
// ─────────────────────────────────────────

const DAY_MS = 24 * 60 * 60 * 1000;
export const todayDate = () => new Date(`${sastDay(new Date())}T00:00:00.000Z`);
export const dateOf = (day: string) => new Date(`${day}T00:00:00.000Z`);
// Today and n days, YYYY-MM-DD.
export const day = (n: number) => new Date(todayDate().getTime() + n * DAY_MS).toISOString().slice(0, 10);
// Days from today to this week's Monday (0 or less).
export const toMonday = () => -((todayDate().getUTCDay() + 6) % 7);

export const summary = async (actor: Actor) => {
  const res = await get(actor, '/api/dashboard/summary');
  if (res.status !== 200) throw new Error(`summary ${res.status}: ${JSON.stringify(res.body)}`);
  return res.body.data;
};

// An event with its activity, as every writer makes them; its days in order.
export const makeEvent = async (tenantId: string, userId: string, name: string, days: DaySpec[], opts: { status?: 'DRAFT' | 'CANCELLED'; archived?: boolean } = {}) => {
  const event = await createCalendarEvent(tenantId, userId, days, { name, ...opts });
  await prisma.$transaction((tx) => syncEventActivity(tx, event.id, userId));
  const dayIds = (await prisma.eventDay.findMany({ where: { eventId: event.id }, orderBy: { label: 'asc' } })).map((d) => d.id);
  return { id: event.id, tenantId, userId, dayIds };
};
export type TestEvent = Awaited<ReturnType<typeof makeEvent>>;

// A guest invited to every day of the event; yes and arrived: day indexes.
export const makeGuest = async (
  event: TestEvent,
  status: InviteStatus,
  { yes = [], arrived = [], guest = {}, invite = {} }: { yes?: number[]; arrived?: number[]; guest?: Partial<Prisma.GuestUncheckedCreateInput>; invite?: { isArchived?: boolean } } = {}
) => {
  const row = await prisma.guest.create({ data: { eventId: event.id, firstName: 'Guest', ...guest } });
  const days = (indexes: number[]) => indexes.map((i) => event.dayIds[i]!);
  await prisma.invite.create({
    data: {
      eventId: event.id, guestId: row.id, token: randomUUID(), status, deliveryMethod: 'EMAIL', createdBy: event.userId, updatedBy: event.userId, ...invite,
      inviteEventDay: { create: event.dayIds.map((eventDayId) => ({ eventDayId })) },
      attendances: { create: days(yes).map((eventDayId) => ({ eventDayId })) },
      checkIns: { create: days(arrived).map((eventDayId) => ({ eventDayId, checkedBy: event.userId })) },
    },
  });
  return row;
};

// An order with one ticket per status given, for every day or only `admits`.
export const makeOrder = async (
  event: TestEvent,
  { status = 'PAID', tickets = ['VALID'], guestId = null, admits, arrived = [] }:
    { status?: 'PAID' | 'REFUNDED'; tickets?: ('VALID' | 'CANCELLED')[]; guestId?: string | null; admits?: number[]; arrived?: number[] }
) => {
  const user = { createdBy: event.userId, updatedBy: event.userId };
  const type = await prisma.ticket.create({ data: { eventId: event.id, name: 'General', price: 100, priceCents: 10_000, totalQuantity: 50, ...user } });
  const order = await prisma.ticketOrder.create({
    data: {
      eventId: event.id, tenantId: event.tenantId, status, buyerName: 'Lerato', buyerEmail: 'lerato@test.invalid', idempotencyKey: randomUUID(), requestFingerprint: randomUUID(),
      subtotalCents: 10_000, commissionCents: 0, platformFixedFeeCents: 0, processingFeeCents: 0, totalCents: 10_000, transactionChargeCents: 0, commissionBps: 0,
      subaccountCode: 'x', termsVersion: 'x', holdExpiresAt: new Date(), guestId,
      items: { create: { ticketTypeId: type.id, typeName: 'General', quantity: tickets.length, unitPriceCents: 0, admitsAllDays: !admits, admittedDayIds: (admits ?? []).map((i) => event.dayIds[i]!) } },
    },
    include: { items: true },
  });
  for (const [i, ticketStatus] of tickets.entries()) {
    await prisma.issuedTicket.create({
      data: {
        orderId: order.id, eventId: event.id, ticketTypeId: type.id, orderItemId: order.items[0]!.id, number: randomUUID(), indexInOrder: i + 1, status: ticketStatus,
        // The first ticket's holder is who arrived.
        checkIns: { create: (i === 0 ? arrived : []).map((d) => ({ eventDayId: event.dayIds[d]!, checkedBy: event.userId })) },
      },
    });
  }
};

export const makeVendor = (tenantId: string, createdBy: string, data: Partial<Prisma.VendorSpaceUncheckedCreateInput> = {}) =>
  prisma.vendorSpace.create({ data: { tenantId, name: 'Vendor', email: `${randomUUID()}@test.invalid`, latitude: -33.9, longitude: 18.4, createdBy, updatedBy: createdBy, ...data } });

// A service with one product per flag: is it archived?
export const makeService = (vendorSpaceId: string, createdBy: string, products: boolean[], isArchived = false) =>
  prisma.vendorService.create({
    data: {
      vendorSpaceId, name: 'Sound', category: 'CATERING', isArchived, createdBy, updatedBy: createdBy,
      products: { create: products.map((archived) => ({ name: 'Item', isArchived: archived, createdBy, updatedBy: createdBy })) },
    },
  });

export const makeTodo = (activityId: string, userId: string, data: Partial<Prisma.ActivityTodoUncheckedCreateInput> = {}) =>
  prisma.activityTodo.create({ data: { activityId, title: 'To do', assigneeUserId: userId, sortOrder: 0, createdByUserId: userId, updatedBy: userId, ...data } });

// Every statement the app sends while `run` does its work.
export const recordSql = async (run: () => Promise<unknown>): Promise<string[]> => {
  const pool = testPgPool as unknown as { query: (...args: unknown[]) => unknown };
  const original = pool.query;
  const sent: string[] = [];
  pool.query = function (this: unknown, ...args: unknown[]) {
    const [query] = args as [string | { text: string }];
    sent.push(typeof query === 'string' ? query : query.text);
    return original.apply(pool, args);
  };
  try {
    await run();
  } finally {
    pool.query = original;
  }
  return sent;
};
export const aggregates = (sql: string[]) => sql.filter((text) => /\b(COUNT|SUM)\(/i.test(text));

export const cleanUpDashboard = async (tenantIds: string[]) => {
  const event = { tenantId: { in: tenantIds } };
  await prisma.ticketCheckIn.deleteMany({ where: { ticket: { event } } });
  await prisma.issuedTicket.deleteMany({ where: { event } });
  await prisma.ticketOrder.deleteMany({ where: { event } });
  await prisma.product.deleteMany({ where: { vendorService: { vendorSpace: event } } });
  await prisma.vendorService.deleteMany({ where: { vendorSpace: event } });
  await cleanUp(tenantIds);
};
