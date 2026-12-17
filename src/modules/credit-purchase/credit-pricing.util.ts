import { type MessageCreditType } from '@prisma/client';
import { HttpError } from '../../shared/errors/http-error.js';
import { formatRand } from '../payment-reconciliation/payment-mismatch.util.js';
import { MAX_GUESTS_PER_EVENT } from '../guest/guest-ceiling.util.js';

// ─────────────────────────────────────────
//  PRICING EXTRA CREDITS (Ticket 14, Part E; Round 7). Pure.
//
//  Single units, in any mix, from one calculator. Every price, the SMS
//  volume price and every minimum is a super admin setting
//  (CreditPriceSettings, credit-price-settings.service.ts), never code; the
//  defaults below are Part E's numbers and apply until the super admin saves
//  others. Cents, ZAR.
//
//  - SMS: smsUnitCents each (R1.50); smsVolumeUnitCents each (R1.00) for
//    EVERY SMS in an order of smsVolumeMinQuantity (1,000) or more. At least
//    smsMinQuantity (25). One SMS credit is one SMS part.
//  - Email: emailUnitCents each (R0.20). At least emailMinQuantity (50).
//  - Reminder round: reminderRoundGuestCents (R0.10) per guest it may reach,
//    per round. The line at least reminderRoundMinCents (R10).
//  - Announcement pack (ANNOUNCEMENT_PACK_SIZE = 5 announcements):
//    announcementGuestCents (R0.05) per guest per announcement. The line at
//    least announcementPackMinCents (R15).
//  - The whole purchase at least orderMinCents (R20).
//
//  A round or pack is bought for a number of guests (`guests`): each round,
//  and each announcement of a pack, covers a send reaching up to that many
//  (message-credit.service.ts). The order names one guest count per type.
//
//  The backend always prices from the settings: a price sent by the
//  frontend is never read (parseCreditOrder takes quantities and guest
//  counts only).
// ─────────────────────────────────────────

export interface CreditPrices {
  smsUnitCents: number;
  smsVolumeUnitCents: number;
  smsVolumeMinQuantity: number;
  smsMinQuantity: number;
  emailUnitCents: number;
  emailMinQuantity: number;
  reminderRoundGuestCents: number;
  reminderRoundMinCents: number;
  announcementGuestCents: number;
  announcementPackMinCents: number;
  orderMinCents: number;
}

export const DEFAULT_CREDIT_PRICES: CreditPrices = {
  smsUnitCents: 150,
  smsVolumeUnitCents: 100,
  smsVolumeMinQuantity: 1000,
  smsMinQuantity: 25,
  emailUnitCents: 20,
  emailMinQuantity: 50,
  reminderRoundGuestCents: 10,
  reminderRoundMinCents: 1000,
  announcementGuestCents: 5,
  announcementPackMinCents: 1500,
  orderMinCents: 2000,
};

export const CREDIT_PRICE_FIELDS = Object.keys(DEFAULT_CREDIT_PRICES) as (keyof CreditPrices)[];

export const ANNOUNCEMENT_PACK_SIZE = 5;

// Sanity limits on one order (a typo, not a business rule): quantities and
// the guests a round or pack is bought for (the 5,000 guest ceiling an event
// can never pass).
export const MAX_CREDITS_PER_LINE = 100_000;
export const MAX_ROUNDS_OR_PACKS_PER_LINE = 1_000;
export const MAX_GUESTS_PER_ROUND_OR_PACK = MAX_GUESTS_PER_EVENT;

export const CREDIT_ORDER_CODES = {
  // A malformed order (not whole numbers, out of range, nothing to buy).
  INVALID: 'CREDIT_ORDER_INVALID',
  // A line or the whole order below its minimum (details.problems).
  BELOW_MINIMUM: 'CREDIT_ORDER_BELOW_MINIMUM',
  // A line for a feature that is switched off (SMS, announcements).
  NOT_OFFERED: 'CREDIT_ORDER_NOT_OFFERED',
} as const;

export type CreditOrderLineType = 'SMS' | 'EMAIL' | 'REMINDER_ROUND' | 'ANNOUNCEMENT_PACK';

export interface CreditOrder {
  sms: number;
  email: number;
  reminderRounds: { quantity: number; guests: number } | null;
  announcementPacks: { quantity: number; guests: number } | null;
}

export interface PricedLine {
  type: CreditOrderLineType;
  // The ledger type its credits are (an announcement pack: ANNOUNCEMENT).
  creditType: MessageCreditType;
  // What was ordered: SMS, emails, rounds, packs.
  quantity: number;
  // Rounds and packs: the guests each round (each announcement) covers.
  guests: number | null;
  // Credits granted: SMS, emails, rounds, announcements (packs × 5).
  credits: number;
  // The price of one ordered unit (an SMS, an email, a round, a pack).
  unitCents: number;
  // SMS only: the volume price applies.
  volumePrice: boolean;
  totalCents: number;
  // The line's minimum: a quantity (SMS, email) or a total (rounds, packs).
  minimum: { quantity: number | null; totalCents: number | null };
  meetsMinimum: boolean;
}

export interface CreditOrderProblem {
  code: 'LINE_BELOW_MINIMUM' | 'ORDER_BELOW_MINIMUM';
  type: CreditOrderLineType | null;
  message: string;
}

export interface PricedOrder {
  currency: 'ZAR';
  lines: PricedLine[];
  totalCents: number;
  orderMinimumCents: number;
  problems: CreditOrderProblem[];
  // Every minimum met: it can be bought.
  ok: boolean;
}

const invalid = (message: string) => new HttpError(422, message, CREDIT_ORDER_CODES.INVALID);

const count = (raw: unknown, label: string, max: number): number => {
  if (raw === undefined || raw === null || raw === '') return 0;
  if (typeof raw !== 'number' || !Number.isInteger(raw) || raw < 0 || raw > max) {
    throw invalid(`Enter a whole number of ${label} from 0 to ${max.toLocaleString('en-ZA')}.`);
  }
  return raw;
};

const guestsOf = (raw: unknown, label: string): number => {
  if (typeof raw !== 'number' || !Number.isInteger(raw) || raw < 1 || raw > MAX_GUESTS_PER_ROUND_OR_PACK) {
    throw invalid(`Enter how many guests each ${label} is for, from 1 to ${MAX_GUESTS_PER_ROUND_OR_PACK.toLocaleString('en-ZA')}.`);
  }
  return raw;
};

const perGuestLine = (raw: unknown, label: string, plural: string): { quantity: number; guests: number } | null => {
  if (raw === undefined || raw === null) return null;
  if (typeof raw !== 'object' || Array.isArray(raw)) throw invalid(`Send ${plural} as { quantity, guests }.`);
  const { quantity, guests } = raw as Record<string, unknown>;
  const n = count(quantity, plural, MAX_ROUNDS_OR_PACKS_PER_LINE);
  if (n === 0) return null;
  return { quantity: n, guests: guestsOf(guests, label) };
};

// The order from a request body: { sms?, email?, reminderRounds?: {
// quantity, guests }, announcementPacks?: { quantity, guests } }. Anything
// else in the body (a total, a unit price) is ignored. 422 when malformed
// or when nothing is ordered.
export const parseCreditOrder = (body: unknown): CreditOrder => {
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw invalid('Choose the credits to buy.');
  const b = body as Record<string, unknown>;
  const order: CreditOrder = {
    sms: count(b['sms'], 'SMS credits', MAX_CREDITS_PER_LINE),
    email: count(b['email'], 'email credits', MAX_CREDITS_PER_LINE),
    reminderRounds: perGuestLine(b['reminderRounds'], 'reminder round', 'reminder rounds'),
    announcementPacks: perGuestLine(b['announcementPacks'], 'announcement pack', 'announcement packs'),
  };
  if (!order.sms && !order.email && !order.reminderRounds && !order.announcementPacks) throw invalid('Choose the credits to buy.');
  return order;
};

// Prices an order from the settings. Lines in a fixed order: SMS, email,
// reminder rounds, announcement packs (only those ordered).
export const priceCreditOrder = (order: CreditOrder, prices: CreditPrices): PricedOrder => {
  const lines: PricedLine[] = [];
  const problems: CreditOrderProblem[] = [];

  if (order.sms > 0) {
    const volumePrice = order.sms >= prices.smsVolumeMinQuantity;
    const unitCents = volumePrice ? prices.smsVolumeUnitCents : prices.smsUnitCents;
    const meetsMinimum = order.sms >= prices.smsMinQuantity;
    lines.push({
      type: 'SMS', creditType: 'SMS', quantity: order.sms, guests: null, credits: order.sms, unitCents, volumePrice,
      totalCents: order.sms * unitCents, minimum: { quantity: prices.smsMinQuantity, totalCents: null }, meetsMinimum,
    });
    if (!meetsMinimum) problems.push({ code: 'LINE_BELOW_MINIMUM', type: 'SMS', message: `Buy at least ${prices.smsMinQuantity} SMS credits.` });
  }

  if (order.email > 0) {
    const meetsMinimum = order.email >= prices.emailMinQuantity;
    lines.push({
      type: 'EMAIL', creditType: 'EMAIL', quantity: order.email, guests: null, credits: order.email, unitCents: prices.emailUnitCents,
      volumePrice: false, totalCents: order.email * prices.emailUnitCents, minimum: { quantity: prices.emailMinQuantity, totalCents: null }, meetsMinimum,
    });
    if (!meetsMinimum) problems.push({ code: 'LINE_BELOW_MINIMUM', type: 'EMAIL', message: `Buy at least ${prices.emailMinQuantity} email credits.` });
  }

  if (order.reminderRounds) {
    const { quantity, guests } = order.reminderRounds;
    const unitCents = guests * prices.reminderRoundGuestCents;
    const totalCents = quantity * unitCents;
    const meetsMinimum = totalCents >= prices.reminderRoundMinCents;
    lines.push({
      type: 'REMINDER_ROUND', creditType: 'REMINDER_ROUND', quantity, guests, credits: quantity, unitCents, volumePrice: false,
      totalCents, minimum: { quantity: null, totalCents: prices.reminderRoundMinCents }, meetsMinimum,
    });
    if (!meetsMinimum) {
      problems.push({
        code: 'LINE_BELOW_MINIMUM',
        type: 'REMINDER_ROUND',
        message: `Reminder rounds come to at least ${formatRand(prices.reminderRoundMinCents)}; these come to ${formatRand(totalCents)}. Add rounds or guests.`,
      });
    }
  }

  if (order.announcementPacks) {
    const { quantity, guests } = order.announcementPacks;
    const unitCents = ANNOUNCEMENT_PACK_SIZE * guests * prices.announcementGuestCents;
    const totalCents = quantity * unitCents;
    const meetsMinimum = totalCents >= prices.announcementPackMinCents;
    lines.push({
      type: 'ANNOUNCEMENT_PACK', creditType: 'ANNOUNCEMENT', quantity, guests, credits: quantity * ANNOUNCEMENT_PACK_SIZE, unitCents,
      volumePrice: false, totalCents, minimum: { quantity: null, totalCents: prices.announcementPackMinCents }, meetsMinimum,
    });
    if (!meetsMinimum) {
      problems.push({
        code: 'LINE_BELOW_MINIMUM',
        type: 'ANNOUNCEMENT_PACK',
        message: `Announcement packs come to at least ${formatRand(prices.announcementPackMinCents)}; these come to ${formatRand(totalCents)}. Add packs or guests.`,
      });
    }
  }

  const totalCents = lines.reduce((n, line) => n + line.totalCents, 0);
  if (totalCents < prices.orderMinCents) {
    problems.push({
      code: 'ORDER_BELOW_MINIMUM',
      type: null,
      message: `A purchase comes to at least ${formatRand(prices.orderMinCents)}; this one comes to ${formatRand(totalCents)}.`,
    });
  }
  return { currency: 'ZAR', lines, totalCents, orderMinimumCents: prices.orderMinCents, problems, ok: problems.length === 0 };
};

// Two orders asking for the same thing (the pending-checkout reuse rule).
export const sameOrder = (a: CreditOrder, b: CreditOrder): boolean =>
  a.sms === b.sms &&
  a.email === b.email &&
  a.reminderRounds?.quantity === b.reminderRounds?.quantity &&
  a.reminderRounds?.guests === b.reminderRounds?.guests &&
  a.announcementPacks?.quantity === b.announcementPacks?.quantity &&
  a.announcementPacks?.guests === b.announcementPacks?.guests;

// The order back from a purchase's stored lines.
export const orderFromLines = (lines: PricedLine[]): CreditOrder => {
  const of = (type: CreditOrderLineType) => lines.find((l) => l.type === type);
  const rounds = of('REMINDER_ROUND');
  const packs = of('ANNOUNCEMENT_PACK');
  return {
    sms: of('SMS')?.quantity ?? 0,
    email: of('EMAIL')?.quantity ?? 0,
    reminderRounds: rounds ? { quantity: rounds.quantity, guests: rounds.guests ?? 0 } : null,
    announcementPacks: packs ? { quantity: packs.quantity, guests: packs.guests ?? 0 } : null,
  };
};

// "100 SMS, 50 emails, 2 reminder rounds (200 guests each), 1 announcement
// pack (300 guests each)": billing history and alerts.
export const describeLines = (lines: PricedLine[]): string =>
  lines
    .map((l) => {
      switch (l.type) {
        case 'SMS':
          return `${l.quantity} SMS`;
        case 'EMAIL':
          return `${l.quantity} email${l.quantity === 1 ? '' : 's'}`;
        case 'REMINDER_ROUND':
          return `${l.quantity} reminder round${l.quantity === 1 ? '' : 's'} (${l.guests} guests each)`;
        case 'ANNOUNCEMENT_PACK':
          return `${l.quantity} announcement pack${l.quantity === 1 ? '' : 's'} (${l.guests} guests each)`;
      }
    })
    .join(', ');
