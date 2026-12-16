import { randomUUID } from 'crypto';
import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach } from 'vitest';
import request from 'supertest';
import app from '../../src/app.js';
import { createActor, createEventWithDay, headersFor, installFirebaseMock, prisma } from '../helpers/team.js';
import { createCustomTier, onCustomTier, deleteCustomTierFixtures } from '../custom-tiers/custom-tier-fixtures.js';
import { createPublicEvent, cleanupPublicEventFixtures, register, freshEmail, type PublicEventFixture } from '../public-events/helpers.js';
import { shortfallNoLongerNeeded } from '../../src/modules/message-credit/message-credit.service.js';
import { sentEmails, clearSentEmails, failEmailsTo, acceptAllEmails } from '../helpers/sent-emails.js';

// ─────────────────────────────────────────
//  Ticket 14, Round 5b: REGISTRATION EMAILS SKIPPED FOR LACK OF CREDITS
//  (registration-email.service.ts, message-credit.service.ts)
//
//  - GET /api/credits counts open rows only, whatever the period;
//  - GET /api/events/:eventId/registration-emails/skipped lists one event's
//    owed emails, one per guest, with name and email;
//  - POST .../send-skipped (and its quote) sends them with one email credit
//    each, all or nothing, resolving each guest's rows (SENT); a provider
//    refusal gives the credit back and reopens them; two sends at once
//    never send one twice;
//  - removed or declined guests drop out (resolved, never charged);
//  - registering again with credits resolves what was owed;
//  - access as guest management; another organisation's event is a 404.
// ─────────────────────────────────────────

const customTierIds: string[] = [];
const tenantIds: string[] = [];
type TierOverrides = Parameters<typeof createCustomTier>[0];

interface Org extends PublicEventFixture {
  tierId: string;
}

// A public event, auto-approving, on its own custom tier with no email
// credits: every registration's email is skipped.
const org = async (event: Record<string, unknown> = {}): Promise<Org> => {
  const ev = await createPublicEvent({ event });
  tenantIds.push(ev.tenantId);
  const tier = await createCustomTier({ emailCredits: 0, maxSeats: null } as unknown as TierOverrides);
  customTierIds.push(tier.id);
  await onCustomTier(ev.tenantId, tier.id);
  return { ...ev, tierId: tier.id };
};
const setEmailCredits = (o: Org, emailCredits: number | null) =>
  prisma.customTier.update({ where: { id: o.tierId }, data: { emailCredits } });

// Registers `email` (its email skipped while out of credits); the guest.
const registrant = async (o: Org, email = freshEmail(), firstName = 'Thandi') => {
  const res = await register(o.shareToken, { email, firstName, surname: 'Mokoena' });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return prisma.guest.findFirstOrThrow({ where: { eventId: o.eventId, email } });
};

const base = (o: Org, eventId = o.eventId) => `/api/events/${eventId}/registration-emails`;
const list = (o: Org, as = o.organiser, eventId = o.eventId) => request(app).get(`${base(o, eventId)}/skipped`).set(headersFor(as));
const sendSkipped = (o: Org, body: object = {}, as = o.organiser, eventId = o.eventId) =>
  request(app).post(`${base(o, eventId)}/send-skipped`).set(headersFor(as)).send(body);
const quoteSkipped = (o: Org, body: object = {}, as = o.organiser) =>
  request(app).post(`${base(o)}/send-skipped/quote`).set(headersFor(as)).send(body);
const credits = async (o: Org) => (await request(app).get('/api/credits').set(headersFor(o.organiser))).body.data;
const rowsOf = (o: Org) => prisma.messageCreditShortfall.findMany({ where: { tenantId: o.tenantId }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] });
const usesOf = (o: Org) => prisma.messageCreditUse.findMany({ where: { tenantId: o.tenantId }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] });
const sum = (rows: { quantity: number }[]) => rows.reduce((n, r) => n + r.quantity, 0);
const emailsTo = (to: string) => sentEmails().filter((m) => m.to === to);

beforeAll(() => {
  acceptAllEmails();
});

beforeEach(() => {
  installFirebaseMock();
  clearSentEmails();
});

afterEach(() => {
  acceptAllEmails();
});

afterAll(async () => {
  await deleteCustomTierFixtures({ tenantIds, customTierIds });
  await cleanupPublicEventFixtures();
}, 180_000);

describe('the migration', () => {
  it('is additive: a new enum, nullable columns and indexes', async () => {
    const { readFileSync } = await import('fs');
    const sql = readFileSync('prisma/migrations/20261216160500_ticket_14_round_5b_skipped_emails/migration.sql', 'utf8');
    const statements = sql.split('\n').filter((l) => l.trim() && !l.trim().startsWith('--'));
    for (const line of statements) expect(line).not.toMatch(/^\s*(DROP|DELETE|UPDATE|TRUNCATE|INSERT)\b|\b(DROP|RENAME|ALTER COLUMN|NOT NULL)\b/i);
  });
});

describe('open versus resolved', () => {
  it('GET /api/credits counts open rows only, in any period; sending and registering again with credits bring it down', async () => {
    const o = await org();
    const aEmail = freshEmail();
    const a = await registrant(o, aEmail);
    await registrant(o, aEmail); // the same guest again: a second row
    const bEmail = freshEmail();
    const b = await registrant(o, bEmail);
    expect(await rowsOf(o)).toHaveLength(3);
    expect((await credits(o)).registrationEmailsSkipped).toBe(3);

    // A row from an earlier period is still owed.
    const [first] = await rowsOf(o);
    await prisma.messageCreditShortfall.update({ where: { id: first!.id }, data: { periodStart: new Date('2025-01-01') } });
    expect((await credits(o)).registrationEmailsSkipped).toBe(3);

    await setEmailCredits(o, 5);
    const sent = await sendSkipped(o, { guestIds: [a.id] });
    expect(sent.status, JSON.stringify(sent.body)).toBe(200);
    expect(sent.body.data).toEqual({ eventId: o.eventId, sent: 1, failed: [], notSendable: [] });
    expect((await credits(o)).registrationEmailsSkipped).toBe(1);
    const rows = await rowsOf(o);
    expect(rows).toHaveLength(3); // resolved, never deleted
    for (const row of rows.filter((r) => r.guestId === a.id)) {
      expect(row).toMatchObject({ resolution: 'SENT', resolvedBy: o.organiser.id });
      expect(row.resolvedAt).toBeInstanceOf(Date);
    }
    expect(rows.find((r) => r.guestId === b.id)).toMatchObject({ resolvedAt: null, resolution: null, resolvedBy: null });

    // B registers again, now with credits: their email goes, and what was
    // owed is resolved (by nobody).
    expect((await register(o.shareToken, { email: bEmail, firstName: 'Thandi' })).body.data.emailSent).toBe(true);
    expect((await rowsOf(o)).find((r) => r.guestId === b.id)).toMatchObject({ resolution: 'SENT', resolvedBy: null });
    expect((await credits(o)).registrationEmailsSkipped).toBe(0);
  }, 60_000);
});

describe('the per-event list', () => {
  it("one entry per guest owed, with name, email and how many were skipped; only this event's", async () => {
    const o = await org();
    const email = freshEmail();
    const a = await registrant(o, email, 'Ayanda');
    await registrant(o, email, 'Ayanda');
    const b = await registrant(o, freshEmail(), 'Bongani');

    // Another public event of the same organisation, with its own.
    const { event: other } = await createEventWithDay(o.tenantId, o.organiser.id);
    const otherToken = `pub-${randomUUID()}`;
    await prisma.event.update({ where: { id: other.id }, data: { visibility: 'PUBLIC', shareToken: otherToken } });
    expect((await register(otherToken, { email: freshEmail() })).status).toBe(201);

    const res = await list(o);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const rows = (await rowsOf(o)).filter((r) => r.eventId === o.eventId);
    expect(res.body.data).toEqual({
      eventId: o.eventId,
      open: 3,
      guests: [
        {
          guestId: a.id, firstName: 'Ayanda', surname: 'Mokoena', email, skippedCount: 2,
          firstSkippedAt: rows[0]!.createdAt.toISOString(), lastSkippedAt: rows[1]!.createdAt.toISOString(),
        },
        {
          guestId: b.id, firstName: 'Bongani', surname: 'Mokoena', email: b.email, skippedCount: 1,
          firstSkippedAt: rows[2]!.createdAt.toISOString(), lastSkippedAt: rows[2]!.createdAt.toISOString(),
        },
      ],
    });
    const otherList = await list(o, o.organiser, other.id);
    expect(otherList.body.data.open).toBe(1);
    expect((await credits(o)).registrationEmailsSkipped).toBe(4);
  }, 60_000);
});

describe('sending', () => {
  it('one email credit and one email per guest owed; their rows resolved; the invite delivered; nothing left to send', async () => {
    const o = await org();
    const aEmail = freshEmail();
    const a = await registrant(o, aEmail);
    await registrant(o, aEmail);
    const b = await registrant(o);
    await setEmailCredits(o, 5);

    const q = await quoteSkipped(o);
    expect(q.status, JSON.stringify(q.body)).toBe(200);
    expect(q.body.data).toEqual({
      eventId: o.eventId,
      guests: 2,
      email: { needed: 2, available: 5, unlimited: false, missing: 0, source: 'CREDITS' },
      fits: true,
      refusal: null,
      notSendable: [],
    });

    const res = await sendSkipped(o);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.data).toMatchObject({ sent: 2, failed: [] });
    expect(emailsTo(aEmail)).toHaveLength(1);
    expect(emailsTo(b.email!)).toHaveLength(1);
    // Their own link: the token of their invite.
    const aInvite = await prisma.invite.findFirstOrThrow({ where: { guestId: a.id } });
    expect(emailsTo(aEmail)[0]!.html).toContain(aInvite.token);

    const uses = await usesOf(o);
    expect(uses).toHaveLength(2);
    for (const use of uses) expect(use).toMatchObject({ channel: 'EMAIL', pool: 'PLAN', reason: 'REGISTRATION', quantity: 1, eventId: o.eventId });
    expect(uses.map((u) => u.guestId).sort()).toEqual([a.id, b.id].sort());
    expect((await rowsOf(o)).every((r) => r.resolution === 'SENT')).toBe(true);
    const invites = await prisma.invite.findMany({ where: { guestId: { in: [a.id, b.id] } } });
    expect(invites.every((i) => i.deliveredAt !== null)).toBe(true);

    expect((await list(o)).body.data).toEqual({ eventId: o.eventId, open: 0, guests: [] });
    const again = await sendSkipped(o);
    expect(again.body.data).toMatchObject({ sent: 0 });
    expect(await usesOf(o)).toHaveLength(2);
  }, 60_000);

  it("a batch that doesn't fit sends nothing: the send's refusal, matched by the quote; with 0, the upgrade one", async () => {
    const o = await org();
    const guests = [await registrant(o), await registrant(o), await registrant(o)];

    const none = await sendSkipped(o);
    expect(none.status).toBe(403);
    expect(none.body.code).toBe('CREDITS_NOT_IN_PLAN');

    await setEmailCredits(o, 2);
    const q = await quoteSkipped(o);
    expect(q.body.data).toMatchObject({ guests: 3, email: { needed: 3, available: 2, missing: 1 }, fits: false });
    const res = await sendSkipped(o);
    expect(res.status).toBe(403);
    expect(res.body.code).toBe('CREDITS_INSUFFICIENT');
    expect(res.body.details).toEqual({ shortages: [{ type: 'EMAIL', channel: 'EMAIL', needed: 3, available: 2, missing: 1, planAllowance: 2 }] });
    expect(res.body.message).toBe(q.body.data.refusal.message);
    expect(res.body.code).toBe(q.body.data.refusal.code);

    expect(sentEmails()).toEqual([]);
    expect(await usesOf(o)).toEqual([]);
    expect((await rowsOf(o)).every((r) => r.resolvedAt === null)).toBe(true);

    // Two of them fit.
    const two = await sendSkipped(o, { guestIds: [guests[0]!.id, guests[1]!.id] });
    expect(two.body.data).toMatchObject({ sent: 2 });
    expect((await list(o)).body.data.guests.map((g: { guestId: string }) => g.guestId)).toEqual([guests[2]!.id]);
  }, 60_000);

  it('an email the provider refuses: its credit back, still owed; the others go', async () => {
    const o = await org();
    const badEmail = freshEmail();
    const bad = await registrant(o, badEmail);
    const good = await registrant(o);
    await setEmailCredits(o, 5);
    failEmailsTo([badEmail], 'Invalid `to` field.');

    const res = await sendSkipped(o);
    expect(res.body.data).toMatchObject({ sent: 1, failed: [bad.id] });
    const uses = await usesOf(o);
    expect(sum(uses)).toBe(1);
    expect(uses.find((u) => u.reason === 'REFUND')).toBeDefined();
    const rows = await rowsOf(o);
    expect(rows.find((r) => r.guestId === bad.id)).toMatchObject({ resolvedAt: null, resolution: null, resolvedBy: null });
    expect(rows.find((r) => r.guestId === good.id)).toMatchObject({ resolution: 'SENT' });
    expect((await credits(o)).registrationEmailsSkipped).toBe(1);
  }, 60_000);

  it('two sends at once: each email goes once and is charged once', async () => {
    const o = await org();
    const email = freshEmail();
    await registrant(o, email);
    await registrant(o);
    await setEmailCredits(o, 10);
    const results = await Promise.all([sendSkipped(o), sendSkipped(o)]);
    expect(results.map((r) => r.status)).toEqual([200, 200]);
    expect(results.reduce((n, r) => n + r.body.data.sent, 0)).toBe(2);
    expect(emailsTo(email)).toHaveLength(1);
    expect(sum(await usesOf(o))).toBe(2);
  }, 60_000);

  it('a guest with no email now is listed but never charged (NO_EMAIL); an id with nothing owed is NOT_SKIPPED', async () => {
    const o = await org();
    const a = await registrant(o);
    await prisma.guest.update({ where: { id: a.id }, data: { email: null } });
    await setEmailCredits(o, 5);
    expect((await list(o)).body.data.guests).toEqual([expect.objectContaining({ guestId: a.id, email: null })]);
    const stranger = randomUUID();
    const res = await sendSkipped(o, { guestIds: [a.id, stranger] });
    expect(res.body.data).toEqual({
      eventId: o.eventId,
      sent: 0,
      failed: [],
      notSendable: [{ guestId: a.id, reason: 'NO_EMAIL' }, { guestId: stranger, reason: 'NOT_SKIPPED' }],
    });
    expect(await usesOf(o)).toEqual([]);
  }, 60_000);
});

describe('removed or declined guests drop out', () => {
  it('removed from the list, or their RSVP a no: resolved, off the list and the count, never sent or charged', async () => {
    const o = await org();
    const removed = await registrant(o);
    const declined = await registrant(o);
    const kept = await registrant(o);

    const del = await request(app).delete(`/api/guests/${removed.id}`).set(headersFor(o.organiser));
    expect(del.status, JSON.stringify(del.body)).toBeLessThan(300);
    await prisma.invite.updateMany({ where: { guestId: declined.id }, data: { status: 'DECLINED' } });

    expect((await credits(o)).registrationEmailsSkipped).toBe(1);
    const rows = await rowsOf(o);
    expect(rows.find((r) => r.guestId === removed.id)).toMatchObject({ resolution: 'GUEST_REMOVED', resolvedBy: null });
    expect(rows.find((r) => r.guestId === declined.id)).toMatchObject({ resolution: 'GUEST_DECLINED', resolvedBy: null });
    expect((await list(o)).body.data.guests.map((g: { guestId: string }) => g.guestId)).toEqual([kept.id]);

    await setEmailCredits(o, 5);
    const res = await sendSkipped(o, { guestIds: [removed.id, declined.id, kept.id] });
    expect(res.body.data).toMatchObject({
      sent: 1,
      notSendable: [{ guestId: removed.id, reason: 'NOT_SKIPPED' }, { guestId: declined.id, reason: 'NOT_SKIPPED' }],
    });
    expect(emailsTo(removed.email!)).toEqual([]);
    expect(emailsTo(declined.email!)).toEqual([]);
    expect((await usesOf(o)).map((u) => u.guestId)).toEqual([kept.id]);
  }, 60_000);

  it('the rule, case by case: archived, gone, another event, no invitation left, an RSVP no, a declined registration', () => {
    const row = { eventId: 'event-1', guestId: 'guest-1' };
    const guest = {
      id: 'guest-1', eventId: 'event-1', firstName: 'A', surname: null, email: 'a@test.invalid',
      isArchived: false, selfRegisteredAt: new Date(), registrationDeclinedAt: null,
      invites: [{ id: 'invite-1', status: 'ACCEPTED' as const }],
    };
    expect(shortfallNoLongerNeeded(row, guest)).toBeNull();
    expect(shortfallNoLongerNeeded(row, { ...guest, isArchived: true })).toBe('GUEST_REMOVED');
    expect(shortfallNoLongerNeeded(row, undefined)).toBe('GUEST_REMOVED');
    expect(shortfallNoLongerNeeded(row, { ...guest, eventId: 'event-2' })).toBe('GUEST_REMOVED');
    expect(shortfallNoLongerNeeded(row, { ...guest, invites: [] })).toBe('GUEST_REMOVED');
    expect(shortfallNoLongerNeeded(row, { ...guest, invites: [{ id: 'invite-1', status: 'DECLINED' as const }] })).toBe('GUEST_DECLINED');
    expect(shortfallNoLongerNeeded(row, { ...guest, isArchived: true, registrationDeclinedAt: new Date() })).toBe('GUEST_DECLINED');
  });

  it('a declined registration is resolved as declined', async () => {
    const o = await org();
    const a = await registrant(o);
    await prisma.guest.update({ where: { id: a.id }, data: { registrationDeclinedAt: new Date(), isArchived: true } });
    expect((await list(o)).body.data.open).toBe(0);
    expect((await rowsOf(o))[0]).toMatchObject({ resolution: 'GUEST_DECLINED' });
  }, 60_000);
});

describe('access', () => {
  it("guest management's roles; another organisation's event is a 404; a bad body is a 422; a cancelled event a 409", async () => {
    const o = await org();
    await registrant(o);
    const eventAdmin = await createActor('EVENT_ADMIN', o.tenantId);
    expect((await list(o, eventAdmin)).status).toBe(200);
    const vendor = await createActor('EVENT_VENDOR', o.tenantId);
    expect((await list(o, vendor)).status).toBe(403);
    expect((await sendSkipped(o, {}, vendor)).status).toBe(403);
    expect((await request(app).get(`${base(o)}/skipped`)).status).toBe(401);

    const other = await org();
    expect((await list(o, other.organiser)).status).toBe(404);
    expect((await sendSkipped(o, {}, other.organiser)).status).toBe(404);
    expect((await quoteSkipped(o, {}, other.organiser)).status).toBe(404);

    const superAdmin = await createActor('SUPER_ADMIN', null);
    try {
      expect((await list(o, superAdmin)).status).toBe(200);
    } finally {
      await prisma.user.delete({ where: { id: superAdmin.id } });
    }

    expect((await sendSkipped(o, { guestIds: [] })).status).toBe(422);
    expect((await quoteSkipped(o, { guestIds: 'x' })).status).toBe(422);

    await prisma.event.update({ where: { id: o.eventId }, data: { status: 'CANCELLED' } });
    const cancelled = await sendSkipped(o);
    expect(cancelled.status).toBe(409);
    expect(cancelled.body.code).toBe('EVENT_CANCELLED');
    expect(await usesOf(o)).toEqual([]);
  }, 60_000);
});
