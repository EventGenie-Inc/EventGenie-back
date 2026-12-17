import { randomUUID } from 'crypto';
import { readFileSync } from 'fs';
import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, vi } from 'vitest';
import request from 'supertest';
import { type Prisma } from '@prisma/client';
import app from '../../src/app.js';
import { mockResendSend } from '../setup.js';
import { createTenant, createActor, createEventWithDay, deleteTenantsDeep, headersFor, installFirebaseMock, prisma, type Actor } from '../helpers/team.js';
import { createCustomTier, onCustomTier, deleteCustomTierFixtures, TRIAL_VALUES } from '../custom-tiers/custom-tier-fixtures.js';
import { sentEmails, clearSentEmails, failEmailsTo, acceptAllEmails } from '../helpers/sent-emails.js';
import { fakeSms } from '../helpers/fake-sms.js';
import { guestRepository } from '../../src/modules/guest/guest.repository.js';
import { emailSendWorker } from '../../src/modules/email-send/email-send.worker.js';
import { reminderScheduleWorker } from '../../src/modules/reminder-schedule/reminder-schedule.worker.js';
import { messageCreditService } from '../../src/modules/message-credit/message-credit.service.js';
import { creditPeriodFrom, addCalendarMonths } from '../../src/modules/subscription-tier-config/credit-period.util.js';

// ─────────────────────────────────────────
//  Ticket 14, Round 6: REMINDER ROUNDS AND ANNOUNCEMENTS per billing period
//  (message-credit.service.ts)
//
//  - a reminder (manual or scheduled) that queues any email uses one
//    reminder round, however many guests; its texts use SMS credits, one
//    each, and no round; announcements use one each; neither uses email
//    credits;
//  - a send that needs a round (or an announcement) and SMS credits is all
//    or nothing;
//  - refill on the period date with no carry-over; empty unlimited, 0 none;
//  - a scheduled reminder with no round left is skipped, recorded and the
//    organiser emailed; with none in the plan it can't be scheduled;
//  - concurrent sends never overspend;
//  - a reminder none of whose emails went, and an announcement none of whose
//    emails went, give their use back; a partial failure gives back only the
//    rejected texts' SMS credits;
//  - an EventGrant gives nothing extra;
//  - GET /api/credits and both quotes.
//
//  Each organisation is on its own custom tier, so the shared standard tier
//  rows are never touched.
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

const setTier = (o: Org, values: TierValues) => prisma.customTier.update({ where: { id: o.tierId }, data: values as Prisma.CustomTierUpdateInput });

let phoneCounter = 0;
const nextMobile = () => {
  phoneCounter += 1;
  return `+278266${String(60000 + phoneCounter).padStart(5, '0')}`;
};

// An event whose guests were invited two days ago and haven't replied, so
// every one of them can be reminded.
const eventFor = async (o: Org, opts: { emails?: number; phones?: number } = {}) => {
  const { event, day } = await createEventWithDay(o.tenantId, o.admin.id);
  const guests: { guestId: string; inviteId: string; email: string | null; phone: string | null }[] = [];
  const add = async (email: string | null, phone: string | null) => {
    const { guest, invite } = await guestRepository.createWithInvite(event.id, o.admin.id, {
      firstName: 'Guest', surname: `${guests.length}`, email, phoneNumber: phone, eventDayIds: [day.id], plusOnesAllowed: 0,
    });
    guests.push({ guestId: guest.id, inviteId: invite.id, email, phone });
  };
  for (let i = 0; i < (opts.emails ?? 0); i++) await add(`r6-${randomUUID()}@test.invalid`, null);
  for (let i = 0; i < (opts.phones ?? 0); i++) await add(null, nextMobile());
  await prisma.invite.updateMany({ where: { eventId: event.id }, data: { deliveredAt: new Date(Date.now() - 2 * 24 * 3600_000) } });
  return { eventId: event.id, dayId: day.id, guests };
};

const remind = (o: Org, eventId: string, guestIds?: string[]) =>
  request(app).post(`/api/events/${eventId}/invites/remind`).set(headersFor(o.admin)).send(guestIds ? { guestIds } : {});
const announce = (o: Org, eventId: string) =>
  request(app).post(`/api/events/${eventId}/announcements`).set(headersFor(o.admin)).send({ subject: 'Buses', body: 'Buses leave at 18:00', audience: 'EVERYONE' });
const remindQuote = (o: Org, eventId: string, body: object = {}) =>
  request(app).post(`/api/events/${eventId}/invites/credit-quote`).set(headersFor(o.admin)).send({ action: 'REMIND', ...body });
const announceQuote = (o: Org | Actor, eventId: string) =>
  request(app).post(`/api/events/${eventId}/announcements/credit-quote`).set(headersFor('admin' in o ? o.admin : o)).send({ audience: 'EVERYONE' });
const runEmails = (eventId: string) => emailSendWorker.runOnce({ eventId });
const runSchedules = (eventId: string) => reminderScheduleWorker.runOnce({ eventId });

const usesOf = (tenantId: string) => prisma.messageCreditUse.findMany({ where: { tenantId }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] });
const sum = (rows: { quantity: number }[]) => rows.reduce((n, r) => n + r.quantity, 0);
const ofType = <T extends { creditType: string | null }>(rows: T[], type: string): T[] => rows.filter((r) => r.creditType === type);
const reminderSends = (eventId: string) => prisma.emailSend.findMany({ where: { eventId, kind: 'REMINDER' } });
const cooldownsHeld = (eventId: string) => prisma.invite.count({ where: { eventId, lastRemindedAt: { not: null } } });

// A schedule on the event, made due now.
const scheduleDue = async (o: Org, eventId: string, by: Actor = o.admin): Promise<string> => {
  const res = await request(app).post(`/api/events/${eventId}/reminder-schedules`).set(headersFor(by)).send({ preset: 'IN_1_DAY' });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  await prisma.reminderSchedule.update({ where: { id: res.body.data.id }, data: { sendAt: new Date(Date.now() - 1000) } });
  return res.body.data.id;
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
  const events = await prisma.event.findMany({ where: { tenantId: { in: tenantIds } }, select: { id: true } });
  const eventIds = events.map((e) => e.id);
  await prisma.smsSendLog.deleteMany({ where: { tenantId: { in: tenantIds } } });
  await prisma.inviteReminderLog.deleteMany({ where: { tenantId: { in: tenantIds } } });
  await prisma.announcementDelivery.deleteMany({ where: { announcement: { eventId: { in: eventIds } } } });
  await prisma.announcement.deleteMany({ where: { eventId: { in: eventIds } } });
  await prisma.reminderSchedule.deleteMany({ where: { eventId: { in: eventIds } } });
  await deleteCustomTierFixtures({ tenantIds, customTierIds });
  await deleteTenantsDeep(tenantIds);
}, 180_000);

// ─────────────────────────────────────────

describe('the migration', () => {
  it('is additive: a type, nullable columns, indexes, and the one backfill of creditType from channel', () => {
    const sql = readFileSync('prisma/migrations/20261216172500_ticket_14_round_6_reminders_announcements/migration.sql', 'utf8');
    const statements = sql.split(/\r?\n/).filter((l) => l.trim() && !l.trim().startsWith('--'));
    for (const line of statements) expect(line).not.toMatch(/\b(DROP|DELETE|TRUNCATE|INSERT|RENAME|ALTER COLUMN|NOT NULL)\b/i);
    const updates = statements.filter((l) => /^\s*UPDATE\b/i.test(l));
    expect(updates).toEqual([`UPDATE "MessageCreditUse" SET "creditType" = "channel"::text::"MessageCreditType" WHERE "creditType" IS NULL;`]);
  });

  it('every ledger row has its credit type', async () => {
    expect(await prisma.messageCreditUse.count({ where: { creditType: null } })).toBe(0);
  });
});

describe('a reminder uses one reminder round, however many guests', () => {
  it('3 guests, then 1 guest: one round each, on the plan, with its send; no email credits; past the allowance refused whole', async () => {
    const o = await org({ reminderRoundsPerPeriod: 2, emailCredits: 0 });
    const a = await eventFor(o, { emails: 3 });
    const b = await eventFor(o, { emails: 1 });
    const c = await eventFor(o, { emails: 2 });

    const first = await remind(o, a.eventId);
    expect(first.status, JSON.stringify(first.body)).toBe(200);
    expect(first.body.data).toMatchObject({ queued: 3 });
    const [send] = await reminderSends(a.eventId);
    let uses = await usesOf(o.tenantId);
    expect(uses).toHaveLength(1);
    expect(uses[0]).toMatchObject({
      creditType: 'REMINDER_ROUND', channel: 'EMAIL', pool: 'PLAN', reason: 'REMINDER', quantity: 1, eventId: a.eventId, emailSendId: send!.id,
      guestId: null, inviteId: null, emailSendItemId: null,
    });

    // One guest: still a whole round.
    expect((await remind(o, b.eventId, [b.guests[0]!.guestId])).status).toBe(200);
    uses = await usesOf(o.tenantId);
    expect(ofType(uses, 'REMINDER_ROUND')).toHaveLength(2);
    expect(ofType(uses, 'EMAIL')).toHaveLength(0);
    expect((await messageCreditService.getBalance(o.tenantId)).reminderRounds).toMatchObject({ planAllowance: 2, planUsed: 2, planRemaining: 0 });

    // None left: refused, nothing queued, no cooldown kept.
    const third = await remind(o, c.eventId);
    expect(third.status).toBe(403);
    expect(third.body.code).toBe('CREDITS_INSUFFICIENT');
    expect(third.body.details.shortages).toEqual([{ type: 'REMINDER_ROUND', channel: 'REMINDER_ROUND', needed: 1, available: 0, missing: 1, planAllowance: 2 }]);
    expect(third.body.message).not.toMatch(/fewer guests/i);
    expect(await reminderSends(c.eventId)).toEqual([]);
    expect(await cooldownsHeld(c.eventId)).toBe(0);
    expect(await usesOf(o.tenantId)).toHaveLength(2);
  }, 90_000);

  it('a press that queues nothing (everyone reminded minutes ago) uses no round', async () => {
    const o = await org({ reminderRoundsPerPeriod: 5 });
    const ev = await eventFor(o, { emails: 2 });
    expect((await remind(o, ev.eventId)).status).toBe(200);
    // The cooldown holds them: nobody to remind.
    expect((await remind(o, ev.eventId)).status).toBe(422);
    expect(ofType(await usesOf(o.tenantId), 'REMINDER_ROUND')).toHaveLength(1);
  }, 60_000);
});

describe('SMS copies use SMS credits instead of a round', () => {
  it('emails and texts: one round for the emails, one SMS credit per text (reason REMINDER, with guest and message)', async () => {
    const o = await org({ reminderRoundsPerPeriod: 5, maxSmsPerMonth: 10 });
    const ev = await eventFor(o, { emails: 2, phones: 2 });
    const res = await remind(o, ev.eventId);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.data).toMatchObject({ queued: 4 });
    const uses = await usesOf(o.tenantId);
    expect(ofType(uses, 'REMINDER_ROUND')).toHaveLength(1);
    const texts = ofType(uses, 'SMS');
    expect(texts).toHaveLength(2);
    const items = await prisma.emailSendItem.findMany({ where: { eventId: ev.eventId, channel: 'SMS' } });
    for (const t of texts) {
      expect(t).toMatchObject({ channel: 'SMS', reason: 'REMINDER', pool: 'PLAN', quantity: 1 });
      expect(items.map((i) => i.id)).toContain(t.emailSendItemId);
      expect(ev.guests.map((g) => g.guestId)).toContain(t.guestId);
    }
    expect((await messageCreditService.getBalance(o.tenantId)).sms).toMatchObject({ planUsed: 2, planRemaining: 8 });
  }, 60_000);

  it('texts only: no round (even with none in the plan), SMS credits only', async () => {
    const o = await org({ reminderRoundsPerPeriod: 0, maxSmsPerMonth: 10 });
    const ev = await eventFor(o, { phones: 2 });
    const res = await remind(o, ev.eventId);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const uses = await usesOf(o.tenantId);
    expect(uses.map((u) => u.creditType)).toEqual(['SMS', 'SMS']);
  }, 60_000);

  it('the monthly SMS quota is gone: reminder texts count in the credit period, not the calendar month', async () => {
    const o = await org({ maxSmsPerMonth: 2 });
    const ev = await eventFor(o, { phones: 3 });
    // Two texts sent this calendar month (under the old rule they would use
    // the month's 2), but in an earlier credit period.
    await prisma.smsSendLog.createMany({
      data: [0, 1].map(() => ({ tenantId: o.tenantId, eventId: ev.eventId, inviteId: ev.guests[0]!.inviteId, source: 'QUOTA' as const, parts: 1 })),
    });
    const res = await remind(o, ev.eventId, [ev.guests[0]!.guestId, ev.guests[1]!.guestId]);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const third = await remind(o, ev.eventId, [ev.guests[2]!.guestId]);
    expect(third.status).toBe(403);
    expect(third.body.code).toBe('CREDITS_INSUFFICIENT');
    expect(third.body.details.shortages[0]).toMatchObject({ type: 'SMS', needed: 1, available: 0 });
  }, 60_000);
});

describe('a mixed send is all or nothing', () => {
  it('a round left but too few SMS credits: nothing queued, no round used, the cooldowns given back', async () => {
    const o = await org({ reminderRoundsPerPeriod: 1, maxSmsPerMonth: 1 });
    const ev = await eventFor(o, { emails: 1, phones: 2 });
    const res = await remind(o, ev.eventId);
    expect(res.status).toBe(403);
    expect(res.body.code).toBe('CREDITS_INSUFFICIENT');
    expect(res.body.details.shortages).toEqual([{ type: 'SMS', channel: 'SMS', needed: 2, available: 1, missing: 1, planAllowance: 1 }]);
    expect(await reminderSends(ev.eventId)).toEqual([]);
    expect(await cooldownsHeld(ev.eventId)).toBe(0);
    expect(await usesOf(o.tenantId)).toEqual([]);
  }, 60_000);

  it('SMS credits left but no round in the plan: the upgrade refusal, and no SMS credit used', async () => {
    const o = await org({ reminderRoundsPerPeriod: 0, maxSmsPerMonth: 10 });
    const ev = await eventFor(o, { emails: 1, phones: 1 });
    const res = await remind(o, ev.eventId);
    expect(res.status).toBe(403);
    expect(res.body.code).toBe('CREDITS_NOT_IN_PLAN');
    expect(res.body.details.shortages).toEqual([{ type: 'REMINDER_ROUND', channel: 'REMINDER_ROUND', needed: 1, available: 0, missing: 1, planAllowance: 0 }]);
    expect(await reminderSends(ev.eventId)).toEqual([]);
    expect(await usesOf(o.tenantId)).toEqual([]);
  }, 60_000);
});

describe('an announcement uses one announcement', () => {
  it('one per announcement, whatever the audience; no email credits; past the allowance refused, nothing written or sent', async () => {
    const o = await org({ announcementsPerPeriod: 1, emailCredits: 0 });
    const ev = await eventFor(o, { emails: 3 });
    const res = await announce(o, ev.eventId);
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    expect(res.body.data.sent).toBe(3);
    const uses = await usesOf(o.tenantId);
    expect(uses).toHaveLength(1);
    expect(uses[0]).toMatchObject({
      creditType: 'ANNOUNCEMENT', channel: 'EMAIL', pool: 'PLAN', reason: 'ANNOUNCEMENT', quantity: 1, eventId: ev.eventId, announcementId: res.body.data.announcement.id,
    });

    clearSentEmails();
    const second = await announce(o, ev.eventId);
    expect(second.status).toBe(403);
    expect(second.body.code).toBe('CREDITS_INSUFFICIENT');
    expect(second.body.details.shortages).toEqual([{ type: 'ANNOUNCEMENT', channel: 'ANNOUNCEMENT', needed: 1, available: 0, missing: 1, planAllowance: 1 }]);
    expect(await prisma.announcement.count({ where: { eventId: ev.eventId } })).toBe(1);
    expect(sentEmails()).toEqual([]);
  }, 60_000);

  it('0 in the plan: the upgrade refusal; the cancellation email still goes and uses nothing', async () => {
    const o = await org({ announcementsPerPeriod: 0 });
    const ev = await eventFor(o, { emails: 2 });
    const res = await announce(o, ev.eventId);
    expect(res.status).toBe(403);
    expect(res.body.code).toBe('CREDITS_NOT_IN_PLAN');
    expect(await prisma.announcement.count({ where: { eventId: ev.eventId } })).toBe(0);

    const cancelled = await request(app).post(`/api/events/${ev.eventId}/cancel`).set(headersFor(o.admin));
    expect(cancelled.status, JSON.stringify(cancelled.body)).toBe(200);
    expect(cancelled.body.data.guestNotification.sent).toBe(2);
    expect(await usesOf(o.tenantId)).toEqual([]);
  }, 60_000);

  it('the daily limit refuses before credits: its 429, nothing used', async () => {
    const o = await org({ announcementsPerPeriod: 10 });
    const ev = await eventFor(o, { emails: 1 });
    await prisma.announcement.createMany({
      data: Array.from({ length: 5 }, () => ({ eventId: ev.eventId, kind: 'ANNOUNCEMENT' as const, subject: 's', body: 'b', audience: 'EVERYONE' as const, sentBy: o.admin.id, recipientCount: 1, unreachableCount: 0 })),
    });
    expect((await announce(o, ev.eventId)).status).toBe(429);
    expect(await usesOf(o.tenantId)).toEqual([]);
  }, 60_000);
});

describe('refill on the period date, with no carry-over', () => {
  it('rounds and announcements: used in their period; the next starts again at the full allowance, never more', async () => {
    const o = await org({ reminderRoundsPerPeriod: 2, announcementsPerPeriod: 3 });
    const anchor = new Date('2026-10-10T08:00:00.000Z');
    await prisma.tenant.update({ where: { id: o.tenantId }, data: { creditPeriodAnchorAt: anchor } });
    const period = creditPeriodFrom(anchor, new Date());
    const ev = await eventFor(o, { emails: 1 });
    expect((await remind(o, ev.eventId)).status).toBe(200);
    expect((await announce(o, ev.eventId)).status).toBe(201);

    const before = await messageCreditService.getBalance(o.tenantId);
    expect(before.reminderRounds).toMatchObject({ planUsed: 1, planRemaining: 1 });
    expect(before.announcements).toMatchObject({ planUsed: 1, planRemaining: 2 });
    const last = await messageCreditService.getBalance(o.tenantId, new Date(period.end.getTime() - 1));
    expect(last.reminderRounds).toMatchObject({ planUsed: 1, planRemaining: 1 });

    const after = await messageCreditService.getBalance(o.tenantId, period.end);
    expect(after.nextRefillAt).toBe(addCalendarMonths(period.end, 1).toISOString());
    expect(after.reminderRounds).toEqual({ unlimited: false, planAllowance: 2, planUsed: 0, planRemaining: 2, bought: 0, available: 2, boughtByGuests: [] });
    expect(after.announcements).toEqual({ unlimited: false, planAllowance: 3, planUsed: 0, planRemaining: 3, bought: 0, available: 3, boughtByGuests: [] });

    // Spending in the new period: 2 rounds fit, a 3rd doesn't.
    const reserveRounds = (n: number) =>
      prisma.$transaction((tx) =>
        messageCreditService.reserve(tx, {
          tenantId: o.tenantId, eventId: ev.eventId, reason: 'REMINDER', now: period.end,
          charges: Array.from({ length: n }, () => ({ channel: 'EMAIL' as const, type: 'REMINDER_ROUND' as const, guestId: null, inviteId: null, emailSendItemId: null })),
        })
      );
    await expect(reserveRounds(3)).rejects.toMatchObject({ code: 'CREDITS_INSUFFICIENT' });
    expect(await reserveRounds(2)).toHaveLength(2);
    expect(await prisma.messageCreditUse.count({ where: { tenantId: o.tenantId, periodStart: period.end, creditType: 'REMINDER_ROUND' } })).toBe(2);
  }, 60_000);
});

describe('unlimited and 0', () => {
  it('empty is unlimited: nothing refused, every use recorded on the plan', async () => {
    const o = await org();
    const ev = await eventFor(o, { emails: 1 });
    expect((await remind(o, ev.eventId)).status).toBe(200);
    expect((await announce(o, ev.eventId)).status).toBe(201);
    expect((await announce(o, ev.eventId)).status).toBe(201);
    const uses = await usesOf(o.tenantId);
    expect(uses.map((u) => [u.creditType, u.pool])).toEqual([['REMINDER_ROUND', 'PLAN'], ['ANNOUNCEMENT', 'PLAN'], ['ANNOUNCEMENT', 'PLAN']]);
    const balance = await messageCreditService.getBalance(o.tenantId);
    expect(balance.reminderRounds).toEqual({ unlimited: true, planAllowance: null, planUsed: 1, planRemaining: null, bought: 0, available: null, boughtByGuests: [] });
    expect(balance.announcements).toMatchObject({ unlimited: true, planUsed: 2 });
  }, 60_000);
});

describe('scheduled reminders', () => {
  it('with a round left: queued, and one round used', async () => {
    const o = await org({ reminderRoundsPerPeriod: 1 });
    const ev = await eventFor(o, { emails: 2 });
    const id = await scheduleDue(o, ev.eventId);
    expect(await runSchedules(ev.eventId)).toMatchObject({ sent: 1 });
    const row = await prisma.reminderSchedule.findUniqueOrThrow({ where: { id } });
    expect(row.status).toBe('SENT');
    expect(ofType(await usesOf(o.tenantId), 'REMINDER_ROUND')).toEqual([expect.objectContaining({ emailSendId: row.emailSendId, reason: 'REMINDER' })]);
  }, 60_000);

  it('no round left: skipped and recorded, nothing queued, no cooldown, and the organiser emailed (no credits)', async () => {
    const o = await org({ reminderRoundsPerPeriod: 1, emailCredits: 0 });
    const used = await eventFor(o, { emails: 1 });
    const ev = await eventFor(o, { emails: 2 });
    const id = await scheduleDue(o, ev.eventId);
    expect((await remind(o, used.eventId)).status).toBe(200);
    clearSentEmails();

    expect(await runSchedules(ev.eventId)).toMatchObject({ sent: 0, skipped: 1 });
    const row = await prisma.reminderSchedule.findUniqueOrThrow({ where: { id } });
    expect(row).toMatchObject({ status: 'SKIPPED', skipReason: 'NO_REMINDER_ROUNDS', emailSendId: null, queuedCount: null });
    expect(row.skipMessage).toMatch(/1 reminder round\(s\) \(0 left, 1 missing\)/);
    expect(await reminderSends(ev.eventId)).toEqual([]);
    expect(await cooldownsHeld(ev.eventId)).toBe(0);

    const emails = sentEmails();
    expect(emails.map((e) => e.to)).toEqual([o.admin.email]);
    expect(emails[0]!.subject).toMatch(/scheduled reminder .* wasn't sent/);
    expect(emails[0]!.text).toMatch(/none of your guests were contacted/);
    expect(emails[0]!.text).toMatch(/0 left, 1 missing/);
    // The account email used nothing; only the manual reminder's round.
    expect((await usesOf(o.tenantId)).map((u) => u.creditType)).toEqual(['REMINDER_ROUND']);

    // The list shows why.
    const list = await request(app).get(`/api/events/${ev.eventId}/reminder-schedules`).set(headersFor(o.admin));
    expect(list.body.data.schedules[0]).toMatchObject({ status: 'SKIPPED', skipReason: 'NO_REMINDER_ROUNDS' });
  }, 90_000);

  it('the plan drops to 0 after scheduling: skipped as not in the plan; the scheduler locked out, the event creator is told', async () => {
    const o = await org({ reminderRoundsPerPeriod: 3 });
    const scheduler = await createActor('TENANT_ADMIN', o.tenantId);
    const ev = await eventFor(o, { emails: 1 });
    const id = await scheduleDue(o, ev.eventId, scheduler);
    await setTier(o, { reminderRoundsPerPeriod: 0 });
    await prisma.user.update({ where: { id: scheduler.id }, data: { lockedAt: new Date() } });

    expect(await runSchedules(ev.eventId)).toMatchObject({ skipped: 1 });
    expect(await prisma.reminderSchedule.findUniqueOrThrow({ where: { id } })).toMatchObject({ status: 'SKIPPED', skipReason: 'REMINDER_ROUNDS_NOT_IN_PLAN' });
    expect(sentEmails().map((e) => e.to)).toEqual([o.admin.email]);
    expect(await usesOf(o.tenantId)).toEqual([]);
  }, 60_000);

  it('a provider refusing the organiser email: the skip stands', async () => {
    const o = await org({ reminderRoundsPerPeriod: 1 });
    const ev = await eventFor(o, { emails: 1 });
    const id = await scheduleDue(o, ev.eventId);
    await setTier(o, { reminderRoundsPerPeriod: 0 });
    failEmailsTo([o.admin.email], 'Invalid `to` field.');
    expect(await runSchedules(ev.eventId)).toMatchObject({ skipped: 1 });
    expect((await prisma.reminderSchedule.findUniqueOrThrow({ where: { id } })).status).toBe('SKIPPED');
  }, 60_000);

  it('none in the plan: scheduling is refused with the upgrade message', async () => {
    const o = await org({ reminderRoundsPerPeriod: 0 });
    const ev = await eventFor(o, { emails: 1 });
    const res = await request(app).post(`/api/events/${ev.eventId}/reminder-schedules`).set(headersFor(o.admin)).send({ preset: 'IN_1_DAY' });
    expect(res.status).toBe(403);
    expect(res.body.code).toBe('CREDITS_NOT_IN_PLAN');
    expect(await prisma.reminderSchedule.count({ where: { eventId: ev.eventId } })).toBe(0);

    // Merely used up this period: scheduling is allowed (they may refill).
    const p = await org({ reminderRoundsPerPeriod: 1 });
    const a = await eventFor(p, { emails: 1 });
    const b = await eventFor(p, { emails: 1 });
    expect((await remind(p, a.eventId)).status).toBe(200);
    expect((await request(app).post(`/api/events/${b.eventId}/reminder-schedules`).set(headersFor(p.admin)).send({ preset: 'IN_1_DAY' })).status).toBe(201);
  }, 60_000);
});

describe('concurrent sends never overspend', () => {
  it('two reminders on two events for the last round: one goes, one is refused', async () => {
    const o = await org({ reminderRoundsPerPeriod: 1 });
    const a = await eventFor(o, { emails: 2 });
    const b = await eventFor(o, { emails: 2 });
    const results = await Promise.all([remind(o, a.eventId), remind(o, b.eventId)]);
    expect(results.map((r) => r.status).sort()).toEqual([200, 403]);
    expect(ofType(await usesOf(o.tenantId), 'REMINDER_ROUND')).toHaveLength(1);
    expect(await prisma.emailSend.count({ where: { eventId: { in: [a.eventId, b.eventId] }, kind: 'REMINDER' } })).toBe(1);
  }, 60_000);

  it('three announcements on three events for the last two: two go, one is refused', async () => {
    const o = await org({ announcementsPerPeriod: 2 });
    const evs = await Promise.all([eventFor(o, { emails: 1 }), eventFor(o, { emails: 1 }), eventFor(o, { emails: 1 })]);
    const results = await Promise.all(evs.map((ev) => announce(o, ev.eventId)));
    expect(results.map((r) => r.status).sort()).toEqual([201, 201, 403]);
    expect(ofType(await usesOf(o.tenantId), 'ANNOUNCEMENT')).toHaveLength(2);
    expect(await prisma.announcement.count({ where: { eventId: { in: evs.map((e) => e.eventId) } } })).toBe(2);
  }, 60_000);

  it("an announcement waits for the organisation's credit lock, so it counts what another send just spent", async () => {
    const o = await org({ announcementsPerPeriod: 1 });
    const ev = await eventFor(o, { emails: 1 });
    let settled = false;
    let pending!: Promise<request.Response>;
    await whileHolding(
      (tx) => tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`message-credits:${o.tenantId}`}, 0))`,
      async () => {
        pending = announce(o, ev.eventId).then((r) => {
          settled = true;
          return r;
        });
        await pause(1500);
        expect(settled).toBe(false);
      }
    );
    expect((await pending).status).toBe(201);
  }, 60_000);
});

describe('refunds on failure', () => {
  it('a reminder none of whose emails went gives its round back; once', async () => {
    const o = await org({ reminderRoundsPerPeriod: 2 });
    const ev = await eventFor(o, { emails: 2 });
    failEmailsTo(ev.guests.map((g) => g.email!), 'Invalid `to` field.');
    expect((await remind(o, ev.eventId)).status).toBe(200);
    expect(await runEmails(ev.eventId)).toMatchObject({ failed: 2, sent: 0 });
    const uses = await usesOf(o.tenantId);
    const round = uses.find((u) => u.reason === 'REMINDER')!;
    expect(uses.filter((u) => u.reason === 'REFUND')).toEqual([
      expect.objectContaining({ refundOfId: round.id, quantity: -1, creditType: 'REMINDER_ROUND', pool: 'PLAN', emailSendId: round.emailSendId, periodStart: round.periodStart }),
    ]);
    expect(sum(uses)).toBe(0);
    expect((await messageCreditService.getBalance(o.tenantId)).reminderRounds).toMatchObject({ planUsed: 0, planRemaining: 2 });
  }, 60_000);

  it('every email dropped before it went (the guests replied) gives the round back', async () => {
    const o = await org({ reminderRoundsPerPeriod: 2 });
    const ev = await eventFor(o, { emails: 2 });
    expect((await remind(o, ev.eventId)).status).toBe(200);
    await prisma.invite.updateMany({ where: { eventId: ev.eventId }, data: { status: 'ACCEPTED' } });
    expect(await runEmails(ev.eventId)).toMatchObject({ skipped: 2 });
    expect(sum(await usesOf(o.tenantId))).toBe(0);
  }, 60_000);

  it('one email refused while another waits to retry: the round stays, and stays once that one goes', async () => {
    const o = await org({ reminderRoundsPerPeriod: 2 });
    const ev = await eventFor(o, { emails: 2 });
    const [refused, later] = [ev.guests[0]!.email!, ev.guests[1]!.email!];
    mockResendSend.mockImplementation(async (msg: { to: string }) =>
      msg.to === refused
        ? { data: null, error: { message: 'Invalid `to` field.', name: 'validation_error', statusCode: 422 } }
        : msg.to === later
          ? { data: null, error: { message: 'Too many requests', name: 'rate_limit_exceeded', statusCode: 429 } }
          : { data: { id: 'ok' }, error: null }
    );
    expect((await remind(o, ev.eventId)).status).toBe(200);
    expect(await runEmails(ev.eventId)).toMatchObject({ failed: 1, retried: 1 });
    expect((await usesOf(o.tenantId)).filter((u) => u.reason === 'REFUND')).toEqual([]);

    acceptAllEmails();
    const afterBackoff = new Date(Date.now() + 10 * 60_000);
    expect(await emailSendWorker.runOnce({ eventId: ev.eventId, now: () => afterBackoff })).toMatchObject({ sent: 1 });
    const uses = await usesOf(o.tenantId);
    expect(uses.filter((u) => u.reason === 'REFUND')).toEqual([]);
    expect(sum(uses)).toBe(1);
  }, 60_000);

  it('a partial failure keeps the round: one email went, one was refused', async () => {
    const o = await org({ reminderRoundsPerPeriod: 2 });
    const ev = await eventFor(o, { emails: 2 });
    failEmailsTo([ev.guests[0]!.email!], 'Invalid `to` field.');
    expect((await remind(o, ev.eventId)).status).toBe(200);
    expect(await runEmails(ev.eventId)).toMatchObject({ failed: 1, sent: 1 });
    const uses = await usesOf(o.tenantId);
    expect(uses.filter((u) => u.reason === 'REFUND')).toEqual([]);
    expect(sum(uses)).toBe(1);
  }, 60_000);

  it('a mixed reminder: a text the provider rejected comes back, an unconfirmed one does not, the round stays', async () => {
    const o = await org({ reminderRoundsPerPeriod: 2, maxSmsPerMonth: 10 });
    const ev = await eventFor(o, { emails: 1, phones: 3 });
    fakeSms.next(
      { status: 'REJECTED', reason: 'Invalid number' },
      { status: 'UNKNOWN', reason: 'Timed out' }
    );
    expect((await remind(o, ev.eventId)).status).toBe(200);
    expect(await runEmails(ev.eventId)).toMatchObject({ sent: 2, failed: 2 });
    const uses = await usesOf(o.tenantId);
    const refunds = uses.filter((u) => u.reason === 'REFUND');
    expect(refunds).toHaveLength(1);
    expect(refunds[0]).toMatchObject({ creditType: 'SMS', quantity: -1 });
    expect(ofType(uses, 'REMINDER_ROUND').filter((u) => u.quantity > 0)).toHaveLength(1);
    const balance = await messageCreditService.getBalance(o.tenantId);
    expect(balance.sms.planUsed).toBe(2);
    expect(balance.reminderRounds.planUsed).toBe(1);
  }, 60_000);

  it('a mixed reminder whose only email fails gives the round back; its texts that went keep their credits', async () => {
    const o = await org({ reminderRoundsPerPeriod: 2, maxSmsPerMonth: 10 });
    const ev = await eventFor(o, { emails: 1, phones: 1 });
    failEmailsTo([ev.guests[0]!.email!], 'Invalid `to` field.');
    expect((await remind(o, ev.eventId)).status).toBe(200);
    expect(await runEmails(ev.eventId)).toMatchObject({ sent: 1, failed: 1 });
    const balance = await messageCreditService.getBalance(o.tenantId);
    expect(balance.reminderRounds.planUsed).toBe(0);
    expect(balance.sms.planUsed).toBe(1);
  }, 60_000);

  it('an announcement none of whose emails went gives it back; one that reached anyone keeps it', async () => {
    const o = await org({ announcementsPerPeriod: 2 });
    const ev = await eventFor(o, { emails: 2 });
    failEmailsTo(ev.guests.map((g) => g.email!), 'Invalid `to` field.');
    const failed = await announce(o, ev.eventId);
    expect(failed.status).toBe(201);
    expect(failed.body.data).toMatchObject({ sent: 0, failed: 2 });
    let uses = await usesOf(o.tenantId);
    expect(uses.map((u) => [u.creditType, u.quantity])).toEqual([['ANNOUNCEMENT', 1], ['ANNOUNCEMENT', -1]]);
    expect(uses[1]).toMatchObject({ refundOfId: uses[0]!.id, announcementId: failed.body.data.announcement.id });

    failEmailsTo([ev.guests[0]!.email!], 'Invalid `to` field.');
    const partial = await announce(o, ev.eventId);
    expect(partial.body.data).toMatchObject({ sent: 1, failed: 1 });
    uses = await usesOf(o.tenantId);
    expect(sum(uses)).toBe(1);
    expect((await messageCreditService.getBalance(o.tenantId)).announcements).toMatchObject({ planUsed: 1, planRemaining: 1 });
  }, 60_000);
});

describe("grants give nothing extra: the organisation's plan only", () => {
  it('an event granted a plan with rounds and announcements is refused on the organisation\'s 0', async () => {
    const o = await org({ reminderRoundsPerPeriod: 0, announcementsPerPeriod: 0 });
    const richer = await createCustomTier({ smsEnabled: true, emailCredits: null, maxSmsPerMonth: null, maxSeats: null, reminderRoundsPerPeriod: 50, announcementsPerPeriod: 50 } as TierValues as TierOverrides);
    customTierIds.push(richer.id);
    const ev = await eventFor(o, { emails: 1 });
    await prisma.event.update({ where: { id: ev.eventId }, data: { grantedCustomTierId: richer.id } });

    expect((await remindQuote(o, ev.eventId)).body.data).toMatchObject({ reminderRound: { needed: 1, available: 0, missing: 1 }, fits: false });
    const reminded = await remind(o, ev.eventId);
    expect(reminded.status).toBe(403);
    expect(reminded.body.code).toBe('CREDITS_NOT_IN_PLAN');
    const announced = await announce(o, ev.eventId);
    expect(announced.status).toBe(403);
    expect(announced.body.code).toBe('CREDITS_NOT_IN_PLAN');
    expect(await usesOf(o.tenantId)).toEqual([]);
  }, 60_000);
});

describe('the balance and the quotes', () => {
  it('GET /api/credits: rounds and announcements with allowance, used, remaining, bought and unlimited', async () => {
    const o = await org({ reminderRoundsPerPeriod: 2, announcementsPerPeriod: 5 });
    const ev = await eventFor(o, { emails: 1 });
    expect((await remind(o, ev.eventId)).status).toBe(200);
    expect((await announce(o, ev.eventId)).status).toBe(201);
    expect((await announce(o, ev.eventId)).status).toBe(201);
    const res = await request(app).get('/api/credits').set(headersFor(o.admin));
    expect(res.status).toBe(200);
    expect(res.body.data.reminderRounds).toEqual({ unlimited: false, planAllowance: 2, planUsed: 1, planRemaining: 1, bought: 0, available: 1, boughtByGuests: [] });
    expect(res.body.data.announcements).toEqual({ unlimited: false, planAllowance: 5, planUsed: 2, planRemaining: 3, bought: 0, available: 3, boughtByGuests: [] });
    // A reminder and announcements use no email credits.
    expect(res.body.data.email.planUsed).toBe(0);
  }, 60_000);

  it('the REMIND quote: a round for the emails, SMS per text, no email credits; then the send\'s own refusal', async () => {
    const o = await org({ reminderRoundsPerPeriod: 1, maxSmsPerMonth: 5 });
    const ev = await eventFor(o, { emails: 2, phones: 2 });
    const q = await remindQuote(o, ev.eventId);
    expect(q.status, JSON.stringify(q.body)).toBe(200);
    expect(q.body.data).toEqual({
      eventId: ev.eventId,
      action: 'REMIND',
      guests: 4,
      email: { needed: 0, available: null, unlimited: true, missing: 0, source: 'CREDITS' },
      sms: { needed: 2, available: 5, unlimited: false, missing: 0, source: 'CREDITS' },
      reminderRound: { needed: 1, available: 1, unlimited: false, missing: 0, source: 'CREDITS' },
      fits: true,
      refusal: null,
    });
    // Chosen guests: texts only, no round.
    const texts = await remindQuote(o, ev.eventId, { guestIds: [ev.guests[2]!.guestId] });
    expect(texts.body.data).toMatchObject({ guests: 1, reminderRound: { needed: 0 }, sms: { needed: 1 }, fits: true });

    // Use the round elsewhere: the quote says what the send then says.
    const other = await eventFor(o, { emails: 1 });
    expect((await remind(o, other.eventId)).status).toBe(200);
    const after = await remindQuote(o, ev.eventId);
    expect(after.body.data).toMatchObject({ reminderRound: { needed: 1, available: 0, missing: 1 }, fits: false });
    const sent = await remind(o, ev.eventId);
    expect(sent.status).toBe(403);
    expect(after.body.data.refusal).toEqual({ code: sent.body.code, message: sent.body.message, shortages: sent.body.details.shortages });

    // Reminded guests are in their cooldown: nobody to quote for.
    const p = await org();
    const fresh = await eventFor(p, { emails: 1 });
    expect((await remind(p, fresh.eventId)).status).toBe(200);
    expect((await remindQuote(p, fresh.eventId)).body.data).toMatchObject({ guests: 0, reminderRound: { needed: 0 }, fits: true });
  }, 90_000);

  it('the announcement quote: one, against what there is; the refusal at 0; another organisation\'s event 404', async () => {
    const o = await org({ announcementsPerPeriod: 1 });
    const ev = await eventFor(o, { emails: 3 });
    const q = await announceQuote(o, ev.eventId);
    expect(q.status, JSON.stringify(q.body)).toBe(200);
    expect(q.body.data).toEqual({
      eventId: ev.eventId,
      recipientCount: 3,
      announcement: { needed: 1, available: 1, unlimited: false, missing: 0, source: 'CREDITS' },
      fits: true,
      refusal: null,
    });
    expect((await announce(o, ev.eventId)).status).toBe(201);
    const after = await announceQuote(o, ev.eventId);
    expect(after.body.data).toMatchObject({ announcement: { needed: 1, available: 0, missing: 1 }, fits: false });
    const refused = await announce(o, ev.eventId);
    expect(after.body.data.refusal).toEqual({ code: refused.body.code, message: refused.body.message, shortages: refused.body.details.shortages });

    const zero = await org({ announcementsPerPeriod: 0 });
    const zev = await eventFor(zero, { emails: 1 });
    expect((await announceQuote(zero, zev.eventId)).body.data.refusal.code).toBe('CREDITS_NOT_IN_PLAN');

    expect((await announceQuote(zero, ev.eventId)).status).toBe(404);
    expect((await request(app).post(`/api/events/${ev.eventId}/announcements/credit-quote`).set(headersFor(o.admin)).send({})).status).toBe(422);
  }, 90_000);
});
