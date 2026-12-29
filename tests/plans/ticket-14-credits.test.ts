import { randomUUID } from 'crypto';
import crypto from 'crypto';
import { readFileSync, readdirSync, statSync } from 'fs';
import { join } from 'path';
import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, vi } from 'vitest';
import request from 'supertest';
import { type Prisma } from '@prisma/client';
import app from '../../src/app.js';
import { createTenant, createActor, createEventWithDay, deleteTenantsDeep, headersFor, installFirebaseMock, prisma, type Actor } from '../helpers/team.js';
import { createCustomTier, onCustomTier, deleteCustomTierFixtures, TRIAL_VALUES } from '../custom-tiers/custom-tier-fixtures.js';
import { createPublicEvent, cleanupPublicEventFixtures, register, freshEmail } from '../public-events/helpers.js';
import { sentEmails, clearSentEmails, failEmailsTo, acceptAllEmails } from '../helpers/sent-emails.js';
import { fakeSms } from '../helpers/fake-sms.js';
import { guestRepository } from '../../src/modules/guest/guest.repository.js';
import { emailSendWorker } from '../../src/modules/email-send/email-send.worker.js';
import { messageCreditService } from '../../src/modules/message-credit/message-credit.service.js';
import { resolveCreditPeriod, creditPeriodFrom, addCalendarMonths } from '../../src/modules/subscription-tier-config/credit-period.util.js';
import { REGISTERED_NO_EMAIL_MESSAGE } from '../../src/modules/event-public/event-public.service.js';

// ─────────────────────────────────────────
//  Ticket 14, Round 5: INVITATION CREDITS (message-credit.service.ts)
//
//  - every send path uses one credit of its channel (bulk send, resend,
//    public registration, registering again, approval); team invitations,
//    the cancellation and declined emails use none, reminders and
//    announcements use no email credits (their own allowances since Round 6:
//    ticket-14-reminders-announcements.test.ts), and no account or ticket
//    path reaches the credit service at all;
//  - plan credits first, then bought; the existing SMS top-up (Event Pass
//    bundles) counts as bought SMS once its pass has ended, and an event
//    with an active pass still texts from its own bundle;
//  - plan credits refill on the period date, with no carry-over;
//  - empty is unlimited (usage recorded), 0 is none (the upgrade refusal);
//  - a batch that doesn't fit sends nothing;
//  - concurrent sends never overspend (and a send waits for the lock);
//  - a provider rejection (or a message dropped before it went) gives the
//    credit back; an unconfirmed text and a later failed report don't;
//  - adding guests is never blocked;
//  - GET /api/credits and POST .../invites/credit-quote.
//
//  Each organisation is on its own custom tier, so the shared standard tier
//  rows are never touched.
// ─────────────────────────────────────────

const tenantIds: string[] = [];
const customTierIds: string[] = [];
const publicTenantIds: string[] = [];

type TierValues = { [K in keyof typeof TRIAL_VALUES]?: number | boolean | null };
type TierOverrides = Parameters<typeof createCustomTier>[0];

interface Org {
  tenantId: string;
  admin: Actor;
  tierId: string;
}

const org = async (values: TierValues = {}): Promise<Org> => {
  const tenant = await createTenant();
  tenantIds.push(tenant.id);
  const admin = await createActor('TENANT_ADMIN', tenant.id);
  await prisma.tenant.update({ where: { id: tenant.id }, data: { creatorUserId: admin.id } });
  const tier = await createCustomTier({ smsEnabled: true, maxSmsPerMonth: null, emailCredits: null, maxSeats: null, ...values } as TierOverrides);
  customTierIds.push(tier.id);
  await onCustomTier(tenant.id, tier.id);
  return { tenantId: tenant.id, admin, tierId: tier.id };
};

let phoneCounter = 0;
const nextMobile = () => {
  phoneCounter += 1;
  return `+278255${String(60000 + phoneCounter).padStart(5, '0')}`;
};

// An invitation event with `emails` email guests and `phones` mobile guests.
const eventFor = async (o: Org, opts: { emails?: number; phones?: number; landlines?: number; dayDate?: Date } = {}) => {
  const { event, day } = await createEventWithDay(o.tenantId, o.admin.id);
  if (opts.dayDate) await prisma.eventDay.update({ where: { id: day.id }, data: { date: opts.dayDate } });
  const guests: { guestId: string; inviteId: string; email: string | null; phone: string | null }[] = [];
  const add = async (email: string | null, phone: string | null) => {
    const { guest, invite } = await guestRepository.createWithInvite(event.id, o.admin.id, {
      firstName: 'Guest', surname: `${guests.length}`, email, phoneNumber: phone, eventDayIds: [day.id], plusOnesAllowed: 0,
    });
    guests.push({ guestId: guest.id, inviteId: invite.id, email, phone });
  };
  for (let i = 0; i < (opts.emails ?? 0); i++) await add(`credit-${randomUUID()}@test.invalid`, null);
  for (let i = 0; i < (opts.phones ?? 0); i++) await add(null, nextMobile());
  for (let i = 0; i < (opts.landlines ?? 0); i++) await add(null, `+272155${String(50000 + i).padStart(5, '0')}`);
  return { eventId: event.id, dayId: day.id, guests };
};

const send = (o: Org, eventId: string, guestIds: string[]) =>
  request(app).post(`/api/events/${eventId}/invites/send`).set(headersFor(o.admin)).send({ guestIds });
const resend = (o: Org, eventId: string, inviteId: string) =>
  request(app).post(`/api/events/${eventId}/invites/${inviteId}/resend`).set(headersFor(o.admin));
const quote = (o: Org, eventId: string, body: object) =>
  request(app).post(`/api/events/${eventId}/invites/credit-quote`).set(headersFor(o.admin)).send(body);
const run = (eventId: string) => emailSendWorker.runOnce({ eventId });

const usesOf = (tenantId: string) => prisma.messageCreditUse.findMany({ where: { tenantId }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] });
const sum = (rows: { quantity: number }[]) => rows.reduce((n, r) => n + r.quantity, 0);
const periodStartOf = async (tenantId: string) => resolveCreditPeriod(await prisma.tenant.findUniqueOrThrow({ where: { id: tenantId } })).start;

// An Event Pass SMS bundle (the existing top-up), PAID, on an event of the
// organisation. `passEnded`: the event's last day was long ago, so its pass
// has ended (30 days after it).
const bundleEvent = async (o: Org, smsCount: number, { passEnded }: { passEnded: boolean }) => {
  const ev = await eventFor(o, passEnded ? { dayDate: new Date('2025-01-01') } : {});
  await prisma.eventPass.create({ data: { eventId: ev.eventId, tenantId: o.tenantId, passTier: 'STANDARD' } });
  await prisma.eventSmsBundlePurchase.create({
    data: { eventId: ev.eventId, tenantId: o.tenantId, smsCount, amountPaidCents: smsCount * 222, status: 'PAID', confirmedAt: new Date() },
  });
  return ev;
};

const expectNothingQueued = async (eventId: string) => {
  expect(await prisma.emailSend.count({ where: { eventId } })).toBe(0);
  expect(await prisma.emailSendItem.count({ where: { eventId } })).toBe(0);
  expect(await prisma.eventEmailClaim.count({ where: { eventId } })).toBe(0);
};

// Holds a transaction open with `lock` taken while `during` runs.
const whileHolding = async (lock: (tx: Prisma.TransactionClient) => Promise<unknown>, during: () => Promise<void>) => {
  let release!: () => void;
  const released = new Promise<void>((r) => (release = r));
  let held!: () => void;
  const isHeld = new Promise<void>((r) => (held = r));
  const holder = prisma.$transaction(async (tx) => {
    await lock(tx);
    held();
    await released;
  }, { timeout: 30_000 });
  await isHeld;
  try {
    await during();
  } finally {
    release();
    await holder;
  }
};
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

beforeAll(() => {
  acceptAllEmails();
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
  const all = [...tenantIds, ...publicTenantIds];
  const events = await prisma.event.findMany({ where: { tenantId: { in: all } }, select: { id: true } });
  const eventIds = events.map((e) => e.id);
  await prisma.smsSendLog.deleteMany({ where: { tenantId: { in: all } } });
  await prisma.inviteReminderLog.deleteMany({ where: { tenantId: { in: all } } });
  await prisma.announcementDelivery.deleteMany({ where: { announcement: { eventId: { in: eventIds } } } });
  await prisma.announcement.deleteMany({ where: { eventId: { in: eventIds } } });
  await prisma.eventSmsBundlePurchase.deleteMany({ where: { tenantId: { in: all } } });
  await deleteCustomTierFixtures({ tenantIds: all, customTierIds });
  await deleteTenantsDeep(tenantIds);
  await cleanupPublicEventFixtures();
}, 180_000);

// A public event (registration) on its own custom tier.
const publicOrg = async (values: TierValues = {}, event: Record<string, unknown> = {}) => {
  const ev = await createPublicEvent({ event });
  publicTenantIds.push(ev.tenantId);
  const tier = await createCustomTier({ emailCredits: null, maxSeats: null, ...values } as TierOverrides);
  customTierIds.push(tier.id);
  await onCustomTier(ev.tenantId, tier.id);
  return ev;
};

// ─────────────────────────────────────────

describe('the migration', () => {
  it('is additive: new types, tables, indexes and keys only', () => {
    const sql = readFileSync('prisma/migrations/20261216093000_ticket_14_round_5_credits/migration.sql', 'utf8');
    const statements = sql.split('\n').filter((l) => l.trim() && !l.trim().startsWith('--'));
    for (const line of statements) expect(line).not.toMatch(/^\s*(DROP|DELETE|UPDATE|TRUNCATE|INSERT)\b|\b(DROP|RENAME|ALTER COLUMN)\b/i);
    for (const line of statements.filter((l) => /^(ALTER TABLE)/.test(l))) {
      expect(line).toMatch(/^ALTER TABLE "MessageCredit(Use|Shortfall)" ADD CONSTRAINT/);
    }
  });
});

describe('every send path uses one credit', () => {
  it('a bulk send: one INVITATION credit per email and text queued, on the plan, with the guest, invite, message and period', async () => {
    const o = await org();
    const ev = await eventFor(o, { emails: 2, phones: 1 });
    const res = await send(o, ev.eventId, ev.guests.map((g) => g.guestId));
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.data).toMatchObject({ queued: 3, failed: 0 });

    const items = await prisma.emailSendItem.findMany({ where: { eventId: ev.eventId } });
    const uses = await usesOf(o.tenantId);
    expect(uses).toHaveLength(3);
    const periodStart = await periodStartOf(o.tenantId);
    for (const g of ev.guests) {
      const item = items.find((i) => i.inviteId === g.inviteId)!;
      expect(uses.find((u) => u.inviteId === g.inviteId)).toMatchObject({
        tenantId: o.tenantId, eventId: ev.eventId, guestId: g.guestId, emailSendItemId: item.id,
        channel: g.email ? 'EMAIL' : 'SMS', pool: 'PLAN', reason: 'INVITATION', quantity: 1, refundOfId: null, periodStart,
      });
    }

    // Sent: nothing more, nothing back.
    expect(await run(ev.eventId)).toMatchObject({ sent: 3 });
    expect(sum(await usesOf(o.tenantId))).toBe(3);
  }, 60_000);

  it('a resend: one RESEND credit when it is queued; none when it is not (already sent minutes ago)', async () => {
    const o = await org();
    const ev = await eventFor(o, { emails: 1 });
    const [g] = ev.guests;
    expect((await send(o, ev.eventId, [g!.guestId])).status).toBe(200);
    await run(ev.eventId);

    const recently = await resend(o, ev.eventId, g!.inviteId);
    expect(recently.body.data.status).toBe('RECENTLY_SENT');
    expect(await usesOf(o.tenantId)).toHaveLength(1);

    await prisma.emailSendItem.updateMany({ where: { eventId: ev.eventId }, data: { sentAt: new Date(Date.now() - 60 * 60_000) } });
    const again = await resend(o, ev.eventId, g!.inviteId);
    expect(again.body.data.status).toBe('QUEUED');
    const uses = await usesOf(o.tenantId);
    expect(uses.map((u) => u.reason)).toEqual(['INVITATION', 'RESEND']);
    expect(uses[1]).toMatchObject({ channel: 'EMAIL', pool: 'PLAN', quantity: 1, guestId: g!.guestId, inviteId: g!.inviteId });
  }, 60_000);

  it('public registration: registering, registering again and an approval each use one REGISTRATION credit', async () => {
    const ev = await publicOrg();
    const email = freshEmail();
    expect((await register(ev.shareToken, { email })).status).toBe(201);
    expect((await register(ev.shareToken, { email })).status).toBe(201);
    let uses = await usesOf(ev.tenantId);
    expect(uses).toHaveLength(2);
    const guest = await prisma.guest.findFirstOrThrow({ where: { eventId: ev.eventId, email } });
    for (const use of uses) expect(use).toMatchObject({ reason: 'REGISTRATION', channel: 'EMAIL', pool: 'PLAN', quantity: 1, guestId: guest.id, eventId: ev.eventId });
    expect(sentEmails().filter((m) => m.to === email)).toHaveLength(2);

    // Auto-approve off: nothing on registering, one on approval.
    await prisma.event.update({ where: { id: ev.eventId }, data: { registrationAutoApprove: false } });
    const pendingEmail = freshEmail();
    expect((await register(ev.shareToken, { email: pendingEmail })).status).toBe(201);
    expect(await usesOf(ev.tenantId)).toHaveLength(2);
    const pending = await prisma.guest.findFirstOrThrow({ where: { eventId: ev.eventId, email: pendingEmail } });
    const approved = await request(app).post(`/api/events/${ev.eventId}/registrations/${pending.id}/approve`).set(headersFor(ev.organiser));
    expect(approved.status, JSON.stringify(approved.body)).toBe(200);
    expect(approved.body.data).toMatchObject({ emailSent: true });
    uses = await usesOf(ev.tenantId);
    expect(uses).toHaveLength(3);
    expect(uses[2]).toMatchObject({ reason: 'REGISTRATION', guestId: pending.id });
  }, 60_000);

  it('no email credit: team invitations, reminders, announcements, the cancellation and declined-registration emails (credits at 0)', async () => {
    const o = await org({ emailCredits: 0 });
    const ev = await eventFor(o, { emails: 2 });
    // Invited before (as if sent), so they can be reminded.
    await prisma.invite.updateMany({ where: { eventId: ev.eventId }, data: { deliveredAt: new Date(Date.now() - 2 * 24 * 3600_000) } });

    const team = await request(app).post('/api/users/invites').set(headersFor(o.admin)).send({ email: `t14r5-${randomUUID()}@test.invalid`, role: 'EVENT_ADMIN' });
    expect(team.status, JSON.stringify(team.body)).toBe(201);
    const reminded = await request(app).post(`/api/events/${ev.eventId}/invites/remind`).set(headersFor(o.admin)).send({});
    expect(reminded.status, JSON.stringify(reminded.body)).toBe(200);
    await run(ev.eventId);
    const announced = await request(app).post(`/api/events/${ev.eventId}/announcements`).set(headersFor(o.admin)).send({ subject: 'Buses', body: 'Buses leave at 18:00', audience: 'EVERYONE' });
    expect(announced.status, JSON.stringify(announced.body)).toBe(201);
    const cancelled = await request(app).post(`/api/events/${ev.eventId}/cancel`).set(headersFor(o.admin));
    expect(cancelled.status, JSON.stringify(cancelled.body)).toBe(200);

    const pub = await publicOrg({ emailCredits: 0 }, { registrationAutoApprove: false });
    const regEmail = freshEmail();
    expect((await register(pub.shareToken, { email: regEmail })).status).toBe(201);
    const registrant = await prisma.guest.findFirstOrThrow({ where: { eventId: pub.eventId, email: regEmail } });
    const declined = await request(app).post(`/api/events/${pub.eventId}/registrations/${registrant.id}/decline`).set(headersFor(pub.organiser));
    expect(declined.status, JSON.stringify(declined.body)).toBe(200);
    expect(declined.body.data.emailSent).toBe(true);

    expect(sentEmails().length).toBeGreaterThan(0);
    // Round 6: the reminder used its round and the announcement its own
    // allowance (both unlimited here); nothing else was recorded.
    const uses = await prisma.messageCreditUse.findMany({ where: { tenantId: { in: [o.tenantId, pub.tenantId] } } });
    expect(uses.map((u) => u.creditType).sort()).toEqual(['ANNOUNCEMENT', 'REMINDER_ROUND']);
    expect(await prisma.messageCreditShortfall.count({ where: { tenantId: { in: [o.tenantId, pub.tenantId] } } })).toBe(0);
  }, 90_000);

  it('no account, billing, ticket or other email path reaches the credit service', () => {
    // Only these files use it: the queue (charge on queueing, refund in the
    // worker), the invitation dispatch (registration emails, the quote),
    // the skipped registration emails (Round 5b) and its own routes. A sign-in code, password, team invitation, billing or
    // ticket email can't use a credit without appearing here.
    const files: string[] = [];
    const walk = (dir: string) => {
      for (const name of readdirSync(dir)) {
        const path = join(dir, name);
        if (statSync(path).isDirectory()) walk(path);
        else if (path.endsWith('.ts')) files.push(path.replace(/\\/g, '/'));
      }
    };
    walk('src');
    const users = files.filter((f) => !f.includes('/message-credit/') && /message-credit\/message-credit\.(service|repository)\.js/.test(readFileSync(f, 'utf8')));
    expect(users.sort()).toEqual([
      'src/modules/email-send/email-send.service.ts',
      'src/modules/email-send/email-send.worker.ts',
      'src/modules/invite/invite-dispatch.service.ts',
      // Round 5b: sending skipped registration emails.
      'src/modules/registration-email/registration-email.service.ts',
      // Round 6: announcements, and scheduled reminders (refused at
      // scheduling with none in the plan; the worker's round).
      'src/modules/announcement/announcement.service.ts',
      'src/modules/reminder-schedule/reminder-schedule.service.ts',
      'src/modules/reminder-schedule/reminder-schedule.worker.ts',
      // Round 7: bought credits (the quote's "after this purchase", and a
      // refund taking back what is unused).
      'src/modules/credit-purchase/credit-purchase.service.ts',
      // EG-87: the organisation's dashboard, which only reads what is left.
      'src/modules/dashboard/dashboard.service.ts',
    ].sort());
    const dashboard = readFileSync('src/modules/dashboard/dashboard.service.ts', 'utf8');
    expect([...dashboard.matchAll(/messageCreditService\.(\w+)/g)].map((m) => m[1])).toEqual(['getTypeBalances']);
  });
});

describe('plan credits first, then bought; the existing SMS top-up', () => {
  it("an ended pass's bundle is bought SMS: used after the plan's, then the send is refused", async () => {
    const o = await org({ maxSmsPerMonth: 1 });
    await bundleEvent(o, 2, { passEnded: true });
    let balance = await messageCreditService.getBalance(o.tenantId);
    expect(balance.sms).toMatchObject({ unlimited: false, planAllowance: 1, planUsed: 0, planRemaining: 1, bought: 2, available: 3 });
    expect(balance.sms.eventBundles).toEqual([]);

    const ev = await eventFor(o, { phones: 4 });
    // One text: from the plan, the bought left alone.
    expect((await send(o, ev.eventId, [ev.guests[0]!.guestId])).status).toBe(200);
    expect((await usesOf(o.tenantId)).map((u) => u.pool)).toEqual(['PLAN']);
    expect((await messageCreditService.getBalance(o.tenantId)).sms).toMatchObject({ planRemaining: 0, bought: 2, available: 2 });
    // Two more: the plan is spent, so from the bought.
    expect((await send(o, ev.eventId, ev.guests.slice(1, 3).map((g) => g.guestId))).status).toBe(200);
    const uses = await usesOf(o.tenantId);
    expect(uses.map((u) => u.pool)).toEqual(['PLAN', 'BOUGHT', 'BOUGHT']);
    expect(uses.every((u) => u.channel === 'SMS' && u.reason === 'INVITATION')).toBe(true);
    // Queued under the plan's accounting (QUOTA), never the bundle's own.
    expect((await prisma.emailSendItem.findMany({ where: { eventId: ev.eventId } })).every((i) => i.smsSource === 'QUOTA')).toBe(true);
    balance = await messageCreditService.getBalance(o.tenantId);
    expect(balance.sms).toMatchObject({ planUsed: 1, planRemaining: 0, bought: 0, available: 0 });

    const fourth = await send(o, ev.eventId, [ev.guests[3]!.guestId]);
    expect(fourth.status).toBe(403);
    expect(fourth.body.code).toBe('CREDITS_INSUFFICIENT');
    expect(fourth.body.details.shortages).toEqual([{ type: 'SMS', channel: 'SMS', needed: 1, available: 0, missing: 1, planAllowance: 1 }]);
  }, 60_000);

  it('an event with an active pass still texts from its own bundle, as before; the plan and bought credits are untouched', async () => {
    const o = await org({ maxSmsPerMonth: 0 });
    const ev = await bundleEvent(o, 2, { passEnded: false });
    let balance = await messageCreditService.getBalance(o.tenantId);
    expect(balance.sms).toMatchObject({ planAllowance: 0, bought: 0, available: 0 });
    expect(balance.sms.eventBundles).toEqual([{ eventId: ev.eventId, eventName: expect.any(String), remaining: 2 }]);

    const phones = await guestRepository.createWithInvite(ev.eventId, o.admin.id, {
      firstName: 'P', surname: '1', email: null, phoneNumber: nextMobile(), eventDayIds: [ev.dayId], plusOnesAllowed: 0,
    });
    const phones2 = await guestRepository.createWithInvite(ev.eventId, o.admin.id, {
      firstName: 'P', surname: '2', email: null, phoneNumber: nextMobile(), eventDayIds: [ev.dayId], plusOnesAllowed: 0,
    });
    const phones3 = await guestRepository.createWithInvite(ev.eventId, o.admin.id, {
      firstName: 'P', surname: '3', email: null, phoneNumber: nextMobile(), eventDayIds: [ev.dayId], plusOnesAllowed: 0,
    });
    const res = await send(o, ev.eventId, [phones.guest.id, phones2.guest.id]);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect((await prisma.emailSendItem.findMany({ where: { eventId: ev.eventId } })).every((i) => i.smsSource === 'BUNDLE')).toBe(true);
    expect(await usesOf(o.tenantId)).toEqual([]);
    await run(ev.eventId);
    expect((await prisma.smsSendLog.findMany({ where: { eventId: ev.eventId } })).every((l) => l.source === 'BUNDLE')).toBe(true);
    balance = await messageCreditService.getBalance(o.tenantId);
    expect(balance.sms.eventBundles[0]!.remaining).toBe(0);

    // The bundle is spent: the bundle's own refusal, as before.
    const third = await send(o, ev.eventId, [phones3.guest.id]);
    expect(third.status).toBe(403);
    expect(third.body.message).toMatch(/needs 1 SMS message\(s\) and this event has 0 left/);
  }, 60_000);
});

describe('plan credits refill on the period date, with no carry-over', () => {
  it('usage counts in its period; the next period starts again at the full allowance (never more)', async () => {
    const o = await org({ emailCredits: 5 });
    const anchor = new Date('2026-10-10T08:00:00.000Z');
    await prisma.tenant.update({ where: { id: o.tenantId }, data: { creditPeriodAnchorAt: anchor } });
    const now = new Date();
    const period = creditPeriodFrom(anchor, now);

    const ev = await eventFor(o, { emails: 2 });
    expect((await send(o, ev.eventId, ev.guests.map((g) => g.guestId))).status).toBe(200);

    const before = await messageCreditService.getBalance(o.tenantId, now);
    expect(before).toMatchObject({ periodStart: period.start.toISOString(), nextRefillAt: period.end.toISOString() });
    expect(before.email).toMatchObject({ planAllowance: 5, planUsed: 2, planRemaining: 3 });
    // The refill falls on the anchor's day of the month.
    expect(period.end.toISOString()).toBe(addCalendarMonths(anchor, Math.round((period.end.getTime() - anchor.getTime()) / (30.44 * 86400_000))).toISOString());

    // A millisecond before the refill: the same period.
    const lastMoment = await messageCreditService.getBalance(o.tenantId, new Date(period.end.getTime() - 1));
    expect(lastMoment.email).toMatchObject({ planUsed: 2, planRemaining: 3 });

    // The refill: 5 again, not 5 + the 3 left over.
    const after = await messageCreditService.getBalance(o.tenantId, period.end);
    expect(after).toMatchObject({ periodStart: period.end.toISOString(), nextRefillAt: addCalendarMonths(period.end, 1).toISOString() });
    expect(after.email).toMatchObject({ planAllowance: 5, planUsed: 0, planRemaining: 5, available: 5 });

    // Spending in the new period: 5 fit, the 6th doesn't.
    const reserve = (n: number) =>
      prisma.$transaction((tx) =>
        messageCreditService.reserve(tx, {
          tenantId: o.tenantId, eventId: ev.eventId, reason: 'INVITATION', now: period.end,
          charges: Array.from({ length: n }, () => ({ channel: 'EMAIL' as const, guestId: null, inviteId: null, emailSendItemId: null })),
        })
      );
    await expect(reserve(6)).rejects.toMatchObject({ code: 'CREDITS_INSUFFICIENT' });
    expect(await reserve(5)).toHaveLength(5);
    const nextPeriodRows = await prisma.messageCreditUse.findMany({ where: { tenantId: o.tenantId, periodStart: period.end } });
    expect(nextPeriodRows).toHaveLength(5);
    // The current period is unchanged by the next one's.
    expect((await messageCreditService.getBalance(o.tenantId, now)).email.planUsed).toBe(2);
  }, 60_000);
});

describe("credits are the organisation's: a granted event gets no extra", () => {
  it('an event granted a richer plan sends, quotes and is refused on the organisation\'s own numbers', async () => {
    const o = await org({ emailCredits: 1, maxSmsPerMonth: 1 });
    const richer = await createCustomTier({ smsEnabled: true, emailCredits: 100, maxSmsPerMonth: 100, maxSeats: null } as TierValues as TierOverrides);
    customTierIds.push(richer.id);
    const ev = await eventFor(o, { emails: 2, phones: 2 });
    await prisma.event.update({ where: { id: ev.eventId }, data: { grantedCustomTierId: richer.id } });
    const ids = ev.guests.map((g) => g.guestId);

    const q = await quote(o, ev.eventId, { action: 'SEND', guestIds: ids });
    expect(q.status, JSON.stringify(q.body)).toBe(200);
    expect(q.body.data).toMatchObject({
      email: { needed: 2, available: 1, missing: 1 },
      sms: { needed: 2, available: 1, missing: 1 },
      fits: false,
    });

    const res = await send(o, ev.eventId, ids);
    expect(res.status).toBe(403);
    expect(res.body.code).toBe('CREDITS_INSUFFICIENT');
    expect(res.body.details.shortages).toEqual([
      { type: 'EMAIL', channel: 'EMAIL', needed: 2, available: 1, missing: 1, planAllowance: 1 },
      { type: 'SMS', channel: 'SMS', needed: 2, available: 1, missing: 1, planAllowance: 1 },
    ]);
    await expectNothingQueued(ev.eventId);

    // One of each fits the organisation's 1 and 1.
    expect((await send(o, ev.eventId, [ev.guests[0]!.guestId, ev.guests[2]!.guestId])).status).toBe(200);
    expect((await messageCreditService.getBalance(o.tenantId)).email).toMatchObject({ planAllowance: 1, planRemaining: 0 });
  }, 60_000);
});

describe('unlimited and 0', () => {
  it('empty is unlimited: nothing refused, every use recorded on the plan', async () => {
    const o = await org({ emailCredits: null });
    const ev = await eventFor(o, { emails: 3 });
    expect((await send(o, ev.eventId, ev.guests.map((g) => g.guestId))).status).toBe(200);
    expect((await usesOf(o.tenantId)).map((u) => u.pool)).toEqual(['PLAN', 'PLAN', 'PLAN']);
    const balance = await messageCreditService.getBalance(o.tenantId);
    expect(balance.email).toEqual({ unlimited: true, planAllowance: null, planUsed: 3, planRemaining: null, bought: 0, available: null });
  }, 60_000);

  it('0 is none: the upgrade refusal (CREDITS_NOT_IN_PLAN), nothing queued or recorded', async () => {
    const o = await org({ emailCredits: 0 });
    const ev = await eventFor(o, { emails: 2 });
    const res = await send(o, ev.eventId, ev.guests.map((g) => g.guestId));
    expect(res.status).toBe(403);
    expect(res.body.code).toBe('CREDITS_NOT_IN_PLAN');
    const tier = await prisma.customTier.findUniqueOrThrow({ where: { id: o.tierId } });
    // A custom tier: its own name, never a plan to buy.
    expect(res.body.message).toBe(
      `Nothing was sent: this needs 2 email credit(s) (0 left, 2 missing), and no email credits are included on your ${tier.name} plan. Contact us at admin@e-velope.co.za if you need more.`
    );
    expect(res.body.details).toEqual({ shortages: [{ type: 'EMAIL', channel: 'EMAIL', needed: 2, available: 0, missing: 2, planAllowance: 0 }] });
    await expectNothingQueued(ev.eventId);
    expect(await usesOf(o.tenantId)).toEqual([]);
  }, 60_000);

  it('0 SMS in the plan with bought SMS: the bought are used; past them, the upgrade refusal', async () => {
    const o = await org({ maxSmsPerMonth: 0 });
    await bundleEvent(o, 1, { passEnded: true });
    const ev = await eventFor(o, { phones: 2 });
    expect((await send(o, ev.eventId, [ev.guests[0]!.guestId])).status).toBe(200);
    expect((await usesOf(o.tenantId)).map((u) => [u.channel, u.pool])).toEqual([['SMS', 'BOUGHT']]);
    const second = await send(o, ev.eventId, [ev.guests[1]!.guestId]);
    expect(second.status).toBe(403);
    expect(second.body.code).toBe('CREDITS_NOT_IN_PLAN');
  }, 60_000);
});

describe("a batch that doesn't fit sends nothing", () => {
  it('3 emails with 2 credits: refused whole, with needed, available and missing; 2 then go', async () => {
    const o = await org({ emailCredits: 2 });
    const ev = await eventFor(o, { emails: 3 });
    const res = await send(o, ev.eventId, ev.guests.map((g) => g.guestId));
    expect(res.status).toBe(403);
    expect(res.body.code).toBe('CREDITS_INSUFFICIENT');
    expect(res.body.details).toEqual({ shortages: [{ type: 'EMAIL', channel: 'EMAIL', needed: 3, available: 2, missing: 1, planAllowance: 2 }] });
    await expectNothingQueued(ev.eventId);
    expect(await usesOf(o.tenantId)).toEqual([]);
    expect(sentEmails()).toEqual([]);

    expect((await send(o, ev.eventId, ev.guests.slice(0, 2).map((g) => g.guestId))).status).toBe(200);
    expect(await usesOf(o.tenantId)).toHaveLength(2);
  }, 60_000);

  it('payments on, a standard-worded refusal says to buy more credits', async () => {
    const o = await org({ emailCredits: 1 });
    // Off the custom tier for the wording: a standard tier's message.
    await prisma.tenant.update({ where: { id: o.tenantId }, data: { customTierId: null, subscriptionTier: 'FREE' } });
    const restore = await prisma.subscriptionTierConfig.findUnique({ where: { tier: 'FREE' } });
    const spy = vi.spyOn((await import('../../src/modules/subscription-tier-config/subscription-tier-config.repository.js')).subscriptionTierConfigRepository, 'findByTier');
    spy.mockImplementation((async () => ({ ...(restore as NonNullable<typeof restore>), emailCredits: 1 })) as unknown as Parameters<typeof spy.mockImplementation>[0]);
    try {
      const ev = await eventFor(o, { emails: 2 });
      const res = await send(o, ev.eventId, ev.guests.map((g) => g.guestId));
      expect(res.status).toBe(403);
      expect(res.body.message).toBe(
        'Not enough credits, so nothing was sent: this needs 2 email credit(s) (1 left, 1 missing). Buy more credits, or send to fewer guests.'
      );
    } finally {
      spy.mockRestore();
    }
  }, 60_000);

  it('emails and texts together: the texts are short, so not even the emails are queued', async () => {
    const o = await org({ emailCredits: null, maxSmsPerMonth: 1 });
    const ev = await eventFor(o, { emails: 2, phones: 2 });
    const res = await send(o, ev.eventId, ev.guests.map((g) => g.guestId));
    expect(res.status).toBe(403);
    expect(res.body.details.shortages).toEqual([{ type: 'SMS', channel: 'SMS', needed: 2, available: 1, missing: 1, planAllowance: 1 }]);
    await expectNothingQueued(ev.eventId);
    expect(await usesOf(o.tenantId)).toEqual([]);
  }, 60_000);
});

describe('concurrent sends never overspend', () => {
  it('two sends on two events for the last 3 credits (2 each): one goes, one is refused', async () => {
    const o = await org({ emailCredits: 3 });
    const a = await eventFor(o, { emails: 2 });
    const b = await eventFor(o, { emails: 2 });
    const results = await Promise.all([
      send(o, a.eventId, a.guests.map((g) => g.guestId)),
      send(o, b.eventId, b.guests.map((g) => g.guestId)),
    ]);
    expect(results.map((r) => r.status).sort()).toEqual([200, 403]);
    expect(sum(await usesOf(o.tenantId))).toBe(2);
    expect(await prisma.emailSend.count({ where: { eventId: { in: [a.eventId, b.eventId] } } })).toBe(1);
  }, 60_000);

  it("a send waits for the organisation's credit lock, so it counts what another send just spent", async () => {
    const o = await org({ emailCredits: 1 });
    const ev = await eventFor(o, { emails: 1 });
    let settled = false;
    let pending!: Promise<request.Response>;
    await whileHolding(
      (tx) => tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`message-credits:${o.tenantId}`}, 0))`,
      async () => {
        pending = send(o, ev.eventId, [ev.guests[0]!.guestId]).then((r) => {
          settled = true;
          return r;
        });
        await pause(1500);
        expect(settled).toBe(false);
      }
    );
    expect((await pending).status).toBe(200);
  }, 60_000);
});

describe('a provider rejection gives the credit back', () => {
  it('an email refused outright: a REFUND row, the balance restored; the one that went keeps its credit', async () => {
    const o = await org({ emailCredits: 5 });
    const ev = await eventFor(o, { emails: 2 });
    failEmailsTo([ev.guests[0]!.email!], 'Invalid `to` field.');
    expect((await send(o, ev.eventId, ev.guests.map((g) => g.guestId))).status).toBe(200);
    expect(await run(ev.eventId)).toMatchObject({ sent: 1, failed: 1 });

    const uses = await usesOf(o.tenantId);
    const original = uses.find((u) => u.inviteId === ev.guests[0]!.inviteId && u.reason === 'INVITATION')!;
    expect(uses.find((u) => u.reason === 'REFUND')).toMatchObject({ quantity: -1, refundOfId: original.id, pool: 'PLAN', channel: 'EMAIL', periodStart: original.periodStart });
    expect(sum(uses)).toBe(1);
    expect((await messageCreditService.getBalance(o.tenantId)).email).toMatchObject({ planUsed: 1, planRemaining: 4 });
  }, 60_000);

  it('a retry is not a rejection: nothing back until it fails for good', async () => {
    const o = await org({ emailCredits: 5 });
    const ev = await eventFor(o, { phones: 1 });
    fakeSms.next({ status: 'RETRY', reason: 'Too many requests' });
    expect((await send(o, ev.eventId, [ev.guests[0]!.guestId])).status).toBe(200);
    expect(await run(ev.eventId)).toMatchObject({ retried: 1 });
    expect(sum(await usesOf(o.tenantId))).toBe(1);
  }, 60_000);

  it('a text refused outright comes back; an unconfirmed one (may have gone) and a later failed report do not', async () => {
    const o = await org({ maxSmsPerMonth: 5 });
    const ev = await eventFor(o, { phones: 3 });
    fakeSms.next(
      { status: 'REJECTED', reason: 'Invalid destination' },
      { status: 'UNKNOWN', reason: 'timeout' },
      { status: 'ACCEPTED', providerMessageId: '880001', parts: 1, testMode: true }
    );
    expect((await send(o, ev.eventId, ev.guests.map((g) => g.guestId))).status).toBe(200);
    expect(await run(ev.eventId)).toMatchObject({ sent: 1, failed: 2 });
    let uses = await usesOf(o.tenantId);
    expect(uses.filter((u) => u.reason === 'REFUND')).toHaveLength(1);
    expect(sum(uses)).toBe(2);

    // The one that went is reported undelivered later: still used.
    const secret = Buffer.from('a-test-signing-secret-of-32-bytes!').toString('base64');
    vi.stubEnv('SMSPORTAL_WEBHOOK_SECRET', secret);
    const body = JSON.stringify([{ EventId: 880001, Status: 'EXPIRED' }]);
    const timestamp = Math.floor(Date.now() / 1000);
    const canonical = `v1:${timestamp}|POST|http://api.e-velope.test/api/sms/delivery-reports|${body}`;
    const mac = crypto.createHmac('sha256', Buffer.from(secret, 'base64')).update(canonical).digest('hex').toUpperCase();
    const report = await request(app)
      .post('/api/sms/delivery-reports')
      .set('Host', 'api.e-velope.test')
      .set('Content-Type', 'application/json')
      .set({ 'SmsWebhookEngine-Signature': `v1,hmac_sha256=${mac}`, 'SmsWebhookEngine-Timestamp': String(timestamp) })
      .send(body);
    expect(report.status).toBe(200);
    expect((await prisma.emailSendItem.findFirstOrThrow({ where: { providerMessageId: '880001' } })).deliveryStatus).toBe('FAILED');
    uses = await usesOf(o.tenantId);
    expect(sum(uses)).toBe(2);
  }, 60_000);

  it('a message dropped before it went (the guest removed) comes back', async () => {
    const o = await org({ emailCredits: 5 });
    const ev = await eventFor(o, { emails: 1 });
    expect((await send(o, ev.eventId, [ev.guests[0]!.guestId])).status).toBe(200);
    await prisma.guest.update({ where: { id: ev.guests[0]!.guestId }, data: { isArchived: true } });
    expect(await run(ev.eventId)).toMatchObject({ skipped: 1 });
    expect(sum(await usesOf(o.tenantId))).toBe(0);
  }, 60_000);

  it("a registration email the provider refuses: its credit back, and the registrant is told it didn't go", async () => {
    const ev = await publicOrg({ emailCredits: 3 });
    const email = freshEmail();
    failEmailsTo([email], 'Invalid `to` field.');
    const res = await register(ev.shareToken, { email });
    expect(res.status).toBe(201);
    expect(res.body.data).toMatchObject({ outcome: 'REGISTERED', emailSent: false });
    const uses = await usesOf(ev.tenantId);
    expect(uses.map((u) => u.reason)).toEqual(['REGISTRATION', 'REFUND']);
    expect(sum(uses)).toBe(0);
  }, 60_000);
});

describe('adding guests is never blocked', () => {
  it('out of credits and past the plan\'s guest number: adds and an import go through', async () => {
    const o = await org({ emailCredits: 0, maxSmsPerMonth: 0, maxGuestsPerEvent: 1 });
    const ev = await eventFor(o, { emails: 1 });
    for (let i = 0; i < 2; i++) {
      const added = await request(app).post(`/api/events/${ev.eventId}/guests`).set(headersFor(o.admin))
        .send({ firstName: 'More', email: `more-${randomUUID()}@test.invalid`, eventDayIds: [ev.dayId] });
      expect(added.status, JSON.stringify(added.body)).toBe(201);
    }
    const csv = Buffer.from(`First Name,Surname,Email or Phone,Day,Plus-ones\nImported,Guest,imp-${randomUUID()}@test.invalid,Day 1,0\n`);
    const imported = await request(app).post(`/api/events/${ev.eventId}/guests/import`).set(headersFor(o.admin))
      .attach('file', csv, { filename: 'guests.csv', contentType: 'text/csv' });
    expect(imported.status, JSON.stringify(imported.body)).toBe(200);
    expect(await prisma.guest.count({ where: { eventId: ev.eventId, isArchived: false } })).toBe(4);
  }, 60_000);

  it('a public registration with no email credits: saved, the confirmation on screen, no email, and the organiser told', async () => {
    const ev = await publicOrg({ emailCredits: 0 });
    const email = freshEmail();
    const res = await register(ev.shareToken, { email });
    expect(res.status).toBe(201);
    expect(res.body.data).toEqual({ outcome: 'REGISTERED', emailSent: false, message: REGISTERED_NO_EMAIL_MESSAGE });
    expect(res.body.data.message).not.toMatch(/credit|plan|upgrade/i);
    const guest = await prisma.guest.findFirstOrThrow({ where: { eventId: ev.eventId, email } });
    expect(sentEmails().filter((m) => m.to === email)).toEqual([]);
    expect(await usesOf(ev.tenantId)).toEqual([]);

    // Registering again: the same answer (nothing depends on being on the list).
    const again = await register(ev.shareToken, { email });
    expect(again.body.data).toEqual(res.body.data);

    const shortfalls = await prisma.messageCreditShortfall.findMany({ where: { tenantId: ev.tenantId } });
    expect(shortfalls).toHaveLength(2);
    expect(shortfalls[0]).toMatchObject({ channel: 'EMAIL', reason: 'REGISTRATION', needed: 1, available: 0, eventId: ev.eventId, guestId: guest.id });
    expect((await messageCreditService.getBalance(ev.tenantId)).registrationEmailsSkipped).toBe(2);
  }, 60_000);

  it("an approval with no email credits stands; the organiser is told the email was skipped", async () => {
    const ev = await publicOrg({ emailCredits: 0 }, { registrationAutoApprove: false });
    const email = freshEmail();
    expect((await register(ev.shareToken, { email })).status).toBe(201);
    const guest = await prisma.guest.findFirstOrThrow({ where: { eventId: ev.eventId, email } });
    const approved = await request(app).post(`/api/events/${ev.eventId}/registrations/${guest.id}/approve`).set(headersFor(ev.organiser));
    expect(approved.status).toBe(200);
    expect(approved.body.data).toMatchObject({ decision: 'APPROVED', emailSent: false, emailSkipped: 'NO_CREDITS' });
    expect((await prisma.guest.findUniqueOrThrow({ where: { id: guest.id } })).pendingApproval).toBe(false);
  }, 60_000);
});

describe('GET /api/credits', () => {
  it("the organisation's balance per channel, the period and the next refill", async () => {
    const o = await org({ emailCredits: 10, maxSmsPerMonth: 4 });
    await bundleEvent(o, 3, { passEnded: true });
    const ev = await eventFor(o, { emails: 2, phones: 1 });
    await send(o, ev.eventId, ev.guests.map((g) => g.guestId));
    const tenant = await prisma.tenant.findUniqueOrThrow({ where: { id: o.tenantId } });
    const period = resolveCreditPeriod(tenant);

    const res = await request(app).get('/api/credits').set(headersFor(o.admin));
    expect(res.status).toBe(200);
    expect(res.body.data).toEqual({
      tenantId: o.tenantId,
      periodStart: period.start.toISOString(),
      nextRefillAt: period.end.toISOString(),
      email: { unlimited: false, planAllowance: 10, planUsed: 2, planRemaining: 8, bought: 0, available: 8 },
      sms: { unlimited: false, planAllowance: 4, planUsed: 1, planRemaining: 3, bought: 3, available: 6, eventBundles: [], processing: 0, planOnHold: false },
      registrationEmailsSkipped: 0,
      // Round 6 (the custom tier fixture leaves both unlimited).
      reminderRounds: { unlimited: true, planAllowance: null, planUsed: 0, planRemaining: null, bought: 0, available: null, boughtByGuests: [] },
      announcements: { unlimited: true, planAllowance: null, planUsed: 0, planRemaining: null, bought: 0, available: null, boughtByGuests: [] },
      // Round 7c: the admin is the creator; one active event with 3 guests,
      // whose invitations haven't been marked delivered yet.
      canBuyCredits: true,
      largestPendingGuests: 0,
      largestEventGuests: 3,
    });
  }, 60_000);

  it('event admins read it too; vendors may not; a super admin names the organisation', async () => {
    const o = await org();
    const member = await createActor('EVENT_ADMIN', o.tenantId);
    expect((await request(app).get('/api/credits').set(headersFor(member))).status).toBe(200);
    const vendor = await createActor('EVENT_VENDOR', o.tenantId);
    expect((await request(app).get('/api/credits').set(headersFor(vendor))).status).toBe(403);
    const superAdmin = await createActor('SUPER_ADMIN', null);
    try {
      expect((await request(app).get('/api/credits').set(headersFor(superAdmin))).status).toBe(422);
      const named = await request(app).get(`/api/credits?tenantId=${o.tenantId}`).set(headersFor(superAdmin));
      expect(named.status).toBe(200);
      expect(named.body.data.tenantId).toBe(o.tenantId);
    } finally {
      await prisma.user.delete({ where: { id: superAdmin.id } });
    }
  }, 60_000);
});

describe('POST /api/events/:eventId/invites/credit-quote', () => {
  it("SEND: what the send would charge (texts that can't go and messages on their way cost nothing), and the send's own refusal", async () => {
    const o = await org({ emailCredits: 2, maxSmsPerMonth: 5 });
    const ev = await eventFor(o, { emails: 3, phones: 1, landlines: 1 });
    const [queuedAlready, e2, e3, phone, landline] = ev.guests;
    expect((await send(o, ev.eventId, [queuedAlready!.guestId])).status).toBe(200);

    const ids = [queuedAlready!, e2!, e3!, phone!, landline!].map((g) => g.guestId);
    const q = await quote(o, ev.eventId, { action: 'SEND', guestIds: ids });
    expect(q.status, JSON.stringify(q.body)).toBe(200);
    expect(q.body.data).toMatchObject({
      eventId: ev.eventId,
      action: 'SEND',
      guests: 3,
      email: { needed: 2, available: 1, unlimited: false, missing: 1, source: 'CREDITS' },
      sms: { needed: 1, available: 5, unlimited: false, missing: 0, source: 'CREDITS' },
      fits: false,
    });
    expect(q.body.data.refusal.code).toBe('CREDITS_INSUFFICIENT');
    // Nothing was written by the quote.
    expect(await usesOf(o.tenantId)).toHaveLength(1);

    const sent = await send(o, ev.eventId, ids);
    expect(sent.status).toBe(403);
    expect(sent.body.code).toBe(q.body.data.refusal.code);
    expect(sent.body.message).toBe(q.body.data.refusal.message);
    expect(sent.body.details.shortages).toEqual(q.body.data.refusal.shortages);
  }, 60_000);

  it('RESEND, unlimited, and an event with an active pass texting from its bundle', async () => {
    const o = await org({ emailCredits: null, maxSmsPerMonth: 0 });
    const ev = await bundleEvent(o, 2, { passEnded: false });
    const { invite } = await guestRepository.createWithInvite(ev.eventId, o.admin.id, {
      firstName: 'R', surname: 'E', email: `r-${randomUUID()}@test.invalid`, phoneNumber: null, eventDayIds: [ev.dayId], plusOnesAllowed: 0,
    });
    const phone = await guestRepository.createWithInvite(ev.eventId, o.admin.id, {
      firstName: 'P', surname: 'H', email: null, phoneNumber: nextMobile(), eventDayIds: [ev.dayId], plusOnesAllowed: 0,
    });
    const r = await quote(o, ev.eventId, { action: 'RESEND', inviteId: invite.id });
    expect(r.body.data).toMatchObject({ action: 'RESEND', guests: 1, email: { needed: 1, available: null, unlimited: true, missing: 0 }, fits: true, refusal: null });

    const s = await quote(o, ev.eventId, { action: 'SEND', guestIds: [phone.guest.id] });
    expect(s.body.data.sms).toEqual({ needed: 1, available: 2, unlimited: false, missing: 0, source: 'EVENT_BUNDLE' });
    expect(s.body.data.fits).toBe(true);
  }, 60_000);

  it('refuses a bad request, and an event outside the caller\'s organisation', async () => {
    const o = await org();
    const other = await org();
    const ev = await eventFor(o, { emails: 1 });
    expect((await quote(o, ev.eventId, { action: 'ANNOUNCE' })).status).toBe(422);
    expect((await quote(o, ev.eventId, { action: 'REMIND', guestIds: [] })).status).toBe(422);
    expect((await quote(o, ev.eventId, { action: 'SEND', guestIds: [] })).status).toBe(422);
    expect((await quote(o, ev.eventId, { action: 'RESEND' })).status).toBe(422);
    expect((await quote(other, ev.eventId, { action: 'SEND', guestIds: [ev.guests[0]!.guestId] })).status).toBe(404);
  }, 60_000);
});
