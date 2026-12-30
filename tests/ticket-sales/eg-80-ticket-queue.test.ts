import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import request from 'supertest';
import app from '../../src/app.js';
import { installFirebaseMock } from '../helpers/team.js';
import { sentEmails, clearSentEmails, acceptAllEmails, failEmailsTo } from '../helpers/sent-emails.js';
import { mockResendSend } from '../setup.js';
import { pdfPagesOf } from '../helpers/pdf.js';
import { ticketOrderEmails } from '../../src/modules/ticket-order/ticket-order-emails.js';
import { ticketOrderJobRepository } from '../../src/modules/ticket-order/ticket-order-job.repository.js';
import { startTicketOrderJobWorker, ticketOrderJobWorker, TICKET_JOB_MAX_ATTEMPTS } from '../../src/modules/ticket-order/ticket-order-job.worker.js';
import { systemHealthService } from '../../src/modules/system-health/system-health.service.js';
import { cleanupTicketSalesFixtures } from './helpers.js';
import { buyAndPay, checkout, fakePaystack, latestReference, orderStatus, payOnly, prisma, sellingEvent, sendWebhook, type Selling } from './orders-helpers.js';

// â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
//  THE TICKET ORDER QUEUE (EG-80, Round 2, fix 4)
//
//  A payment's confirmation writes the tickets and a job, and Paystack is
//  answered: the PDF and the email are the queue's, retried, and counted in
//  the super admin's system health. The buyer sees their tickets at once and
//  the PDF once it is READY, on the order page and on their guest page.
// â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€

vi.setConfig({ testTimeout: 60_000 });

beforeEach(() => {
  installFirebaseMock();
  clearSentEmails();
});

afterEach(async () => {
  vi.restoreAllMocks();
  acceptAllEmails();
  await cleanupTicketSalesFixtures();
});

const run = (s: Selling, minutes = 0) => ticketOrderJobWorker.runOnce({ now: () => new Date(Date.now() + minutes * 60_000), eventIds: [s.ev.eventId] });
const buy = async (s: Selling, quantity = 1, buyer?: Record<string, unknown>) => {
  const res = await checkout(s, [{ ticketTypeId: s.general, quantity }], buyer ? { buyer } : {});
  expect(res.status).toBe(201);
  const orderId = res.body.data.orderId as string;
  return { orderId, token: res.body.data.orderToken as string, reference: await latestReference(orderId) };
};
const jobOf = (orderId: string) => prisma.ticketOrderJob.findFirstOrThrow({ where: { orderId } });
const orderPdf = (token: string) => request(app).post('/api/ticket-orders/tickets-pdf').send({ token }).buffer().parse(bytes);
const guestPdf = (token: string, orderId: string) => request(app).post('/api/rsvp/tickets-pdf').send({ token, orderId }).buffer().parse(bytes);
const bytes = (res: request.Response, done: (err: Error | null, body: Buffer) => void) => {
  const parts: Buffer[] = [];
  (res as unknown as NodeJS.ReadableStream).on('data', (c: Buffer) => parts.push(c)).on('end', () => done(null, Buffer.concat(parts)));
};
const json = (res: { body: unknown }) => JSON.parse((res.body as Buffer).toString()) as { code?: string };
const inviteTokenOf = async (orderId: string) => {
  const { guestId } = await prisma.ticketOrder.findUniqueOrThrow({ where: { id: orderId } });
  return (await prisma.invite.findFirstOrThrow({ where: { guestId: guestId! } })).token;
};

describe('Paystack is answered before the slow work', () => {
  it('with the worker running and the PDF and Resend stuck, the webhook still answers, and the tickets are there', async () => {
    const s = await sellingEvent();
    const o = await buy(s, 2);
    let letGo: () => void;
    const stuck = new Promise<void>((resolve) => (letGo = resolve));
    const real = ticketOrderEmails.prepareConfirmation;
    const prepare = vi.spyOn(ticketOrderEmails, 'prepareConfirmation').mockImplementation(async (id) => {
      await stuck;
      return real(id);
    });
    const stop = startTicketOrderJobWorker();
    try {
      const answered = await Promise.race([
        sendWebhook('charge.success', fakePaystack.pay(o.reference)).then((r) => r.status),
        new Promise((resolve) => setTimeout(() => resolve('waited for the email'), 8000)),
      ]);
      expect(answered).toBe(200);
      const view = (await orderStatus(o.token)).body.data;
      expect(view).toMatchObject({ status: 'PAID', ticketsPdf: 'PREPARING' });
      expect(view.tickets).toHaveLength(2);
      expect(sentEmails()).toEqual([]);
      // The confirmation woke the worker: no wait for its next round.
      await vi.waitFor(() => expect(prepare).toHaveBeenCalledWith(o.orderId), { timeout: 4500 });
      letGo!();
      await vi.waitFor(async () => expect((await jobOf(o.orderId)).status).toBe('SENT'), { timeout: 10_000, interval: 100 });
      expect(sentEmails()).toHaveLength(1);
    } finally {
      letGo!();
      stop();
    }
  });
});

describe('the PDF', () => {
  it('preparing, then ready, on the order page and the guest page', async () => {
    const s = await sellingEvent();
    const o = await buy(s, 2);
    await payOnly(o.reference);
    const invite = await inviteTokenOf(o.orderId);
    const portal = async () => (await request(app).get(`/api/rsvp/validate/${invite}`)).body.data;

    const early = await orderPdf(o.token);
    expect([early.status, json(early).code]).toEqual([409, 'TICKET_ORDER_PDF_PREPARING']);
    const earlyGuest = await guestPdf(invite, o.orderId);
    expect([earlyGuest.status, json(earlyGuest).code]).toEqual([409, 'TICKET_ORDER_PDF_PREPARING']);
    expect(JSON.stringify(await portal())).toContain('"ticketsPdf":"PREPARING"');

    await run(s);
    expect((await orderStatus(o.token)).body.data.ticketsPdf).toBe('READY');
    expect(JSON.stringify(await portal())).toContain('"ticketsPdf":"READY"');
    for (const res of [await orderPdf(o.token), await guestPdf(invite, o.orderId)]) {
      expect(res.status).toBe(200);
      expect(res.headers['content-type']).toBe('application/pdf');
      expect(res.headers['cache-control']).toBe('no-store');
      expect(await pdfPagesOf(res.body as Buffer)).toHaveLength(2);
    }
  });

  it('ready even when the email canâ€™t be sent', async () => {
    const s = await sellingEvent();
    const o = await buy(s);
    await payOnly(o.reference);
    mockResendSend.mockResolvedValueOnce({ data: null, error: { message: 'down', name: 'application_error', statusCode: 500 } });
    expect(await run(s)).toMatchObject({ sent: 0, retried: 1 });
    expect((await orderPdf(o.token)).status).toBe(200);
  });

  it('never a cancelled ticket, never another guestâ€™s order', async () => {
    const s = await sellingEvent();
    const { orderId, token, tickets } = await buyAndPay(s, [{ ticketTypeId: s.general, quantity: 2 }]);
    const other = await buyAndPay(s, [{ ticketTypeId: s.general, quantity: 1 }]);
    const invite = await inviteTokenOf(orderId);
    expect((await guestPdf(invite, other.orderId)).status).toBe(404);
    expect((await guestPdf('not-a-token', orderId)).status).toBe(404);
    expect((await orderPdf('not-a-token')).status).toBe(404);

    await prisma.issuedTicket.update({ where: { id: tickets[0]!.id }, data: { status: 'CANCELLED' } });
    const pages = await pdfPagesOf((await orderPdf(token)).body as Buffer);
    expect(pages).toHaveLength(1);
    const text = pages.flatMap((p) => p.text).join(' ');
    expect(text).toContain(tickets[1]!.number);
    expect(text).not.toContain(tickets[0]!.number);
    await prisma.issuedTicket.update({ where: { id: tickets[1]!.id }, data: { status: 'CANCELLED' } });
    const none = await orderPdf(token);
    expect(none.status).toBe(409);
    expect((await orderStatus(token)).body.data.ticketsPdf).toBeNull();
  });
});

describe('retries', () => {
  it('a passing failure: again after a growing wait, under the same key; given up after the last attempt, and shown in system health', async () => {
    const s = await sellingEvent();
    const o = await buy(s);
    await payOnly(o.reference);
    const failedBefore = (await systemHealthService.getHealth()).ticketSales!.emails.failed;
    mockResendSend.mockResolvedValue({ data: null, error: { message: 'slow down', name: 'rate_limit_exceeded', statusCode: 429 } });
    expect(await run(s)).toMatchObject({ retried: 1 });
    expect((await systemHealthService.getHealth()).ticketSales!.emails.retrying).toBeGreaterThanOrEqual(1);
    const wait = (await jobOf(o.orderId)).nextAttemptAt.getTime() - Date.now();
    expect(wait).toBeGreaterThan(20_000);
    expect(wait).toBeLessThanOrEqual(30_000);
    for (let i = 2; i < TICKET_JOB_MAX_ATTEMPTS; i++) expect(await run(s, i * 120)).toMatchObject({ retried: 1, failed: 0 });
    expect(await run(s, TICKET_JOB_MAX_ATTEMPTS * 120)).toMatchObject({ retried: 0, failed: 1 });
    expect(await jobOf(o.orderId)).toMatchObject({ status: 'FAILED', attempts: TICKET_JOB_MAX_ATTEMPTS, lastError: expect.stringContaining('slow down') });
    expect((await systemHealthService.getHealth()).ticketSales!.emails.failed).toBe(failedBefore + 1);
    const keys = mockResendSend.mock.calls.map((c) => JSON.stringify(c[1]));
    expect(keys).toHaveLength(TICKET_JOB_MAX_ATTEMPTS);
    expect(new Set(keys).size).toBe(1);
    expect(keys[0]).toContain(`ticket-order/${o.orderId}`);
  });

  it('an address refused for good isnâ€™t tried again', async () => {
    const s = await sellingEvent();
    const email = 'nobody@test.invalid';
    const o = await buy(s, 1, { name: 'Thandi Nkosi', email });
    await payOnly(o.reference);
    failEmailsTo([email], 'invalid address');
    expect(await run(s)).toMatchObject({ failed: 1, retried: 0 });
    expect(await run(s, 300)).toEqual({ sent: 0, retried: 0, failed: 0, skipped: 0 });
  });

  it('two servers at once send it once, and a job whose server died is taken over', async () => {
    const s = await sellingEvent();
    const o = await buy(s);
    await payOnly(o.reference);
    const now = new Date();
    const taken = await ticketOrderJobRepository.claimDue(now, new Date(now.getTime() + 300_000), 10, [s.ev.eventId]);
    expect(taken).toHaveLength(1);
    expect(await run(s)).toMatchObject({ sent: 0 }); // another holds it
    const both = await Promise.all([run(s, 6), run(s, 6)]); // it never finished
    expect(both.reduce((n, r) => n + r.sent, 0)).toBe(1);
    expect(sentEmails()).toHaveLength(1);
    // The dead one coming back changes nothing.
    await ticketOrderJobRepository.finish(taken[0]!, 'FAILED', now, 'late');
    expect((await jobOf(o.orderId)).status).toBe('SENT');
  });
});
