import { randomUUID } from 'crypto';
import { readFileSync } from 'fs';
import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, vi } from 'vitest';
import request from 'supertest';
import { type MessageCreditType } from '@prisma/client';
import app from '../../src/app.js';
import { createTenant, createActor, createEventWithDay, deleteTenantsDeep, headersFor, installFirebaseMock, prisma, type Actor } from '../helpers/team.js';
import { createCustomTier, onCustomTier, deleteCustomTierFixtures, TRIAL_VALUES } from '../custom-tiers/custom-tier-fixtures.js';
import { sentEmails, clearSentEmails, acceptAllEmails } from '../helpers/sent-emails.js';
import { fakeSms } from '../helpers/fake-sms.js';
import { fakePaystack } from '../helpers/fake-paystack.js';
import { sendWebhook, sentWebhookKeys } from '../helpers/paystack-webhook.js';
import { saveTierConfigs, writeTierConfig } from '../helpers/tier-config.js';
import { guestRepository } from '../../src/modules/guest/guest.repository.js';
import { messageCreditService } from '../../src/modules/message-credit/message-credit.service.js';
import { resolveCreditPeriod, addCalendarMonths } from '../../src/modules/subscription-tier-config/credit-period.util.js';
import { priceCreditOrder, parseCreditOrder, DEFAULT_CREDIT_PRICES } from '../../src/modules/credit-purchase/credit-pricing.util.js';
import { paymentAlertRecipient } from '../../src/modules/payment-alert/payment-alert.service.js';
import { expectSafeToRepeat } from '../payments/safe-to-repeat.js';

// ─────────────────────────────────────────
//  Ticket 14, Round 7: BUYING EXTRA CREDITS (Part E)
//
//  - the prices: each line, the SMS volume price at 999 and 1,000, every
//    minimum and the R20 purchase minimum, and "after this purchase";
//  - the backend prices from the settings: a price in the body is ignored;
//  - a charge.success webhook grants once, sent twice or redelivered;
//  - bought credits are used after the plan's and survive a plan change,
//    oldest first, each ledger row naming its lot;
//  - a bought round or announcement covers up to its own guest count;
//  - a refund or lost chargeback removes only what is unused;
//  - who can buy; the price settings and their audit;
//  - maxGuestsPerEvent gone from every response;
//  - yearly plans refill monthly.
//
//  Each organisation is on its own custom tier, so the shared standard tier
//  rows are only touched (and put back) by the maxGuestsPerEvent tests.
// ─────────────────────────────────────────

const tenantIds: string[] = [];
const customTierIds: string[] = [];

type TierValues = { [K in keyof typeof TRIAL_VALUES]?: number | boolean | null };
type TierOverrides = Parameters<typeof createCustomTier>[0];

interface Org {
  tenantId: string;
  admin: Actor;
  tierId: string;
}

// Everything unlimited unless given: SMS on, no seat limit.
const org = async (values: TierValues = {}): Promise<Org> => {
  const tenant = await createTenant();
  tenantIds.push(tenant.id);
  const admin = await createActor('TENANT_ADMIN', tenant.id);
  await prisma.tenant.update({ where: { id: tenant.id }, data: { creatorUserId: admin.id } });
  const tier = await createCustomTier({
    smsEnabled: true, maxSmsPerMonth: null, emailCredits: null, maxSeats: null, reminderRoundsPerPeriod: null, announcementsPerPeriod: null, ...values,
  } as TierOverrides);
  customTierIds.push(tier.id);
  await onCustomTier(tenant.id, tier.id);
  return { tenantId: tenant.id, admin, tierId: tier.id };
};

// An invitation event with `emails` email guests. `delivered`: invited two
// days ago and not replied (they can be reminded and announced to).
const eventFor = async (o: Org, opts: { emails: number; delivered?: boolean }) => {
  const { event, day } = await createEventWithDay(o.tenantId, o.admin.id);
  const guests: { guestId: string; inviteId: string }[] = [];
  for (let i = 0; i < opts.emails; i++) {
    const { guest, invite } = await guestRepository.createWithInvite(event.id, o.admin.id, {
      firstName: 'Guest', surname: `${i}`, email: `r7-${randomUUID()}@test.invalid`, phoneNumber: null, eventDayIds: [day.id], plusOnesAllowed: 0,
    });
    guests.push({ guestId: guest.id, inviteId: invite.id });
  }
  if (opts.delivered) await prisma.invite.updateMany({ where: { eventId: event.id }, data: { deliveredAt: new Date(Date.now() - 2 * 24 * 3600_000) } });
  return { eventId: event.id, guests };
};

const send = (o: Org, eventId: string, guestIds: string[]) =>
  request(app).post(`/api/events/${eventId}/invites/send`).set(headersFor(o.admin)).send({ guestIds });
const remind = (o: Org, eventId: string, guestIds?: string[]) =>
  request(app).post(`/api/events/${eventId}/invites/remind`).set(headersFor(o.admin)).send(guestIds ? { guestIds } : {});
const remindQuote = (o: Org, eventId: string) =>
  request(app).post(`/api/events/${eventId}/invites/credit-quote`).set(headersFor(o.admin)).send({ action: 'REMIND' });
const announce = (o: Org, eventId: string) =>
  request(app).post(`/api/events/${eventId}/announcements`).set(headersFor(o.admin)).send({ subject: 'Buses', body: 'Buses leave at 18:00', audience: 'EVERYONE' });
const announceQuote = (o: Org, eventId: string) =>
  request(app).post(`/api/events/${eventId}/announcements/credit-quote`).set(headersFor(o.admin)).send({ audience: 'EVERYONE' });

const quote = (actor: Actor, body: object) => request(app).post('/api/credits/purchase/quote').set(headersFor(actor)).send(body);
const startPurchase = (actor: Actor, body: object) => request(app).post('/api/credits/purchase').set(headersFor(actor)).send(body);
const balance = (actor: Actor) => request(app).get('/api/credits').set(headersFor(actor));

// Buys through the real checkout, then Paystack's charge.success webhook.
const buy = async (o: Org, body: object, actor: Actor = o.admin) => {
  const res = await startPurchase(actor, body);
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  const purchase = await prisma.creditPurchase.findUniqueOrThrow({ where: { id: res.body.data.purchaseId } });
  const data = fakePaystack.pay(purchase.paymentRef!);
  const hook = await sendWebhook('charge.success', data);
  expect(hook.status).toBe(200);
  return { purchase, data, reference: purchase.paymentRef! };
};

// Bought lots written directly (a PAID purchase and its lots, as the
// confirmation writes them), for guest counts below the line minimums.
const grantLots = async (o: Org, lots: { creditType: MessageCreditType; quantity: number; guestCap?: number; createdAt?: Date }[]) => {
  const purchase = await prisma.creditPurchase.create({
    data: { tenantId: o.tenantId, amountCents: 0, lines: [], status: 'PAID', confirmedAt: new Date(), paymentRef: `cred_test_${randomUUID()}` },
  });
  const ids: string[] = [];
  for (const lot of lots) {
    const row = await prisma.messageCreditLot.create({
      data: { tenantId: o.tenantId, purchaseId: purchase.id, creditType: lot.creditType, quantity: lot.quantity, guestCap: lot.guestCap ?? null, ...(lot.createdAt && { createdAt: lot.createdAt }) },
    });
    ids.push(row.id);
  }
  return ids;
};

const usesOf = (tenantId: string) => prisma.messageCreditUse.findMany({ where: { tenantId }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] });
const lotsOf = (tenantId: string) => prisma.messageCreditLot.findMany({ where: { tenantId }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] });
const initializeCalls = () => fakePaystack.callsTo('POST', '/transaction/initialize');

beforeAll(async () => {
  acceptAllEmails();
  // The defaults (Part E's numbers): nothing saved.
  await prisma.creditPriceSettings.deleteMany({});
});

beforeEach(() => {
  installFirebaseMock();
  clearSentEmails();
  fakeSms.reset();
});

afterEach(() => {
  acceptAllEmails();
  vi.unstubAllEnvs();
});

afterAll(async () => {
  await prisma.creditPriceSettings.deleteMany({});
  const events = await prisma.event.findMany({ where: { tenantId: { in: tenantIds } }, select: { id: true } });
  const eventIds = events.map((e) => e.id);
  await prisma.announcementDelivery.deleteMany({ where: { announcement: { eventId: { in: eventIds } } } });
  await prisma.announcement.deleteMany({ where: { eventId: { in: eventIds } } });
  await prisma.inviteReminderLog.deleteMany({ where: { tenantId: { in: tenantIds } } });
  await prisma.paymentLedgerEntry.deleteMany({ where: { tenantId: { in: tenantIds } } });
  await prisma.paymentMismatch.deleteMany({ where: { tenantId: { in: tenantIds } } });
  await prisma.paystackWebhookEvent.deleteMany({ where: { dedupeKey: { in: sentWebhookKeys } } });
  await deleteCustomTierFixtures({ tenantIds, customTierIds });
  await deleteTenantsDeep(tenantIds);
}, 180_000);

// ─────────────────────────────────────────

describe('the migration', () => {
  it('is additive: enum values, a nullable column, new tables, indexes and keys; no data written', () => {
    const sql = readFileSync('prisma/migrations/20261216213000_ticket_14_round_7_bought_credits/migration.sql', 'utf8');
    const statements = sql.split('\n').filter((l) => l.trim() && !l.trim().startsWith('--'));
    for (const line of statements) expect(line).not.toMatch(/^\s*(DROP|DELETE|UPDATE|TRUNCATE|INSERT)\b|\b(DROP|RENAME|ALTER COLUMN)\b/i);
    for (const line of statements.filter((l) => /^ALTER TABLE/.test(l))) expect(line).toMatch(/ADD (COLUMN\s+"lotId" TEXT;|CONSTRAINT)/);
    for (const line of statements.filter((l) => /^ALTER TYPE/.test(l))) expect(line).toMatch(/^ALTER TYPE "LedgerEntryType" ADD VALUE 'CREDIT_PURCHASE_/);
  });
});

describe('prices (from the settings; defaults are Part E\'s numbers)', () => {
  const price = (body: object) => priceCreditOrder(parseCreditOrder(body), DEFAULT_CREDIT_PRICES);

  it('each line: SMS R1.50, email R0.20, a round R0.10 per guest, a pack of 5 R0.05 per guest per announcement', () => {
    const order = price({ sms: 100, email: 100, reminderRounds: { quantity: 2, guests: 150 }, announcementPacks: { quantity: 1, guests: 100 } });
    expect(order.lines).toEqual([
      expect.objectContaining({ type: 'SMS', quantity: 100, credits: 100, unitCents: 150, volumePrice: false, totalCents: 15_000 }),
      expect.objectContaining({ type: 'EMAIL', quantity: 100, credits: 100, unitCents: 20, totalCents: 2_000 }),
      expect.objectContaining({ type: 'REMINDER_ROUND', quantity: 2, guests: 150, credits: 2, unitCents: 1_500, totalCents: 3_000 }),
      expect.objectContaining({ type: 'ANNOUNCEMENT_PACK', creditType: 'ANNOUNCEMENT', quantity: 1, guests: 100, credits: 5, unitCents: 2_500, totalCents: 2_500 }),
    ]);
    expect(order.totalCents).toBe(22_500);
    expect(order.ok).toBe(true);
  });

  it('the SMS volume price: 999 at R1.50 each, 1,000 at R1.00 each (every SMS in the order)', () => {
    expect(price({ sms: 999 }).lines[0]).toMatchObject({ unitCents: 150, volumePrice: false, totalCents: 149_850 });
    expect(price({ sms: 1000 }).lines[0]).toMatchObject({ unitCents: 100, volumePrice: true, totalCents: 100_000 });
  });

  it('every minimum: 25 SMS, 50 emails, R10 of rounds, R15 of packs, R20 for the purchase', () => {
    const problemTypes = (body: object) => price(body).problems.filter((p) => p.code === 'LINE_BELOW_MINIMUM').map((p) => p.type);
    // Each line just under, then exactly at, its minimum (with enough else to pass R20).
    const filler = { email: 100 };
    expect(problemTypes({ ...filler, sms: 24 })).toEqual(['SMS']);
    expect(problemTypes({ ...filler, sms: 25 })).toEqual([]);
    expect(problemTypes({ sms: 100, email: 49 })).toEqual(['EMAIL']);
    expect(problemTypes({ sms: 100, email: 50 })).toEqual([]);
    expect(problemTypes({ ...filler, reminderRounds: { quantity: 1, guests: 99 } })).toEqual(['REMINDER_ROUND']);
    expect(problemTypes({ ...filler, reminderRounds: { quantity: 1, guests: 100 } })).toEqual([]);
    expect(problemTypes({ ...filler, announcementPacks: { quantity: 1, guests: 59 } })).toEqual(['ANNOUNCEMENT_PACK']);
    expect(problemTypes({ ...filler, announcementPacks: { quantity: 1, guests: 60 } })).toEqual([]);

    // The purchase: R19.80 is under R20, R20.00 is not.
    const under = price({ email: 99 });
    expect(under.totalCents).toBe(1_980);
    expect(under.problems).toEqual([expect.objectContaining({ code: 'ORDER_BELOW_MINIMUM', type: null })]);
    expect(under.ok).toBe(false);
    expect(price({ email: 100 }).ok).toBe(true);
    // Lines that each meet their own minimum can still fall short together:
    // 50 emails (R10) alone.
    expect(price({ email: 50 }).problems.map((p) => p.code)).toEqual(['ORDER_BELOW_MINIMUM']);
  });

  it('a malformed order is 422 CREDIT_ORDER_INVALID; nothing ordered too', async () => {
    const o = await org();
    for (const body of [{}, { email: 1.5 }, { sms: -1 }, { reminderRounds: { quantity: 2 } }, { announcementPacks: { quantity: 1, guests: 0 } }, { email: '100' }]) {
      const res = await quote(o.admin, body);
      expect(res.status, JSON.stringify(body)).toBe(422);
      expect(res.body.code).toBe('CREDIT_ORDER_INVALID');
    }
  });

  it('the quote: each line, the total, any minimum not met, and what the organisation would have after', async () => {
    const o = await org({ emailCredits: 10, reminderRoundsPerPeriod: 1 });
    const res = await quote(o.admin, { email: 100, sms: 24, reminderRounds: { quantity: 1, guests: 200 } });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const q = res.body.data;
    expect(q.lines.map((l: { type: string }) => l.type)).toEqual(['SMS', 'EMAIL', 'REMINDER_ROUND']);
    expect(q.totalCents).toBe(24 * 150 + 100 * 20 + 2_000);
    expect(q.ok).toBe(false);
    expect(q.problems).toEqual([expect.objectContaining({ code: 'LINE_BELOW_MINIMUM', type: 'SMS', message: 'Buy at least 25 SMS credits.' })]);
    expect(q.after.email).toEqual({ adding: 100, guests: null, unlimited: false, boughtNow: 0, boughtAfter: 100, availableNow: 10, availableAfter: 110 });
    // Round 9: SMS bought is held (processing) until fulfilled, never usable at once.
    expect(q.after.sms).toMatchObject({ adding: 24, unlimited: true, availableNow: null, availableAfter: null, boughtAfter: 0, processingNow: 0, processingAfter: 24 });
    expect(q.after.reminderRounds).toEqual({ adding: 1, guests: 200, unlimited: false, boughtNow: 0, boughtAfter: 1, availableNow: 1, availableAfter: 2 });
    expect(q.after.announcements).toMatchObject({ adding: 0, guests: null });
  });
});

describe('the purchase', () => {
  it('the backend prices it again: a price in the body is ignored, Paystack is asked for the settings\' total', async () => {
    const o = await org();
    const res = await startPurchase(o.admin, { email: 100, totalCents: 1, amountCents: 1, unitCents: 1, lines: [{ type: 'EMAIL', totalCents: 1 }] });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.data).toMatchObject({ reused: false, amountCents: 2_000 });
    const purchase = await prisma.creditPurchase.findUniqueOrThrow({ where: { id: res.body.data.purchaseId } });
    expect(purchase).toMatchObject({ amountCents: 2_000, status: 'PENDING', createdById: o.admin.id });
    const call = initializeCalls().find((c) => c.body?.['reference'] === purchase.paymentRef);
    expect(call?.body?.['amount']).toBe(2_000);
    const initiated = await prisma.paymentLedgerEntry.findFirstOrThrow({ where: { relatedId: purchase.id, type: 'CREDIT_PURCHASE_INITIATED' } });
    expect(initiated.amountCents).toBe(2_000);
  });

  it('a minimum not met is refused before anything is saved or Paystack is called', async () => {
    const o = await org();
    const before = initializeCalls().length;
    const res = await startPurchase(o.admin, { email: 50 });
    expect(res.status).toBe(422);
    expect(res.body.code).toBe('CREDIT_ORDER_BELOW_MINIMUM');
    expect(res.body.details.problems).toEqual([expect.objectContaining({ code: 'ORDER_BELOW_MINIMUM' })]);
    expect(await prisma.creditPurchase.count({ where: { tenantId: o.tenantId } })).toBe(0);
    expect(initializeCalls().length).toBe(before);
  });

  it('the webhook grants once: sent twice, and redelivered with other bytes, one lot and one success row', async () => {
    const o = await org({ emailCredits: 0 });
    const res = await startPurchase(o.admin, { email: 100, sms: 30 });
    const purchase = await prisma.creditPurchase.findUniqueOrThrow({ where: { id: res.body.data.purchaseId } });
    const data = fakePaystack.pay(purchase.paymentRef!);

    expect((await sendWebhook('charge.success', data)).body.outcome).toBe('processed');
    expect((await sendWebhook('charge.success', data)).body.outcome).toBe('duplicate');
    // A redelivery whose bytes differ: a new dedupe key, handled again, and
    // still granted once (the purchase is already PAID).
    expect((await sendWebhook('charge.success', { ...data, redelivered: true })).status).toBe(200);

    expect(await prisma.creditPurchase.findUniqueOrThrow({ where: { id: purchase.id } })).toMatchObject({ status: 'PAID' });
    const lots = await lotsOf(o.tenantId);
    expect(lots.map((l) => `${l.creditType}:${l.quantity}:${l.guestCap}`).sort()).toEqual(['EMAIL:100:null', 'SMS:30:null']);
    expect(await prisma.paymentLedgerEntry.count({ where: { relatedId: purchase.id, type: 'CREDIT_PURCHASE_SUCCEEDED' } })).toBe(1);
    const b = (await balance(o.admin)).body.data;
    expect(b.email).toMatchObject({ bought: 100, available: 100 });
    // Round 7b: bought SMS waits for its fulfilment request (processing).
    expect(b.sms).toMatchObject({ bought: 0, processing: 30 });

    // Billing history shows it.
    const history = await request(app).get('/api/billing-history').set(headersFor(o.admin));
    expect(history.status).toBe(200);
    const rows = JSON.stringify(history.body.data);
    expect(rows).toContain('Credits purchased: 30 SMS, 100 emails');
    expect(history.body.data).toEqual(
      expect.arrayContaining([expect.objectContaining({ kind: 'CHARGE', product: 'CREDITS', outcome: 'SUCCESS' })])
    );
  });

  it('a payment for the wrong amount grants nothing (UNDER_REVIEW)', async () => {
    const o = await org();
    const res = await startPurchase(o.admin, { email: 100 });
    const purchase = await prisma.creditPurchase.findUniqueOrThrow({ where: { id: res.body.data.purchaseId } });
    await sendWebhook('charge.success', fakePaystack.pay(purchase.paymentRef!, { amount: 100 }));
    expect(await prisma.creditPurchase.findUniqueOrThrow({ where: { id: purchase.id } })).toMatchObject({ status: 'UNDER_REVIEW' });
    expect(await lotsOf(o.tenantId)).toEqual([]);
  });

  it('one checkout at a time: the same order reuses its link, another is 409 PAYMENT_ALREADY_PENDING', async () => {
    const o = await org();
    const first = await startPurchase(o.admin, { email: 100 });
    const again = await startPurchase(o.admin, { email: 100 });
    expect(again.body.data).toMatchObject({ reused: true, purchaseId: first.body.data.purchaseId, authorizationUrl: first.body.data.authorizationUrl });
    const other = await startPurchase(o.admin, { email: 200 });
    expect(other.status).toBe(409);
    expect(other.body.code).toBe('PAYMENT_ALREADY_PENDING');
    expect(other.body.details.pending).toMatchObject({ product: 'CREDITS', purchaseId: first.body.data.purchaseId, amountCents: 2_000 });
  });

  it('is safe to repeat (EG-80)', async () => {
    const o = await org();
    await expectSafeToRepeat({
      start: () => startPurchase(o.admin, { email: 100 }),
      idOf: (data) => data['purchaseId']!,
      count: () => prisma.creditPurchase.count({ where: { tenantId: o.tenantId } }),
      change: (id, data) => prisma.creditPurchase.update({ where: { id }, data }),
    });
  });

  it('the callback page\'s reconcile confirms a paid checkout once; another organisation\'s is 404', async () => {
    const o = await org();
    const res = await startPurchase(o.admin, { email: 100 });
    const purchase = await prisma.creditPurchase.findUniqueOrThrow({ where: { id: res.body.data.purchaseId } });
    fakePaystack.pay(purchase.paymentRef!);
    const reconcile = (actor: Actor) => request(app).post(`/api/credits/purchase/${purchase.id}/reconcile`).set(headersFor(actor));

    const other = await org();
    expect((await reconcile(other.admin)).status).toBe(404);
    expect((await reconcile(o.admin)).body.data).toEqual({ status: 'PAID' });
    expect((await reconcile(o.admin)).body.data).toEqual({ status: 'PAID' });
    expect(await lotsOf(o.tenantId)).toHaveLength(1);
  });
});

describe('using bought credits', () => {
  it('after the plan\'s: the plan\'s first, then bought, each bought row naming its lot', async () => {
    const o = await org({ emailCredits: 2 });
    await buy(o, { email: 100 });
    const [lot] = await lotsOf(o.tenantId);
    const ev = await eventFor(o, { emails: 3 });
    expect((await send(o, ev.eventId, ev.guests.map((g) => g.guestId))).status).toBe(200);
    const uses = await usesOf(o.tenantId);
    expect(uses.map((u) => [u.pool, u.lotId])).toEqual([['PLAN', null], ['PLAN', null], ['BOUGHT', lot!.id]]);
    expect((await balance(o.admin)).body.data.email).toMatchObject({ planRemaining: 0, bought: 99, available: 99 });
  });

  it('survive a plan change: moved to a plan with no email credits, the bought ones are still there and used', async () => {
    const o = await org({ emailCredits: 5 });
    await buy(o, { email: 100 });
    const poorer = await createCustomTier({ smsEnabled: true, emailCredits: 0, maxSeats: null } as TierOverrides);
    customTierIds.push(poorer.id);
    await onCustomTier(o.tenantId, poorer.id);

    expect((await balance(o.admin)).body.data.email).toMatchObject({ planAllowance: 0, bought: 100, available: 100 });
    const ev = await eventFor(o, { emails: 2 });
    expect((await send(o, ev.eventId, ev.guests.map((g) => g.guestId))).status).toBe(200);
    expect((await usesOf(o.tenantId)).map((u) => u.pool)).toEqual(['BOUGHT', 'BOUGHT']);
    expect((await balance(o.admin)).body.data.email.bought).toBe(98);
  });

  it('oldest lot first', async () => {
    const o = await org({ emailCredits: 0 });
    const [older, newer] = await grantLots(o, [
      { creditType: 'EMAIL', quantity: 1, createdAt: new Date(Date.now() - 60_000) },
      { creditType: 'EMAIL', quantity: 5 },
    ]);
    const ev = await eventFor(o, { emails: 3 });
    expect((await send(o, ev.eventId, ev.guests.map((g) => g.guestId))).status).toBe(200);
    expect((await usesOf(o.tenantId)).map((u) => u.lotId)).toEqual([older, newer, newer]);
  });
});

describe('a bought round or announcement covers up to its own guest count', () => {
  it('a round for 2 guests can\'t be used on a reminder to 3: refused with how many more guests; on 2 it is used', async () => {
    const o = await org({ reminderRoundsPerPeriod: 0 });
    const [lot] = await grantLots(o, [{ creditType: 'REMINDER_ROUND', quantity: 1, guestCap: 2 }]);
    const ev = await eventFor(o, { emails: 3, delivered: true });

    const q = await remindQuote(o, ev.eventId);
    expect(q.body.data).toMatchObject({ fits: false, reminderRound: { needed: 1, available: 0, missing: 1 } });

    const res = await remind(o, ev.eventId);
    expect(res.status).toBe(403);
    expect(res.body.code).toBe('CREDITS_INSUFFICIENT');
    expect(res.body.details.shortages).toEqual([
      expect.objectContaining({ type: 'REMINDER_ROUND', needed: 1, available: 0, missing: 1, guests: { reach: 3, largestBought: 2, moreNeeded: 1 } }),
    ]);
    expect(res.body.message).toContain('cover up to 2 guests, so 1 more guests are needed');
    expect(q.body.data.refusal.shortages).toEqual(res.body.details.shortages);
    expect(await prisma.emailSend.count({ where: { eventId: ev.eventId } })).toBe(0);

    const two = await remind(o, ev.eventId, ev.guests.slice(0, 2).map((g) => g.guestId));
    expect(two.status, JSON.stringify(two.body)).toBe(200);
    const round = (await usesOf(o.tenantId)).filter((u) => u.creditType === 'REMINDER_ROUND');
    expect(round.map((u) => [u.pool, u.lotId])).toEqual([['BOUGHT', lot]]);
  });

  it('the smallest round that covers the reminder is used, keeping larger ones for larger sends', async () => {
    const o = await org({ reminderRoundsPerPeriod: 0 });
    const [big, small] = await grantLots(o, [
      { creditType: 'REMINDER_ROUND', quantity: 1, guestCap: 50 },
      { creditType: 'REMINDER_ROUND', quantity: 1, guestCap: 5 },
    ]);
    const ev = await eventFor(o, { emails: 3, delivered: true });
    expect((await remind(o, ev.eventId)).status).toBe(200);
    expect((await usesOf(o.tenantId)).filter((u) => u.creditType === 'REMINDER_ROUND').map((u) => u.lotId)).toEqual([small]);
    expect((await balance(o.admin)).body.data.reminderRounds).toMatchObject({ bought: 1, boughtByGuests: [{ guests: 50, remaining: 1 }] });
    expect(big).toBeTruthy();
  });

  it('an announcement pack for 2 guests: refused on 3 recipients with how many more, used on 2', async () => {
    const o = await org({ announcementsPerPeriod: 0 });
    const [lot] = await grantLots(o, [{ creditType: 'ANNOUNCEMENT', quantity: 5, guestCap: 2 }]);
    const three = await eventFor(o, { emails: 3, delivered: true });

    const q = await announceQuote(o, three.eventId);
    expect(q.body.data).toMatchObject({ recipientCount: 3, fits: false, announcement: { available: 0 } });
    const res = await announce(o, three.eventId);
    expect(res.status).toBe(403);
    expect(res.body.details.shortages[0]).toMatchObject({ type: 'ANNOUNCEMENT', guests: { reach: 3, largestBought: 2, moreNeeded: 1 } });
    expect(await prisma.announcement.count({ where: { eventId: three.eventId } })).toBe(0);

    const two = await eventFor(o, { emails: 2, delivered: true });
    expect((await announceQuote(o, two.eventId)).body.data).toMatchObject({ fits: true, announcement: { available: 5 } });
    expect((await announce(o, two.eventId)).status).toBe(201);
    expect((await usesOf(o.tenantId)).map((u) => [u.creditType, u.pool, u.lotId])).toEqual([['ANNOUNCEMENT', 'BOUGHT', lot]]);
    expect((await balance(o.admin)).body.data.announcements).toMatchObject({ bought: 4, boughtByGuests: [{ guests: 2, remaining: 4 }] });
  });

  it('a bought round for enough guests, through the real purchase', async () => {
    const o = await org({ reminderRoundsPerPeriod: 0 });
    await buy(o, { reminderRounds: { quantity: 2, guests: 100 } });
    expect(await lotsOf(o.tenantId)).toEqual([expect.objectContaining({ creditType: 'REMINDER_ROUND', quantity: 2, guestCap: 100 })]);
    const ev = await eventFor(o, { emails: 3, delivered: true });
    expect((await remind(o, ev.eventId)).status).toBe(200);
    expect((await balance(o.admin)).body.data.reminderRounds).toMatchObject({ bought: 1, boughtByGuests: [{ guests: 100, remaining: 1 }] });
  });
});

describe('a refund or a lost chargeback removes only what is unused', () => {
  it('a full refund: the purchase\'s unused credits removed, the used ones recorded (never negative), a later purchase untouched', async () => {
    const o = await org({ emailCredits: 0 });
    const a = await buy(o, { email: 100 });
    const ev = await eventFor(o, { emails: 3 });
    expect((await send(o, ev.eventId, ev.guests.map((g) => g.guestId))).status).toBe(200);
    await buy(o, { email: 100 });
    clearSentEmails();

    const refund = { id: `rf_${randomUUID()}`, transaction_reference: a.reference, amount: 2_000, currency: 'ZAR' };
    expect((await sendWebhook('refund.processed', refund)).status).toBe(200);
    // The same refund again changes nothing.
    await sendWebhook('refund.processed', { ...refund, redelivered: true });

    const [lotA, lotB] = await lotsOf(o.tenantId);
    expect(lotA).toMatchObject({ purchaseId: a.purchase.id, removedQuantity: 97, usedAtRemoval: 3 });
    expect(lotA!.removedAt).not.toBeNull();
    expect(lotB).toMatchObject({ removedAt: null });
    expect(await prisma.creditPurchase.findUniqueOrThrow({ where: { id: a.purchase.id } })).toMatchObject({ status: 'REFUNDED' });
    expect((await balance(o.admin)).body.data.email).toMatchObject({ bought: 100, available: 100 });
    // The used credits stay used: their rows are untouched.
    expect((await usesOf(o.tenantId)).map((u) => u.lotId)).toEqual([lotA!.id, lotA!.id, lotA!.id]);

    const issued = await prisma.paymentLedgerEntry.findMany({ where: { relatedId: a.purchase.id, type: 'REFUND_ISSUED' } });
    expect(issued).toHaveLength(1);
    expect(issued[0]!.payload).toMatchObject({ effect: 'CREDITS_REMOVED', removed: { EMAIL: 97 }, alreadyUsed: { EMAIL: 3 } });
    expect(sentEmails().filter((e) => e.to === paymentAlertRecipient() && e.subject.endsWith('Refunded credits had already been used'))).toHaveLength(1);

    // A lost chargeback on the refunded purchase takes nothing back again.
    clearSentEmails();
    await sendWebhook('charge.dispute.resolve', {
      id: `dsp_${randomUUID()}`, refund_amount: 2_000, currency: 'ZAR', resolution: 'merchant-accepted',
      transaction: { id: a.data['id'], reference: a.reference },
    });
    expect(await prisma.creditPurchase.findUniqueOrThrow({ where: { id: a.purchase.id } })).toMatchObject({ status: 'REFUNDED' });
    expect((await lotsOf(o.tenantId))[0]).toMatchObject({ removedQuantity: 97, usedAtRemoval: 3 });
    expect(sentEmails().filter((e) => e.subject.endsWith('Refunded credits had already been used'))).toHaveLength(0);

    // The next send uses the purchase that wasn't refunded.
    const ev2 = await eventFor(o, { emails: 1 });
    expect((await send(o, ev2.eventId, ev2.guests.map((g) => g.guestId))).status).toBe(200);
    expect((await usesOf(o.tenantId)).at(-1)!.lotId).toBe(lotB!.id);
  });

  it('nothing used: all of it removed, no alert; a partial refund removes nothing', async () => {
    const o = await org({ emailCredits: 0 });
    const a = await buy(o, { email: 200 });
    await sendWebhook('refund.processed', { id: `rf_${randomUUID()}`, transaction_reference: a.reference, amount: 1_000, currency: 'ZAR' });
    expect((await lotsOf(o.tenantId))[0]).toMatchObject({ removedAt: null });

    clearSentEmails();
    await sendWebhook('refund.processed', { id: `rf_${randomUUID()}`, transaction_reference: a.reference, amount: 4_000, currency: 'ZAR' });
    expect((await lotsOf(o.tenantId))[0]).toMatchObject({ removedQuantity: 200, usedAtRemoval: 0 });
    expect((await balance(o.admin)).body.data.email.bought).toBe(0);
    expect(sentEmails().filter((e) => e.subject.endsWith('Refunded credits had already been used'))).toHaveLength(0);
  });

  it('a lost chargeback: REVERSED, the unused rounds removed', async () => {
    const o = await org({ reminderRoundsPerPeriod: 0 });
    const a = await buy(o, { reminderRounds: { quantity: 2, guests: 100 } });
    const ev = await eventFor(o, { emails: 2, delivered: true });
    expect((await remind(o, ev.eventId)).status).toBe(200);
    await sendWebhook('charge.dispute.resolve', {
      id: `dsp_${randomUUID()}`, refund_amount: 2_000, currency: 'ZAR', resolution: 'merchant-accepted',
      transaction: { id: a.data['id'], reference: a.reference },
    });
    expect(await prisma.creditPurchase.findUniqueOrThrow({ where: { id: a.purchase.id } })).toMatchObject({ status: 'REVERSED' });
    expect((await lotsOf(o.tenantId))[0]).toMatchObject({ removedQuantity: 1, usedAtRemoval: 1 });
    expect((await balance(o.admin)).body.data.reminderRounds.bought).toBe(0);
  });
});

describe('who can buy', () => {
  it('tenant admins and the creator buy; event admins read the balance but can\'t buy; a super admin has no organisation', async () => {
    const o = await org();
    const eventAdmin = await createActor('EVENT_ADMIN', o.tenantId);
    expect((await balance(eventAdmin)).status).toBe(200);
    for (const res of [await quote(eventAdmin, { email: 100 }), await startPurchase(eventAdmin, { email: 100 })]) {
      expect(res.status).toBe(403);
      expect(res.body.code).toBe('CREDITS_PURCHASE_FORBIDDEN');
    }
    const reconcile = await request(app).post(`/api/credits/purchase/nope/reconcile`).set(headersFor(eventAdmin));
    expect(reconcile.status).toBe(403);

    // The creator, whatever their role now (a super admin demoted them).
    const creator = await createActor('EVENT_ADMIN', o.tenantId);
    await prisma.tenant.update({ where: { id: o.tenantId }, data: { creatorUserId: creator.id } });
    expect((await quote(creator, { email: 100 })).status).toBe(200);
    expect((await startPurchase(creator, { email: 100 })).status).toBe(200);

    const otherAdmin = await createActor('TENANT_ADMIN', o.tenantId);
    expect((await quote(otherAdmin, { email: 100 })).status).toBe(200);

    const superAdmin = await createActor('SUPER_ADMIN', null);
    expect((await quote(superAdmin, { email: 100 })).status).toBe(400);
  });

  it('a vendor can\'t buy either', async () => {
    const o = await org();
    const vendor = await createActor('EVENT_VENDOR', o.tenantId);
    expect((await startPurchase(vendor, { email: 100 })).status).toBe(403);
  });
});

describe('the price settings', () => {
  it('public, cached, the defaults until saved; only a super admin changes them, audited; purchases use them', async () => {
    const pub = await request(app).get('/api/config/credit-prices');
    expect(pub.status).toBe(200);
    expect(pub.headers['cache-control']).toBe('public, max-age=300');
    expect(pub.body.data).toEqual({ currency: 'ZAR', ...DEFAULT_CREDIT_PRICES, announcementPackSize: 5, updatedAt: null });

    const o = await org();
    expect((await request(app).put('/api/admin/credit-prices').set(headersFor(o.admin)).send({ smsUnitCents: 1 })).status).toBe(404);

    const superAdmin = await createActor('SUPER_ADMIN', null);
    const put = (body: object) => request(app).put('/api/admin/credit-prices').set(headersFor(superAdmin)).send(body);
    const audits = () => prisma.adminAuditEntry.findMany({ where: { actorUserId: superAdmin.id, action: 'CREDIT_PRICES_CHANGED' } });
    try {
      for (const bad of [{ smsUnitCents: -1 }, { emailUnitCents: 1.5 }, { smsMinQuantity: 0 }, { orderMinCents: '2000' }]) {
        const res = await put(bad);
        expect(res.status, JSON.stringify(bad)).toBe(422);
        expect(res.body.code).toBe('CREDIT_PRICES_INVALID');
      }
      expect(await prisma.creditPriceSettings.count()).toBe(0);

      const res = await put({ smsUnitCents: 160, smsMinQuantity: 30, emailUnitCents: 20 });
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      expect(res.body.data).toMatchObject({ smsUnitCents: 160, smsMinQuantity: 30, emailUnitCents: 20 });
      const [entry, ...more] = await audits();
      expect(more).toHaveLength(0);
      expect(entry).toMatchObject({ tenantId: null });
      expect(entry!.details).toEqual({ changed: ['smsUnitCents', 'smsMinQuantity'], before: { smsUnitCents: 150, smsMinQuantity: 25 }, after: { smsUnitCents: 160, smsMinQuantity: 30 } });

      // The same values again: nothing changed, nothing audited.
      await put({ smsUnitCents: 160 });
      expect(await audits()).toHaveLength(1);

      expect((await request(app).get('/api/config/credit-prices')).body.data).toMatchObject({ smsUnitCents: 160, smsMinQuantity: 30 });
      expect((await quote(o.admin, { sms: 29 })).body.data.problems[0]).toMatchObject({ type: 'SMS', message: 'Buy at least 30 SMS credits.' });
      const bought = await startPurchase(o.admin, { sms: 30 });
      expect(bought.body.data.amountCents).toBe(4_800);
    } finally {
      await prisma.creditPriceSettings.deleteMany({});
    }
  });
});

describe('maxGuestsPerEvent is gone from the API', () => {
  it('tier settings: never returned, and ignored when sent', async () => {
    const restore = await saveTierConfigs(['ELEVATE']);
    const superAdmin = await createActor('SUPER_ADMIN', null);
    try {
      await writeTierConfig('ELEVATE');
      await prisma.subscriptionTierConfig.update({ where: { tier: 'ELEVATE' }, data: { maxGuestsPerEvent: 321 } });
      const list = await request(app).get('/api/subscription-tiers').set(headersFor(superAdmin));
      expect(list.status).toBe(200);
      expect(JSON.stringify(list.body)).not.toContain('maxGuestsPerEvent');
      const one = await request(app).get('/api/subscription-tiers/ELEVATE').set(headersFor(superAdmin));
      expect(Object.keys(one.body.data)).not.toContain('maxGuestsPerEvent');

      const put = await request(app).put('/api/subscription-tiers/ELEVATE').set(headersFor(superAdmin)).send({ maxGuestsPerEvent: 7, maxEvents: null });
      expect(put.status, JSON.stringify(put.body)).toBe(200);
      expect(Object.keys(put.body.data)).not.toContain('maxGuestsPerEvent');
      expect((await prisma.subscriptionTierConfig.findUniqueOrThrow({ where: { tier: 'ELEVATE' } })).maxGuestsPerEvent).toBe(321);
      // An editor that leaves it out keeps working.
      expect((await request(app).put('/api/subscription-tiers/ELEVATE').set(headersFor(superAdmin)).send({ maxEvents: null })).status).toBe(200);
    } finally {
      await restore();
    }
  });

  it('custom tiers: never returned, and ignored when sent', async () => {
    const superAdmin = await createActor('SUPER_ADMIN', null);
    const created = await request(app)
      .post('/api/admin/custom-tiers')
      .set(headersFor(superAdmin))
      .send({ name: `R7 ${randomUUID().slice(0, 8)}`, maxGuestsPerEvent: 9, maxEvents: 3 });
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    customTierIds.push(created.body.data.id);
    expect(Object.keys(created.body.data)).not.toContain('maxGuestsPerEvent');
    expect((await prisma.customTier.findUniqueOrThrow({ where: { id: created.body.data.id } })).maxGuestsPerEvent).toBeNull();

    const updated = await request(app).put(`/api/admin/custom-tiers/${created.body.data.id}`).set(headersFor(superAdmin)).send({ maxGuestsPerEvent: 9 });
    expect(updated.status, JSON.stringify(updated.body)).toBe(200);
    expect((await prisma.customTier.findUniqueOrThrow({ where: { id: created.body.data.id } })).maxGuestsPerEvent).toBeNull();
    for (const path of ['/api/admin/custom-tiers', `/api/admin/custom-tiers/${created.body.data.id}`]) {
      const res = await request(app).get(path).set(headersFor(superAdmin));
      expect(res.status).toBe(200);
      expect(JSON.stringify(res.body)).not.toContain('maxGuestsPerEvent');
    }
  });

  it('/api/config/plans, the Event Pass settings, /api/tenants/me and an event\'s plan', async () => {
    const plans = await request(app).get('/api/config/plans');
    expect(JSON.stringify(plans.body)).not.toContain('maxGuestsPerEvent');

    const superAdmin = await createActor('SUPER_ADMIN', null);
    const passes = await request(app).get('/api/admin/event-pass-tiers').set(headersFor(superAdmin));
    expect(passes.status).toBe(200);
    expect(JSON.stringify(passes.body)).not.toMatch(/maxGuestsPerEvent|guestCap/);

    const o = await org();
    const me = await request(app).get('/api/tenants/me').set(headersFor(o.admin));
    expect(me.status).toBe(200);
    expect(JSON.stringify(me.body)).not.toContain('maxGuestsPerEvent');

    const ev = await eventFor(o, { emails: 0 });
    const detail = await request(app).get(`/api/events/${ev.eventId}`).set(headersFor(o.admin));
    expect(detail.status).toBe(200);
    expect(JSON.stringify(detail.body)).not.toContain('maxGuestsPerEvent');
  });
});

describe('yearly plans refill monthly', () => {
  it('an annual plan\'s credits refill every month from the anchor, never once a year', async () => {
    const anchor = new Date('2027-01-31T08:00:00Z');
    const tenant = await createTenant();
    tenantIds.push(tenant.id);
    const annual = await prisma.tenant.update({
      where: { id: tenant.id },
      data: {
        subscriptionTier: 'ELEVATE',
        subscriptionPeriod: 'ANNUAL',
        subscriptionStatus: 'ACTIVE',
        subscriptionCurrentPeriodEnd: new Date('2028-01-31T08:00:00Z'),
        creditPeriodAnchorAt: anchor,
      },
    });

    const starts = new Set<string>();
    for (let month = 0; month < 12; month++) {
      const at = new Date(addCalendarMonths(anchor, month).getTime() + 3 * 24 * 3600_000);
      const period = resolveCreditPeriod(annual, at);
      expect(period.start).toEqual(addCalendarMonths(anchor, month));
      expect(period.end).toEqual(addCalendarMonths(anchor, month + 1));
      starts.add(period.start.toISOString());
    }
    expect(starts.size).toBe(12);

    // Through the balance: a plan credit used in one month doesn't count in the next.
    const jan = new Date('2027-02-10T08:00:00Z');
    const feb = new Date('2027-03-10T08:00:00Z');
    await prisma.messageCreditUse.create({
      data: { tenantId: annual.id, channel: 'EMAIL', creditType: 'EMAIL', pool: 'PLAN', reason: 'INVITATION', quantity: 4, periodStart: resolveCreditPeriod(annual, jan).start },
    });
    const first = await messageCreditService.getBalance(annual.id, jan);
    const second = await messageCreditService.getBalance(annual.id, feb);
    expect(first.email.planUsed).toBe(4);
    expect(second.email.planUsed).toBe(0);
    expect(new Date(first.nextRefillAt)).toEqual(new Date(second.periodStart));
    expect(new Date(second.periodStart)).toEqual(new Date('2027-02-28T08:00:00Z'));
  });
});
