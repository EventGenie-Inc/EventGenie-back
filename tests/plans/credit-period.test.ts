import { describe, it, expect } from 'vitest';
import {
  addCalendarMonths,
  creditPeriodFrom,
  resolveCreditPeriod,
  resolveCreditPeriodAnchor,
  type CreditPeriodTenant,
} from '../../src/modules/subscription-tier-config/credit-period.util.js';

// ─────────────────────────────────────────
//  Ticket 14, Round 1: the credit period (credit-period.util.ts)
//
//  Pure: one month long, turning on the anchor's day of the month and time
//  in South African time (UTC+2), a missing day being the month's last,
//  always counted from the anchor. The anchor: a paid plan's or a current
//  custom tier's stored date, otherwise (Free) the sign-up date.
// ─────────────────────────────────────────

const d = (iso: string) => new Date(iso);
// "YYYY-MM-DD HH:mm" in South African time, as an instant.
const sast = (local: string) => new Date(`${local.replace(' ', 'T')}:00+02:00`);
const period = (anchor: string, at: string) => {
  const p = creditPeriodFrom(sast(anchor), sast(at));
  return { start: p.start.toISOString(), end: p.end.toISOString() };
};
const span = (start: string, end: string) => ({ start: sast(start).toISOString(), end: sast(end).toISOString() });

const tenant = (over: Partial<CreditPeriodTenant> = {}): CreditPeriodTenant => ({
  subscriptionTier: 'FREE',
  subscriptionCancelAtPeriodEnd: false,
  subscriptionCurrentPeriodEnd: null,
  subscriptionGraceStartedAt: null,
  customTierId: null,
  customTierEndsAt: null,
  onceOffTier: null,
  onceOffStartsAt: null,
  onceOffEndsAt: null,
  createdAt: d('2026-03-10T08:00:00Z'),
  creditPeriodAnchorAt: null,
  ...over,
});

describe('periods from an anchor', () => {
  it('mid-month: from the anchor day to the same day next month, at the anchor\'s time', () => {
    expect(period('2026-03-10 10:00', '2026-12-09 17:00')).toEqual(span('2026-11-10 10:00', '2026-12-10 10:00'));
    // Exactly at a boundary: the new period (end is exclusive).
    expect(period('2026-03-10 10:00', '2026-12-10 10:00')).toEqual(span('2026-12-10 10:00', '2027-01-10 10:00'));
    // A moment before it: still the old one.
    expect(period('2026-03-10 10:00', '2026-12-10 09:59')).toEqual(span('2026-11-10 10:00', '2026-12-10 10:00'));
  });

  it('the 31st: the month\'s last day where it has none, counted from the anchor each time', () => {
    expect(period('2026-01-31 09:00', '2026-02-15 12:00')).toEqual(span('2026-01-31 09:00', '2026-02-28 09:00'));
    expect(period('2026-01-31 09:00', '2026-03-01 12:00')).toEqual(span('2026-02-28 09:00', '2026-03-31 09:00'));
    // Back to the 31st in March, never stuck on the 28th.
    expect(period('2026-01-31 09:00', '2026-04-05 12:00')).toEqual(span('2026-03-31 09:00', '2026-04-30 09:00'));
    expect(period('2026-01-31 09:00', '2026-05-30 12:00')).toEqual(span('2026-04-30 09:00', '2026-05-31 09:00'));
  });

  it('February: the 29th in a leap year, the 28th otherwise; an anchor on the 29th or 30th the same', () => {
    expect(period('2027-12-31 09:00', '2028-02-10 12:00')).toEqual(span('2028-01-31 09:00', '2028-02-29 09:00'));
    expect(period('2028-02-29 09:00', '2029-02-15 12:00')).toEqual(span('2029-01-29 09:00', '2029-02-28 09:00'));
    expect(period('2028-02-29 09:00', '2029-03-15 12:00')).toEqual(span('2029-02-28 09:00', '2029-03-29 09:00'));
    expect(period('2026-01-30 09:00', '2026-03-10 12:00')).toEqual(span('2026-02-28 09:00', '2026-03-30 09:00'));
  });

  it('days are South African: a sign-up at 01:00 on the 1st (23:00 UTC the day before) turns on the 1st', () => {
    const anchor = d('2026-01-31T23:00:00Z'); // 1 Feb 01:00 SAST
    const p = creditPeriodFrom(anchor, d('2026-03-01T22:30:00Z')); // 2 Mar 00:30 SAST
    expect(p.start).toEqual(sast('2026-03-01 01:00'));
    expect(p.end).toEqual(sast('2026-04-01 01:00'));
  });

  it('days are South African: a sign-up at 01:00 on 1 May (30 Apr in UTC) renews on 1 Jun, not 30 May', () => {
    const anchor = d('2026-04-30T23:00:00Z'); // 1 May 01:00 SAST
    const p = creditPeriodFrom(anchor, d('2026-05-15T10:00:00Z'));
    expect(p.start).toEqual(sast('2026-05-01 01:00'));
    expect(p.end).toEqual(sast('2026-06-01 01:00'));
  });

  it('the exact start instant belongs to the new period, and one millisecond before to the old', () => {
    const anchor = sast('2026-01-10 10:00');
    const at = creditPeriodFrom(anchor, sast('2026-03-10 10:00'));
    expect(at.start).toEqual(sast('2026-03-10 10:00'));
    const before = creditPeriodFrom(anchor, new Date(sast('2026-03-10 10:00').getTime() - 1));
    expect(before.start).toEqual(sast('2026-02-10 10:00'));
    expect(before.end).toEqual(sast('2026-03-10 10:00'));
  });

  it('an anchor in the future (a paid plan\'s next billing date): the same periods, counted back', () => {
    expect(period('2027-02-17 08:00', '2026-12-09 17:00')).toEqual(span('2026-11-17 08:00', '2026-12-17 08:00'));
    expect(period('2027-01-31 08:00', '2026-12-09 17:00')).toEqual(span('2026-11-30 08:00', '2026-12-31 08:00'));
  });

  it('back-to-back over two years: every period starts where the last ended, each one month', () => {
    const anchor = sast('2026-01-31 09:00');
    let at = anchor;
    for (let i = 0; i < 24; i++) {
      const p = creditPeriodFrom(anchor, at);
      expect(p.start).toEqual(at);
      expect(p.end.getTime()).toBeGreaterThan(p.start.getTime());
      expect(p.end).toEqual(addCalendarMonths(anchor, i + 1));
      at = p.end;
    }
  });
});

describe('the organisation\'s anchor', () => {
  it('Free: the sign-up date, whatever is stored (a plan or tier that has ended needs no write)', () => {
    const free = tenant({ creditPeriodAnchorAt: d('2026-07-22T08:00:00Z') });
    expect(resolveCreditPeriodAnchor(free)).toEqual(free.createdAt);
  });

  it('a paid plan: the stored billing date; missing, the sign-up date', () => {
    const anchor = d('2027-02-17T06:00:00Z');
    const paid = tenant({ subscriptionTier: 'CELEBRATE', subscriptionCurrentPeriodEnd: d('2027-02-17T06:00:00Z'), creditPeriodAnchorAt: anchor });
    expect(resolveCreditPeriodAnchor(paid, d('2026-12-09T15:00:00Z'))).toEqual(anchor);
    expect(resolveCreditPeriodAnchor({ ...paid, creditPeriodAnchorAt: null }, d('2026-12-09T15:00:00Z'))).toEqual(paid.createdAt);
  });

  it('a lapsed paid plan (past its end and the grace): Free again, the sign-up date', () => {
    const lapsed = tenant({
      subscriptionTier: 'CELEBRATE',
      subscriptionCancelAtPeriodEnd: true,
      subscriptionCurrentPeriodEnd: d('2026-11-01T00:00:00Z'),
      creditPeriodAnchorAt: d('2026-10-01T00:00:00Z'),
    });
    expect(resolveCreditPeriodAnchor(lapsed, d('2026-12-09T15:00:00Z'))).toEqual(lapsed.createdAt);
  });

  it('a custom tier while current: the stored assignment date; after its end: the sign-up date', () => {
    const assigned = d('2026-06-20T10:00:00Z');
    const onTier = tenant({ customTierId: 'tier', customTierEndsAt: d('2027-01-01T00:00:00Z'), creditPeriodAnchorAt: assigned });
    expect(resolveCreditPeriodAnchor(onTier, d('2026-12-09T15:00:00Z'))).toEqual(assigned);
    expect(resolveCreditPeriodAnchor(onTier, d('2027-01-02T00:00:00Z'))).toEqual(onTier.createdAt);
  });

  it('an annual plan: monthly periods on the billing day, not one a year', () => {
    const annual = tenant({
      subscriptionTier: 'ELEVATE',
      subscriptionCurrentPeriodEnd: sast('2027-08-15 08:00'),
      creditPeriodAnchorAt: sast('2027-08-15 08:00'),
    });
    const p = resolveCreditPeriod(annual, sast('2026-12-09 17:00'));
    expect(p.start).toEqual(sast('2026-11-15 08:00'));
    expect(p.end).toEqual(sast('2026-12-15 08:00'));
    const next = resolveCreditPeriod(annual, sast('2026-12-20 12:00'));
    expect(next.start).toEqual(sast('2026-12-15 08:00'));
    expect(next.end).toEqual(sast('2027-01-15 08:00'));
  });

  it('Free counted from sign-up, mid-month', () => {
    const free = tenant({ createdAt: sast('2026-03-10 10:00') });
    expect(resolveCreditPeriod(free, sast('2026-12-09 17:00'))).toMatchObject({ start: sast('2026-11-10 10:00'), end: sast('2026-12-10 10:00') });
  });
});
