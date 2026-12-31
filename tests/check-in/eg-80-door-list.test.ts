import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { PassThrough } from 'node:stream';
import { monitorEventLoopDelay } from 'node:perf_hooks';
import { describe, it, expect, afterAll, beforeAll, beforeEach, vi } from 'vitest';
import request from 'supertest';
import app from '../../src/app.js';
import { Prisma } from '@prisma/client';
import { headersFor, installFirebaseMock } from '../helpers/team.js';
import { guestService } from '../../src/modules/guest/guest.service.js';
import { guestRepository } from '../../src/modules/guest/guest.repository.js';
import { rsvpService } from '../../src/modules/rsvp/rsvp.service.js';
import * as roster from '../../src/modules/check-in/roster.repository.js';
import { ticketStatementService } from '../../src/modules/ticket-sales/ticket-statement.service.js';
import { cleanupTicketSalesFixtures, salesUrl } from '../ticket-sales/helpers.js';
import { checkout, latestReference, payOnly, prisma, sellingEvent, type Selling } from '../ticket-sales/orders-helpers.js';

// ─────────────────────────────────────────
//  THE DOOR LIST, A PAGE AT A TIME (EG-80, Round 3, fix 4)
//
//  One event for the file: 4 buyers with 9 tickets, and invited guests.
// ─────────────────────────────────────────

vi.setConfig({ testTimeout: 60_000, hookTimeout: 120_000 });

type Ticket = { ticketId: string; ticketNumber: string; buyerName: string; checkedIn: boolean };
type Guest = { guestId: string; name: string; hostName: string | null; checkedIn: boolean };
let s: Selling;
let dayId: string;
const BUYERS = [['Zanele Dube', 3], ['Élodie Roux', 2], ['eben Smit', 1], ['Thandi Nkosi', 3]] as const;

const list = (query = '') => request(app).get(`/api/events/${s.ev.eventId}/check-in/days/${dayId}${query}`).set(headersFor(s.org.admin));
const read = async (query = '') => {
  const res = await list(query);
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return res.body.data as { guests: Guest[]; tickets: Ticket[]; counts: Record<string, number>; ticketCounts: { valid: number; arrived: number }; paging: { limit: number; guestsNext: string | null; ticketsNext: string | null } };
};

beforeAll(async () => {
  installFirebaseMock();
  s = await sellingEvent();
  dayId = s.ev.dayIds[0]!;
  for (const [name, quantity] of BUYERS) {
    const res = await checkout(s, [{ ticketTypeId: s.general, quantity }], { buyer: { name, email: `b-${randomUUID()}@test.invalid`, phone: '082 123 4567' } });
    await payOnly(await latestReference(res.body.data.orderId));
  }
  for (const [firstName, plus] of [['Naledi', ['Ayanda']], ['André', []], ['Bongani', []]] as const) {
    const { invite } = await guestRepository.createWithInvite(s.ev.eventId, s.org.admin.id, { firstName, surname: 'Khumalo', email: `${randomUUID()}@test.invalid`, phoneNumber: null, eventDayIds: [dayId], plusOnesAllowed: 1 });
    if (firstName !== 'Bongani') await rsvpService.submit({ token: invite.token, attending: true, attendingDayIds: [dayId], plusOneNames: [...plus] });
  }
});
beforeEach(() => installFirebaseMock());
afterAll(cleanupTicketSalesFixtures);

describe('pages', () => {
  it('follow on from each other: everyone once, in the order names are read, with the whole day’s counts on each', async () => {
    const whole = await read();
    expect([...new Set(whole.tickets.map((t) => t.buyerName))]).toEqual(['eben Smit', 'Élodie Roux', 'Thandi Nkosi', 'Zanele Dube']);
    expect(whole.guests.map((g) => g.name)).toEqual(['André Khumalo', 'Bongani Khumalo', 'Naledi Khumalo', 'Ayanda']);
    expect(whole.paging).toMatchObject({ guestsNext: null, ticketsNext: null });

    for (const which of ['tickets', 'guests'] as const) {
      const rows: unknown[] = [];
      let next: string | null = '';
      while (next !== null) {
        const page: Awaited<ReturnType<typeof read>> = await read(`?list=${which}&limit=2&${which}After=${next}`);
        expect(page[which].length).toBeLessThanOrEqual(2);
        expect([page.ticketCounts, page.counts]).toEqual([whole.ticketCounts, whole.counts]);
        rows.push(...page[which]);
        next = page.paging[`${which}Next`];
      }
      expect(rows).toEqual(whole[which]);
    }
  });

  it('the database is asked for one page, never the whole event', async () => {
    const page = await roster.findTicketPage({ eventId: s.ev.eventId, dayId, search: '', status: 'all', limit: 3, after: null });
    expect(page).toHaveLength(3);
    expect((await read('?limit=3&list=tickets')).tickets).toHaveLength(3);
    expect((await read('?limit=3&list=tickets')).guests).toEqual([]);
  });

  it('a page is filled when the next buyers by name have no ticket for the day', async () => {
    // More of them than a page's worth of orders: two orders are read for a page of one.
    const other = await sellingEvent();
    for (const [name, ticketTypeId] of [['Aa', other.saturday], ['Ab', other.saturday], ['Ac', other.saturday], ['Ba', other.general], ['Bb', other.general]] as const) {
      const res = await checkout(other, [{ ticketTypeId, quantity: 1 }], { buyer: { name, email: `b-${randomUUID()}@test.invalid`, phone: '082 123 4567' } });
      await payOnly(await latestReference(res.body.data.orderId));
    }
    const page = (after: string[] | null) => roster.findTicketPage({ eventId: other.ev.eventId, dayId: other.ev.dayIds[0]!, search: '', status: 'all', limit: 1, after });
    const first = await page(null);
    expect(first.map((t) => t.buyerName)).toEqual(['Ba']);
    const second = await page(roster.ticketCursor(first[0]!));
    expect(second.map((t) => t.buyerName)).toEqual(['Bb']);
    expect(await page(roster.ticketCursor(second[0]!))).toEqual([]);
  });

  it('search finds a buyer without their accent, a ticket number, a guest by their host', async () => {
    expect((await read('?search=elodie')).tickets.map((t) => t.buyerName)).toEqual(['Élodie Roux', 'Élodie Roux']);
    const one = (await read()).tickets[4]!;
    expect((await read(`?search=${one.ticketNumber.toLowerCase()}`)).tickets.map((t) => t.ticketId)).toEqual([one.ticketId]);
    expect((await read('?search=naledi')).guests.map((g) => g.name)).toEqual(['Naledi Khumalo', 'Ayanda']);
    expect((await read('?search=%25')).tickets).toEqual([]); // a % is a character here
  });

  it('refuses a page it did not give', async () => {
    for (const query of ['?limit=0', '?limit=5001', '?limit=x', '?status=maybe', '?list=vips', '?ticketsAfter=abc', '?guestsAfter=e30']) {
      const res = await list(query);
      expect([res.status, res.body.code], query).toEqual([400, 'CHECK_IN_PAGE_INVALID']);
    }
  });
});

describe('one ticket by hand', () => {
  it('checking in and undoing reads one ticket, not the list; the page and its filters show it', async () => {
    const lists = [vi.spyOn(prisma, '$queryRaw')];
    const ticket = (await read()).tickets[0]!;
    lists[0]!.mockClear();
    const checkedIn = await request(app).post(`/api/events/${s.ev.eventId}/check-in/days/${dayId}`).set(headersFor(s.org.admin)).send({ ticketId: ticket.ticketId });
    expect([checkedIn.status, checkedIn.body.data.ticket.ticketId, checkedIn.body.data.ticket.checkedIn]).toEqual([201, ticket.ticketId, true]);
    // The list's queries are the only raw ones on this route.
    expect(lists[0]!.mock.calls.filter((call) => /IssuedTicket/.test(Prisma.sql(...(call as unknown as [TemplateStringsArray, ...unknown[]])).sql))).toEqual([]);
    vi.restoreAllMocks();
    installFirebaseMock();
    // Sent again (its answer was lost): still in, since the first time.
    const again = await request(app).post(`/api/events/${s.ev.eventId}/check-in/days/${dayId}`).set(headersFor(s.org.admin)).send({ ticketId: ticket.ticketId });
    expect([again.status, again.body.data.created, again.body.data.ticket.checkedInAt]).toEqual([200, false, checkedIn.body.data.ticket.checkedInAt]);

    expect((await read('?status=in')).tickets.map((t) => t.ticketId)).toEqual([ticket.ticketId]);
    expect((await read('?status=out')).tickets).toHaveLength(8);
    expect((await read()).ticketCounts).toEqual({ valid: 9, arrived: 1 });
    const undo = () => request(app).delete(`/api/events/${s.ev.eventId}/check-in/days/${dayId}/tickets/${ticket.ticketId}`).set(headersFor(s.org.admin));
    expect((await undo()).body.data).toMatchObject({ removed: true, ticket: { ticketId: ticket.ticketId, checkedIn: false } });
    const undoneAgain = await undo();
    expect([undoneAgain.status, undoneAgain.body.data.removed]).toEqual([200, false]);
    expect((await read('?status=in')).tickets).toEqual([]);
  });
});

// Thousands of tickets, put straight into the database.
describe('a big event', () => {
  const ORDERS = 6000;
  let big: Selling;
  beforeAll(async () => {
    installFirebaseMock();
    big = await sellingEvent();
    const res = await checkout(big, [{ ticketTypeId: big.general, quantity: 1 }]);
    await payOnly(await latestReference(res.body.data.orderId));
    const from = res.body.data.orderId as string;
    await prisma.$executeRawUnsafe(`
      INSERT INTO "TicketOrder" SELECT (jsonb_populate_record(o, jsonb_build_object('id', o."id" || n, 'idempotencyKey', o."idempotencyKey" || n, 'policyRef', NULL, 'guestId', NULL, 'paidReference', o."paidReference" || n, 'paystackTransactionId', NULL, 'buyerName', 'Buyer ' || (n * 7919 % 10007)))).*
      FROM "TicketOrder" o, generate_series(1, ${ORDERS}) n WHERE o."id" = '${from}'`);
    await prisma.$executeRawUnsafe(`
      INSERT INTO "TicketOrderItem" SELECT (jsonb_populate_record(i, jsonb_build_object('id', i."id" || n, 'orderId', i."orderId" || n))).*
      FROM "TicketOrderItem" i, generate_series(1, ${ORDERS}) n WHERE i."orderId" = '${from}'`);
    await prisma.$executeRawUnsafe(`
      INSERT INTO "IssuedTicket" SELECT (jsonb_populate_record(t, jsonb_build_object('id', t."id" || n, 'orderId', t."orderId" || n, 'orderItemId', t."orderItemId" || n, 'number', 'TK-BIG' || n || t."number"))).*
      FROM "IssuedTicket" t, generate_series(1, ${ORDERS}) n WHERE t."orderId" = '${from}'`);
  });

  // The longest anything else would have waited, while `work` ran: the least
  // of up to three tries. Work that holds the server does so every time; a
  // busy laptop, now and then.
  const TOO_LONG_MS = 150;
  const blockedFor = async (work: () => Promise<unknown>): Promise<number> => {
    let least = Infinity;
    for (let i = 0; i < 3 && least >= TOO_LONG_MS; i++) {
      const delay = monitorEventLoopDelay({ resolution: 5 });
      delay.enable();
      await work();
      delay.disable();
      least = Math.min(least, delay.max / 1e6);
    }
    return least;
  };

  it('a page, the statement and its CSV never keep other requests waiting long', async () => {
    const url = `/api/events/${big.ev.eventId}/check-in/days/${big.ev.dayIds[0]}`;
    const page = () => request(app).get(`${url}?limit=100`).set(headersFor(big.org.admin)).then((r) => expect([r.status, r.body.data.tickets.length, r.body.data.ticketCounts.valid]).toEqual([200, 100, ORDERS + 1]));
    await page(); // warm
    expect(await blockedFor(page)).toBeLessThan(TOO_LONG_MS);

    let lines = 0;
    let atOnce = 0;
    const csv = async () => {
      const { write } = await ticketStatementService.exportCsv(big.ev.eventId, 'TENANT_ADMIN', big.org.tenantId);
      const out = new PassThrough();
      lines = 0;
      out.on('data', (part: Buffer) => {
        const n = part.toString().split('\r\n').length - 1;
        lines += n;
        atOnce = Math.max(atOnce, n);
      });
      await Promise.all([once(out, 'end'), write(out)]);
    };
    const blocked = await blockedFor(csv);
    expect(lines).toBe(ORDERS + 3); // the header, the orders, the total
    expect(atOnce).toBeLessThanOrEqual(500);
    expect(blocked).toBeLessThan(TOO_LONG_MS);
    const totals = (await request(app).get(`${salesUrl(big.ev.eventId)}/statement?pageSize=1`).set(headersFor(big.org.admin))).body.data.totals;
    expect(totals).toMatchObject({ orders: ORDERS + 1, tickets: ORDERS + 1 });
  });

  it('the guest list is sent as it is read: everyone once, newest first, in the same shape', async () => {
    // Imported together: 2,000 to a moment, so a batch ends among equals.
    await prisma.$executeRaw`
      INSERT INTO "Guest" ("id", "eventId", "firstName", "email", "createdAt", "updatedAt")
      SELECT 'eg80-' || ${big.ev.eventId} || n, ${big.ev.eventId}, 'Guest ' || n, 'g' || n || '@test.invalid', TIMESTAMP '2026-01-01' + (n / 2000) * INTERVAL '1 hour', now()
      FROM generate_series(1, 4500) n`;
    const res = await request(app).get(`/api/events/${big.ev.eventId}/guests`).set(headersFor(big.org.admin));
    expect([res.status, res.headers['content-type'], res.body.status]).toEqual([200, 'application/json; charset=utf-8', 'ok']);
    const rows = res.body.data as { id: string; createdAt: string; tickets: string[] }[];
    expect(rows).toHaveLength(await prisma.guest.count({ where: { eventId: big.ev.eventId } }));
    expect(new Set(rows.map((r) => r.id)).size).toBe(rows.length);
    expect(rows.map((r) => r.createdAt)).toEqual(rows.map((r) => r.createdAt).sort().reverse());
    expect(rows.filter((r) => r.tickets.length > 0)).toHaveLength(1);
    expect(rows[0]).not.toHaveProperty('ticketOrders');

    const out = new PassThrough();
    let longest = 0;
    out.on('data', (part: Buffer) => { longest = Math.max(longest, part.toString().split('"firstName"').length - 1); });
    await (await guestService.getAllForEvent(big.ev.eventId, 'TENANT_ADMIN', big.org.tenantId))(out);
    expect(longest).toBeLessThanOrEqual(500);

    // The download reads them the same way.
    const exported: string[] = [];
    let atOnce = 0;
    for await (const guests of guestRepository.findForExport(big.ev.eventId)) {
      atOnce = Math.max(atOnce, guests.length);
      exported.push(...guests.map((g) => g.id));
    }
    expect(atOnce).toBeLessThanOrEqual(500);
    expect(exported.sort()).toEqual(rows.map((r) => r.id).sort());

    const none = await request(app).get(`/api/events/${(await sellingEvent()).ev.eventId}/guests`).set(headersFor(big.org.admin));
    expect(none.status).toBe(404); // another organiser's
  });

  it('an empty guest list is an empty list', async () => {
    const empty = await sellingEvent();
    const res = await request(app).get(`/api/events/${empty.ev.eventId}/guests`).set(headersFor(empty.org.admin));
    expect([res.status, res.body]).toEqual([200, { status: 'ok', data: [] }]);
  });
});
