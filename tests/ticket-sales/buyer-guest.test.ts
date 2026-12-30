import { randomUUID } from 'crypto';
import { describe, it, expect, afterEach, beforeEach } from 'vitest';
import request from 'supertest';
import app from '../../src/app.js';
import { headersFor, installFirebaseMock } from '../helpers/team.js';
import { clearSentEmails } from '../helpers/sent-emails.js';
import { mockResendSend } from '../setup.js';
import { pdfPagesOf } from '../helpers/pdf.js';
import { buildPassPayload } from '../../src/modules/check-in-pass/check-in-pass-token.util.js';
import { guestRepository } from '../../src/modules/guest/guest.repository.js';
import { rsvpService } from '../../src/modules/rsvp/rsvp.service.js';
import { ticketStockRepository } from '../../src/modules/ticket-order/ticket-stock.repository.js';
import { ticketOrderWorker } from '../../src/modules/ticket-order/ticket-order.worker.js';
import { MAX_GUESTS_PER_EVENT } from '../../src/modules/guest/guest-ceiling.util.js';
import { cleanupTicketSalesFixtures, createOrg, createTicketedEvent, createType, givePayoutAccount, setSales, updateType, VALID_TYPE } from './helpers.js';
import { buyAndPay, checkout, fakePaystack, latestReference, orderStatus, pay, sellingEvent, sendWebhook, prisma, type Selling } from './orders-helpers.js';

// ─────────────────────────────────────────
//  THE BUYER BECOMES A GUEST; NAMED TICKETS (Ticket 9, Round A;
//  docs/changelog/2026-12-06-1100-ticket-9-round-a.md)
//
//  A confirmed order makes its buyer a guest of the event (or attaches it to
//  the live guest with their email), with the invited guest's portal and
//  their tickets on it. Places come from tickets only, never counted twice.
//  Voiding every ticket makes a purchase-created guest not attending. Every
//  ticket reads "<buyer> · Ticket N of M" everywhere. The 5,000 guest
//  ceiling holds at setup: guests plus ticket quantities.
// ─────────────────────────────────────────

beforeEach(() => {
  installFirebaseMock();
  clearSentEmails();
});

afterEach(async () => {
  await cleanupTicketSalesFixtures();
});

const DAY1 = 0;
const DAY2 = 1;

const guestOf = (orderId: string) =>
  prisma.ticketOrder.findUniqueOrThrow({ where: { id: orderId }, select: { guestId: true } }).then((o) => o.guestId);

const guestRow = (guestId: string) =>
  prisma.guest.findUniqueOrThrow({
    where: { id: guestId },
    include: { invites: { where: { isArchived: false }, include: { attendances: true, inviteEventDay: true } } },
  });

const portal = (token: string) => request(app).get(`/api/rsvp/validate/${token}`);

const portalTokenOf = async (guestId: string) =>
  (await prisma.invite.findFirstOrThrow({ where: { guestId, isArchived: false }, orderBy: { createdAt: 'desc' } })).token;

const scan = (s: Selling, dayIndex: number, ticketId: string) =>
  request(app)
    .post(`/api/events/${s.ev.eventId}/check-in/scan`)
    .set(headersFor(s.org.admin))
    .send({ eventDayId: s.ev.dayIds[dayIndex], payload: buildPassPayload({ id: ticketId, kind: 'TICKET' }) });

const cancel = (s: Selling, orderId: string, ticketIds?: string[]) =>
  request(app)
    .post(`/api/events/${s.ev.eventId}/ticket-sales/orders/${orderId}/cancel`)
    .set(headersFor(s.org.admin))
    .send({ reason: 'The organiser cancelled it', ...(ticketIds && { ticketIds }) });

const detail = async (s: Selling) => (await request(app).get(`/api/events/${s.ev.eventId}`).set(headersFor(s.org.admin))).body.data;

const attendingCounts = async (s: Selling) =>
  Object.fromEntries((await detail(s)).eventDays.map((d: { label: string; attendingCount: number }) => [d.label, d.attendingCount]));

const doorList = async (s: Selling, dayIndex: number) =>
  (await request(app).get(`/api/events/${s.ev.eventId}/check-in/days/${s.ev.dayIds[dayIndex]}`).set(headersFor(s.org.admin))).body.data;

// Checkout and pay as a given buyer.
const buyAs = async (s: Selling, buyer: { name: string; email: string; phone?: string }, items: { ticketTypeId: string; quantity: number }[]) => {
  const res = await checkout(s, items, { buyer: { phone: '082 123 4567', ...buyer } });
  if (res.status !== 201) throw new Error(`checkout answered ${res.status}: ${JSON.stringify(res.body)}`);
  const orderId = res.body.data.orderId as string;
  await pay(await latestReference(orderId));
  const tickets = await prisma.issuedTicket.findMany({ where: { orderId }, orderBy: { indexInOrder: 'asc' } });
  return { orderId, token: res.body.data.orderToken as string, tickets };
};

// An invited guest on the selling event, through the app's own repository.
const invitedGuest = (s: Selling, email: string, dayIds: string[]) =>
  guestRepository.createWithInvite(s.ev.eventId, s.org.admin.id, {
    firstName: 'Lerato',
    surname: 'Mokoena',
    email,
    phoneNumber: null,
    eventDayIds: dayIds,
    plusOnesAllowed: 1,
  });

describe('a confirmed order makes the buyer a guest', () => {
  it('a new buyer: a guest, attending the days their tickets admit, with a portal token and their tickets on the portal', async () => {
    const s = await sellingEvent();
    const email = `new-${randomUUID()}@test.invalid`;
    const { orderId, tickets } = await buyAs(s, { name: 'Lerato Mokoena', email }, [
      { ticketTypeId: s.general, quantity: 2 },
      { ticketTypeId: s.saturday, quantity: 1 },
    ]);

    const guestId = await guestOf(orderId);
    expect(guestId).not.toBeNull();
    const guest = await guestRow(guestId!);
    expect(guest).toMatchObject({ firstName: 'Lerato', surname: 'Mokoena', email, phoneNumber: '+27821234567', source: 'TICKET_PURCHASE', isArchived: false, pendingApproval: false });
    expect(guest.invites).toHaveLength(1);
    const invite = guest.invites[0]!;
    expect(invite.status).toBe('ACCEPTED');
    expect(invite.token).toMatch(/^[0-9a-f]{64}$/);
    expect(invite.attendances.map((a) => a.eventDayId).sort()).toEqual([...s.ev.dayIds].sort());

    // The portal: the invited guest's page, with their tickets and no reply form.
    const page = await portal(invite.token);
    expect(page.status).toBe(200);
    expect(page.body.data.invite.status).toBe('ACCEPTED');
    expect(page.body.data).toMatchObject({ canReply: false, replyLock: 'HOLDS_TICKETS', tickets: { status: 'VALID', message: null } });
    const shown = page.body.data.tickets.orders[0].tickets as { id: string; payload: string; name: string }[];
    expect(shown.map((t) => t.id)).toEqual(tickets.map((t) => t.id));
    for (const t of shown) expect(t.payload).toBe(buildPassPayload({ id: t.id, kind: 'TICKET' }));
    // The programme opens with the same token.
    expect((await request(app).post('/api/rsvp/program').send({ token: invite.token })).status).toBe(200);

    // The confirmation email links to the guest page, and still to the order.
    const email1 = mockResendSend.mock.calls.map((c) => c[0] as { to: string; html: string }).find((e) => e.to === email)!;
    expect(email1.html).toContain(`/rsvp?token=${invite.token}`);
    expect(email1.html).toMatch(/\/tickets\/order#token=/);
  }, 60000);

  it('an invited buyer (the same email, in another case and with spaces): attached to that guest, no duplicate', async () => {
    const s = await sellingEvent();
    const email = `lerato-${randomUUID()}@test.invalid`;
    const { guest } = await invitedGuest(s, email, [s.ev.dayIds[DAY1]!]);
    const before = await prisma.guest.count({ where: { eventId: s.ev.eventId } });

    const { orderId } = await buyAs(s, { name: 'Lerato M', email: `  ${email.toUpperCase()}  ` }, [{ ticketTypeId: s.general, quantity: 1 }]);
    expect(await guestOf(orderId)).toBe(guest.id);
    expect(await prisma.guest.count({ where: { eventId: s.ev.eventId } })).toBe(before);
    // Their own invitation and details are theirs: unchanged.
    const row = await guestRow(guest.id);
    expect(row).toMatchObject({ source: null, firstName: 'Lerato', surname: 'Mokoena' });
    expect(row.invites).toHaveLength(1);
    // Their portal shows the tickets, and the reply form is locked while they hold them.
    const page = await portal(row.invites[0]!.token);
    expect(page.body.data).toMatchObject({ canReply: false, replyLock: 'HOLDS_TICKETS', tickets: { status: 'VALID' } });
  }, 60000);

  it('a pending checkout, a failed payment or a mismatched one: no guest', async () => {
    const s = await sellingEvent();
    const pendingEmail = `pending-${randomUUID()}@test.invalid`;
    const pending = await checkout(s, [{ ticketTypeId: s.general, quantity: 1 }], { buyer: { name: 'Pending Buyer', email: pendingEmail } });
    expect(pending.status).toBe(201);

    const failedEmail = `failed-${randomUUID()}@test.invalid`;
    const failed = await checkout(s, [{ ticketTypeId: s.general, quantity: 1 }], { buyer: { name: 'Failed Buyer', email: failedEmail } });
    const failedRef = await latestReference(failed.body.data.orderId);
    fakePaystack.fail(failedRef);
    await sendWebhook('charge.failed', fakePaystack.webhookDataFor(failedRef));

    const wrongEmail = `wrong-${randomUUID()}@test.invalid`;
    const wrong = await checkout(s, [{ ticketTypeId: s.general, quantity: 1 }], { buyer: { name: 'Wrong Amount', email: wrongEmail } });
    await pay(await latestReference(wrong.body.data.orderId), { amount: 100 });

    const orders = await prisma.ticketOrder.findMany({ where: { eventId: s.ev.eventId }, select: { status: true, guestId: true } });
    expect(orders.map((o) => o.status).sort()).toEqual(['FAILED', 'PENDING', 'UNDER_REVIEW']);
    expect(orders.every((o) => o.guestId === null)).toBe(true);
    expect(await prisma.guest.count({ where: { eventId: s.ev.eventId, email: { in: [pendingEmail, failedEmail, wrongEmail] } } })).toBe(0);
  }, 60000);

  it('a second order by the same buyer: the same guest, both orders on the portal', async () => {
    const s = await sellingEvent();
    const email = `twice-${randomUUID()}@test.invalid`;
    const first = await buyAs(s, { name: 'Lerato Mokoena', email }, [{ ticketTypeId: s.saturday, quantity: 1 }]);
    const second = await buyAs(s, { name: 'Lerato Mokoena', email: email.toUpperCase() }, [{ ticketTypeId: s.general, quantity: 2 }]);
    const guestId = await guestOf(first.orderId);
    expect(await guestOf(second.orderId)).toBe(guestId);
    expect(await prisma.guest.count({ where: { eventId: s.ev.eventId, source: 'TICKET_PURCHASE' } })).toBe(1);

    const page = await portal(await portalTokenOf(guestId!));
    expect(page.body.data.tickets.orders.map((o: { orderId: string }) => o.orderId)).toEqual([first.orderId, second.orderId]);
    // The first only admitted Day 2; the second admits both: attending both.
    const invite = (await guestRow(guestId!)).invites[0]!;
    expect(invite.attendances.map((a) => a.eventDayId).sort()).toEqual([...s.ev.dayIds].sort());
  }, 60000);

  it('a late success after the buyer closed the browser (the hold expired): the guest and tickets exactly once, however often it comes', async () => {
    const s = await sellingEvent();
    const email = `late-${randomUUID()}@test.invalid`;
    const res = await checkout(s, [{ ticketTypeId: s.general, quantity: 3 }], { buyer: { name: 'Late Buyer', email } });
    const orderId = res.body.data.orderId as string;
    // Nobody comes back to the callback page; the hold runs out.
    await ticketOrderWorker.runOnce({ now: new Date(Date.now() + 31 * 60_000), eventIds: [s.ev.eventId] });
    expect((await prisma.ticketOrder.findUniqueOrThrow({ where: { id: orderId } })).status).toBe('EXPIRED');
    expect(await prisma.guest.count({ where: { eventId: s.ev.eventId, email } })).toBe(0);

    const data = fakePaystack.pay(await latestReference(orderId));
    await Promise.all([sendWebhook('charge.success', data), sendWebhook('charge.success', { ...data, gateway_response: 'again' })]);
    await sendWebhook('charge.success', data);

    expect(await prisma.guest.count({ where: { eventId: s.ev.eventId, email } })).toBe(1);
    expect(await prisma.issuedTicket.count({ where: { orderId } })).toBe(3);
    const guestId = await guestOf(orderId);
    expect((await guestRow(guestId!)).invites).toHaveLength(1);
  }, 60000);
});

describe('places come from tickets, counted once', () => {
  it('a buyer-guest counts once, as their tickets: day counts, acceptedGuestCount, the plan count and the door list', async () => {
    const s = await sellingEvent();
    await prisma.eventDay.update({ where: { id: s.ev.dayIds[DAY1]! }, data: { capacity: 10 } });
    // A purchase-created buyer with 2 tickets for both days.
    await buyAs(s, { name: 'New Buyer', email: `nb-${randomUUID()}@test.invalid` }, [{ ticketTypeId: s.general, quantity: 2 }]);
    // An invited guest who said yes to Day 1, then bought 1 ticket for both days.
    const email = `inv-${randomUUID()}@test.invalid`;
    const { invite } = await invitedGuest(s, email, [s.ev.dayIds[DAY1]!]);
    await rsvpService.submit({ token: invite.token, attending: true, attendingDayIds: [s.ev.dayIds[DAY1]!], plusOneNames: ['Partner'] });
    expect(await attendingCounts(s)).toEqual({ 'Day 1': 4, 'Day 2': 2 }); // 2 tickets, the guest and their plus-one
    await buyAs(s, { name: 'Lerato Mokoena', email }, [{ ticketTypeId: s.general, quantity: 1 }]);

    // Day 1: 3 tickets and the plus-one; the invited guest's own RSVP isn't counted now.
    expect(await attendingCounts(s)).toEqual({ 'Day 1': 4, 'Day 2': 3 });
    const d = await detail(s);
    expect(d.acceptedGuestCount).toBe(1); // the plus-one only: tickets never count here
    expect(d.guestLimit.currentCount).toBe(1); // the invited guest; never the purchase-created one

    // The door list: their tickets, never a guest row for either buyer.
    const list = await doorList(s, DAY1);
    expect(list.guests.map((g: { name: string }) => g.name)).toEqual(['Partner']);
    expect(list.counts.expected).toBe(1);
    expect(list.tickets).toHaveLength(3);
  }, 60000);
});

describe('voiding', () => {
  it('one of three: still attending with two valid codes; all three: not attending, every code refused, the portal says cancelled', async () => {
    const s = await sellingEvent();
    const { orderId, tickets } = await buyAs(s, { name: 'Lerato Mokoena', email: `void-${randomUUID()}@test.invalid` }, [{ ticketTypeId: s.general, quantity: 3 }]);
    const guestId = (await guestOf(orderId))!;
    const token = await portalTokenOf(guestId);

    expect((await cancel(s, orderId, [tickets[1]!.id])).status).toBe(200);
    let invite = (await guestRow(guestId)).invites[0]!;
    expect(invite.status).toBe('ACCEPTED');
    let page = (await portal(token)).body.data;
    expect(page.tickets.status).toBe('VALID');
    const codes = page.tickets.orders[0].tickets.filter((t: { payload: string | null }) => t.payload !== null);
    expect(codes.map((t: { id: string }) => t.id)).toEqual([tickets[0]!.id, tickets[2]!.id]);
    expect((await scan(s, DAY1, tickets[1]!.id)).body.data).toMatchObject({ result: 'RED', reason: 'TICKET_CANCELLED' });
    expect((await scan(s, DAY1, tickets[0]!.id)).body.data.result).toBe('GREEN');

    // A full refund voids the other two.
    const order = await prisma.ticketOrder.findUniqueOrThrow({ where: { id: orderId } });
    await sendWebhook('refund.processed', { id: Date.now(), transaction_reference: order.paidReference, amount: order.totalCents, currency: 'ZAR', status: 'processed' });
    const guest = await guestRow(guestId);
    invite = guest.invites[0]!;
    expect(guest.isArchived).toBe(false); // the record stays
    expect(invite.status).toBe('DECLINED');
    expect(invite.attendances).toEqual([]);
    for (const t of tickets) {
      expect((await scan(s, DAY2, t.id)).body.data).toMatchObject({ result: 'RED', reason: 'TICKET_CANCELLED' });
    }
    page = (await portal(token)).body.data;
    expect(page.tickets).toMatchObject({ status: 'CANCELLED', message: 'Your tickets for this event were cancelled, so they no longer admit anyone.' });
    expect(page.tickets.orders[0].tickets.every((t: { payload: string | null }) => t.payload === null)).toBe(true);
    expect(page).toMatchObject({ canReply: false, replyLock: 'TICKETS_CANCELLED' });
    // No free place by replying instead.
    const reply = await request(app).post('/api/rsvp/submit').send({ token, attending: true, attendingDayIds: [s.ev.dayIds[DAY1]] });
    expect(reply.status).toBe(409);
    expect(reply.body.code).toBe('RSVP_TICKET_HOLDER');
    expect(await attendingCounts(s)).toEqual({ 'Day 1': 0, 'Day 2': 0 });
    // The audit trail: every ticket kept, each with how it ended.
    expect((await prisma.issuedTicket.findMany({ where: { orderId }, orderBy: { indexInOrder: 'asc' } })).map((t) => t.status)).toEqual(['REFUNDED', 'CANCELLED', 'REFUNDED']);
  }, 60000);

  it('an invited guest whose tickets are all voided goes back to their own answer, and may reply again', async () => {
    const s = await sellingEvent();
    const email = `back-${randomUUID()}@test.invalid`;
    const { guest, invite } = await invitedGuest(s, email, [s.ev.dayIds[DAY1]!]);
    await rsvpService.submit({ token: invite.token, attending: true, attendingDayIds: [s.ev.dayIds[DAY1]!] });
    const { orderId } = await buyAs(s, { name: 'Lerato Mokoena', email }, [{ ticketTypeId: s.saturday, quantity: 1 }]);
    expect(await attendingCounts(s)).toEqual({ 'Day 1': 0, 'Day 2': 1 });
    const holding = await request(app).post('/api/rsvp/submit').send({ token: invite.token, attending: false });
    expect(holding.status).toBe(409);
    expect(holding.body.code).toBe('RSVP_TICKET_HOLDER');

    expect((await cancel(s, orderId)).status).toBe(200);
    expect(await attendingCounts(s)).toEqual({ 'Day 1': 1, 'Day 2': 0 });
    const row = await guestRow(guest.id);
    expect(row.invites[0]!.status).toBe('ACCEPTED');
    const page = (await portal(invite.token)).body.data;
    expect(page).toMatchObject({ canReply: true, replyLock: null, tickets: { status: 'CANCELLED' } });
    expect((await doorList(s, DAY1)).guests.map((g: { guestId: string }) => g.guestId)).toEqual([guest.id]);
  }, 60000);
});

describe('named tickets', () => {
  it('"<buyer> · Ticket N of M" on the PDF, the order API, the portal, the door list and a scan; unchanged after a void', async () => {
    const s = await sellingEvent();
    const email = `named-${randomUUID()}@test.invalid`;
    const { orderId, token, tickets } = await buyAs(s, { name: 'Lerato Mokoena', email }, [{ ticketTypeId: s.general, quantity: 3 }]);
    const names = ['Lerato Mokoena · Ticket 1 of 3', 'Lerato Mokoena · Ticket 2 of 3', 'Lerato Mokoena · Ticket 3 of 3'];

    // The PDF, one page per ticket.
    const sent = mockResendSend.mock.calls.map((c) => c[0] as { to: string; attachments: { contentType: string; content: string }[] }).find((e) => e.to === email)!;
    const pdf = sent.attachments.find((a) => a.contentType === 'application/pdf')!;
    const pages = await pdfPagesOf(Buffer.from(pdf.content, 'base64'));
    expect(pages.map((p) => p.text.find((t) => t.startsWith('Lerato Mokoena')))).toEqual(names);

    const check = async () => {
      const order = (await orderStatus(token)).body.data.tickets as { name: string; holderName: string; label: string }[];
      expect(order.map((t) => t.name)).toEqual(names);
      expect(order.every((t) => t.holderName === 'Lerato Mokoena')).toBe(true);
      const page = (await portal(await portalTokenOf((await guestOf(orderId))!))).body.data;
      expect(page.tickets.orders[0].tickets.map((t: { name: string }) => t.name)).toEqual(names);
    };
    await check();
    const list = await doorList(s, DAY1);
    expect(list.tickets.map((t: { name: string }) => t.name)).toEqual(names);
    const scanned = (await scan(s, DAY1, tickets[2]!.id)).body.data;
    expect(scanned.person).toMatchObject({ name: 'Lerato Mokoena', ticketName: 'Lerato Mokoena · Ticket 3 of 3', detail: 'Ticket 3 of 3 · General' });

    // Void the second: nothing renumbers.
    expect((await cancel(s, orderId, [tickets[1]!.id])).status).toBe(200);
    await check();
    expect((await doorList(s, DAY1)).tickets.map((t: { name: string }) => t.name)).toEqual([names[0], names[2]]);
  }, 60000);
});

describe('announcements reach buyer-guests like any attending guest', () => {
  it('ATTENDING, for the event and for a day their tickets admit; not once their tickets are voided', async () => {
    const s = await sellingEvent();
    const { orderId } = await buyAs(s, { name: 'Lerato Mokoena', email: `ann-${randomUUID()}@test.invalid` }, [{ ticketTypeId: s.saturday, quantity: 1 }]);
    const preview = (audience: string, eventDayId?: string) =>
      request(app)
        .post(`/api/events/${s.ev.eventId}/announcements/preview`)
        .set(headersFor(s.org.admin))
        .send({ audience, ...(eventDayId && { eventDayId }) });
    expect((await preview('ATTENDING')).body.data.recipientCount).toBe(1);
    expect((await preview('ATTENDING', s.ev.dayIds[DAY2])).body.data.recipientCount).toBe(1);
    expect((await preview('ATTENDING', s.ev.dayIds[DAY1])).body.data.recipientCount).toBe(0);
    await cancel(s, orderId);
    expect((await preview('ATTENDING')).body.data.recipientCount).toBe(0);
    expect((await preview('NOT_ATTENDING')).body.data.recipientCount).toBe(1);

    // An invited guest who declined their Day 1 invitation, then bought a
    // Day 2 ticket: attending Day 2 by their ticket, whatever their answer.
    const email = `declined-${randomUUID()}@test.invalid`;
    const { invite } = await invitedGuest(s, email, [s.ev.dayIds[DAY1]!]);
    await prisma.invite.update({ where: { id: invite.id }, data: { deliveredAt: new Date() } });
    await rsvpService.submit({ token: invite.token, attending: false });
    expect((await preview('NOT_ATTENDING')).body.data.recipientCount).toBe(2);
    await buyAs(s, { name: 'Lerato Mokoena', email }, [{ ticketTypeId: s.saturday, quantity: 1 }]);
    expect((await preview('ATTENDING')).body.data.recipientCount).toBe(1);
    expect((await preview('ATTENDING', s.ev.dayIds[DAY2])).body.data.recipientCount).toBe(1);
    expect((await preview('NOT_ATTENDING')).body.data.recipientCount).toBe(1);
  }, 60000);
});

describe('the 5,000 guest ceiling holds at setup (decision D1)', () => {
  it('ticket types can only add up to what the guests leave; switching sales on checks the sum; a buyer-guest never counts', async () => {
    const org = await createOrg();
    await givePayoutAccount(org.tenantId);
    const ev = await createTicketedEvent(org);
    const s = { org, ev } as unknown as Selling;
    const big = await createType(org.admin, ev.eventId, { name: 'Big', quantity: MAX_GUESTS_PER_EVENT });
    expect(big.status).toBe(201);
    // One more ticket in a second type: past the ceiling.
    const over = await createType(org.admin, ev.eventId, { name: 'One more', quantity: 1 });
    expect(over.status).toBe(422);
    expect(over.body.code).toBe('TICKET_QUANTITY_OVER_CEILING');
    // A guest takes a place: the type can't be raised, but it saves unchanged, and lowering it is fine.
    // (Organisers can't add guests to a public event; this one is from before
    // it was public, as a registrant from before sales would be.)
    const earlier = await invitedGuest(s, `g-${randomUUID()}@test.invalid`, [ev.dayIds[0]!]);
    expect((await updateType(org.admin, ev.eventId, big.body.data.id, { name: 'Big renamed' })).status).toBe(200);
    // Sales can't be switched on while guests and tickets add up past it.
    const refused = await setSales(org.admin, ev.eventId, { enabled: true });
    expect(refused.status).toBe(422);
    expect(refused.body.code).toBe('TICKET_QUANTITY_OVER_CEILING');
    expect((await updateType(org.admin, ev.eventId, big.body.data.id, { quantity: MAX_GUESTS_PER_EVENT - 1 })).status).toBe(200);
    expect((await setSales(org.admin, ev.eventId, { enabled: true })).status).toBe(200);

    // While it sells, adding a guest counts the ticket quantities too: the
    // earlier guest's plus-one doesn't fit (1 guest + 4,999 tickets).
    const plusOne = await request(app)
      .post('/api/rsvp/submit')
      .send({ token: earlier.invite.token, attending: true, attendingDayIds: [ev.dayIds[0]], plusOneNames: ['One Too Many'] });
    expect(plusOne.status).toBe(409);
    expect(plusOne.body.code).toBe('REGISTRATION_FULL');
    // Without one, their reply goes through.
    expect((await request(app).post('/api/rsvp/submit').send({ token: earlier.invite.token, attending: true, attendingDayIds: [ev.dayIds[0]] })).status).toBe(200);

    // A purchase-created guest is never refused and never counted.
    const sold = { org, ev, general: big.body.data.id } as unknown as Selling;
    await buyAndPay(sold, [{ ticketTypeId: big.body.data.id, quantity: 1 }]);
    expect(await guestRepository.countAllForEvent(ev.eventId)).toBe(1);
    expect(await guestRepository.countForEvent(ev.eventId)).toBe(1);
  }, 60000);
});

// ── Decisions D7, D8, D9 (2026-12-06) ──

describe('a ticket type on sale with no quantity is never sold (D7)', () => {
  // A type saved before quantities were required: no API path makes one now.
  const makeLegacy = (id: string) => prisma.ticket.update({ where: { id }, data: { totalQuantity: null } });
  const publicTypes = async (shareToken: string) =>
    ((await request(app).get(`/api/public-events/${shareToken}`)).body.data.ticketSales.ticketTypes as { id: string }[]).map((t) => t.id);

  it('switching sales on or resuming them is refused, naming the type; checkout refuses it; the public page leaves it out', async () => {
    const org = await createOrg();
    await givePayoutAccount(org.tenantId);
    const ev = await createTicketedEvent(org);
    const legacy = await createType(org.admin, ev.eventId, { name: 'Old general', quantity: 50 });
    expect(legacy.status).toBe(201);
    await makeLegacy(legacy.body.data.id);

    // The requirement, and the refusal.
    const view = await request(app).get(`/api/events/${ev.eventId}/ticket-sales`).set(headersFor(org.admin));
    expect(view.body.data).toMatchObject({ canEnable: false, requirements: { activeTicketType: true, everyTypeHasQuantity: false } });
    const refused = await setSales(org.admin, ev.eventId, { enabled: true });
    expect(refused.status).toBe(422);
    expect(refused.body.code).toBe('TICKET_SALES_TYPE_QUANTITY_REQUIRED');
    expect(refused.body.message).toContain("'Old general'");
    expect((await prisma.event.findUniqueOrThrow({ where: { id: ev.eventId } })).ticketing).toBe('FREE');

    // Given a quantity, sales switch on.
    expect((await updateType(org.admin, ev.eventId, legacy.body.data.id, { quantity: 50 })).status).toBe(200);
    expect((await setSales(org.admin, ev.eventId, { enabled: true })).status).toBe(200);

    // A second legacy type on sale while selling: not offered, not sold.
    const second = await createType(org.admin, ev.eventId, { name: 'Old VIP', quantity: 10 });
    await makeLegacy(second.body.data.id);
    expect(await publicTypes(ev.shareToken)).toEqual([legacy.body.data.id]);
    const s = { org, ev } as unknown as Selling;
    const bought = await checkout(s, [{ ticketTypeId: second.body.data.id, quantity: 1 }]);
    expect(bought.status).toBe(409);
    expect(bought.body.code).toBe('TICKET_ORDER_TYPE_UNAVAILABLE');
    expect((await prisma.ticket.findUniqueOrThrow({ where: { id: second.body.data.id } })).heldCount).toBe(0);
    // The hold itself refuses it too (a retry holds again without the type checks).
    const line = { ticketTypeId: second.body.data.id as string, quantity: 1, admitsAllDays: true, admittedDayIds: [] };
    expect(await prisma.$transaction((tx) => ticketStockRepository.hold(tx, ev.eventId, [line]))).toEqual({ ticketTypeId: line.ticketTypeId });

    // Paused, it can't resume while that type is on sale; hidden, it can.
    expect((await setSales(org.admin, ev.eventId, { paused: true })).status).toBe(200);
    const resume = await setSales(org.admin, ev.eventId, { paused: false });
    expect(resume.status).toBe(422);
    expect(resume.body.code).toBe('TICKET_SALES_TYPE_QUANTITY_REQUIRED');
    await prisma.ticket.update({ where: { id: second.body.data.id }, data: { status: 'HIDDEN' } });
    expect((await setSales(org.admin, ev.eventId, { paused: false })).status).toBe(200);
  }, 60000);
});

describe("the full update's ceiling check is serialised with the type endpoints (D8)", () => {
  // A save re-sends every saved type (one it leaves out is removed), so each
  // save here raises a different saved type and removes nothing.
  const setupTypes = async () => {
    const org = await createOrg();
    const ev = await createTicketedEvent(org);
    const ids: string[] = [];
    for (const [name, quantity] of [['Base', 4_000], ['X', 300], ['Y', 300]] as const) {
      const t = await createType(org.admin, ev.eventId, { name, quantity });
      expect(t.status).toBe(201);
      ids.push(t.body.data.id);
    }
    const [base, x, y] = ids as [string, string, string];
    const total = async () =>
      (await prisma.ticket.aggregate({ where: { eventId: ev.eventId, isArchived: false }, _sum: { totalQuantity: true } }))._sum.totalQuantity;
    // Raise one type to 700 through the full update, re-sending the others unchanged.
    const raise = (id: string) =>
      request(app)
        .put(`/api/events/${ev.eventId}/full`)
        .set(headersFor(org.admin))
        .send({ tickets: ids.map((t) => (t === id ? { id: t, name: t === x ? 'X' : 'Y', priceCents: VALID_TYPE.priceCents, quantity: 700 } : { id: t })) });
    return { org, ev, base, x, y, total, raise };
  };

  it('two saves racing for the last places: one saves, one is refused', async () => {
    // 4,600 now; each raise alone makes 5,000; both would make 5,400.
    const { raise, x, y, total } = await setupTypes();
    const results = await Promise.all([raise(x), raise(y)]);
    expect(results.map((r) => r.status).sort()).toEqual([200, 422]);
    expect(results.find((r) => r.status === 422)!.body.code).toBe('TICKET_QUANTITY_OVER_CEILING');
    expect(await total()).toBe(5_000);
  }, 60000);

  it('a save racing the type endpoint for the last places: one saves, one is refused', async () => {
    const { org, ev, raise, x, y, total } = await setupTypes();
    const results = await Promise.all([raise(x), updateType(org.admin, ev.eventId, y, { quantity: 700 })]);
    expect(results.map((r) => r.status).sort()).toEqual([200, 422]);
    expect(results.find((r) => r.status === 422)!.body.code).toBe('TICKET_QUANTITY_OVER_CEILING');
    expect(await total()).toBe(5_000);
  }, 60000);
});

describe('the confirmation email has one button (D9)', () => {
  it('"Open your guest page" is the button; "View your order" is a plain link below it', async () => {
    const s = await sellingEvent();
    const email = `one-button-${randomUUID()}@test.invalid`;
    const { orderId } = await buyAs(s, { name: 'Lerato Mokoena', email }, [{ ticketTypeId: s.general, quantity: 1 }]);
    const token = await portalTokenOf((await guestOf(orderId))!);
    const sent = mockResendSend.mock.calls.map((c) => c[0] as { to: string; html: string; text: string }).find((e) => e.to === email)!;

    const buttons = [...sent.html.matchAll(/<a [^>]*class="eg-button"[^>]*>([^<]*)<\/a>/g)];
    expect(buttons.map((b) => b[1])).toEqual(['Open your guest page']);
    expect(buttons[0]![0]).toContain(`/rsvp?token=${token}`);
    const orderLink = sent.html.match(/<a href="([^"]*\/tickets\/order#token=[^"]*)"[^>]*class="eg-muted"[^>]*>View your order<\/a>/);
    expect(orderLink).not.toBeNull();
    // Below the button.
    expect(sent.html.indexOf('View your order')).toBeGreaterThan(sent.html.indexOf('Open your guest page'));
    expect(sent.text).toMatch(/Open your guest page:\n\S*\/rsvp\?token=/);
    expect(sent.text).toMatch(/View your order:\n\S*\/tickets\/order#token=/);
  }, 60000);
});
