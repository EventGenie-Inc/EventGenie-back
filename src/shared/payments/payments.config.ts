import { isValidTicketCommissionBps } from './ticket-commission.util.js';

// ─────────────────────────────────────────
//  PAYMENTS CONFIGURATION
//
//  Reads payment-related environment variables. PAYSTACK_SECRET_KEY is
//  validated eagerly in paystack.client.ts (that one must crash startup
//  — see its own comment). PAYSTACK_PUBLIC_KEY is validated lazily, on
//  first read: it is only ever handed to a frontend, never used in a
//  server-side computation.
//
//  e-velope's ticket commission is NOT read from here any more (Ticket 9,
//  Round A2): it is a plan setting (ticket-commission.util.ts), resolved per
//  event and stored on each order. PLATFORM_COMMISSION_PERCENT is ignored;
//  the app starts with or without it.
// ─────────────────────────────────────────

// Matches a plain non-negative number with at most 2 decimal places —
// e.g. "2", "2.5", "10". Anything else (empty, "2%", "abc") is
// rejected rather than passed to parseFloat, which would silently
// accept garbage like "2abc" as 2.
const PERCENT_PATTERN = /^\d+(\.\d{1,2})?$/;

export const getPaystackPublicKey = (): string => {
  const key = process.env.PAYSTACK_PUBLIC_KEY;
  if (!key) throw new Error('PAYSTACK_PUBLIC_KEY is not defined in .env');
  return key;
};

// ─────────────────────────────────────────
//  TICKET FEES (ticket sales Round A, 2026-11)
//
//  Paystack's South African local card fee, and e-velope's own fixed fee
//  per ticket order, as configuration rather than code: Paystack can change
//  its price or negotiate ours, and a new value is then a setting, not a
//  release. The defaults are Paystack's published local card rate
//  (paystack.com/za/pricing, read 2026-11): 2.9% + R1, VAT exclusive, with
//  South Africa's 15% VAT on top. Read on every calculation, so a change
//  needs no restart beyond the environment's own.
//
//  PAYSTACK_LOCAL_CARD_FEE_PERCENT   "2.9"   (at most 2 decimals)
//  PAYSTACK_LOCAL_CARD_FLAT_FEE_CENTS "100"  (R1.00)
//  PAYSTACK_FEE_VAT_PERCENT          "15"
//  PLATFORM_TICKET_FIXED_FEE_CENTS   "0"     (per order, on top of the commission)
//
//  The commission rate is the caller's: the order's (or, before checkout,
//  the event's) rate from its plan.
// ─────────────────────────────────────────

// Paystack's fee and e-velope's fixed fee: everything but the commission.
export interface PaystackFeeConfig {
  // e-velope's fixed fee per order, in cents.
  platformFixedFeeCents: number;
  // Paystack's percentage, in basis points (2.9% = 290), before VAT.
  paystackFeeBasisPoints: number;
  // Paystack's flat fee per payment, in cents, before VAT.
  paystackFlatFeeCents: number;
  // VAT charged on Paystack's fee, in basis points (15% = 1500).
  paystackVatBasisPoints: number;
}

export interface TicketFeeConfig extends PaystackFeeConfig {
  // e-velope's commission on the ticket subtotal, in basis points (2% = 200):
  // the plan's rate (ticket-commission.util.ts), never the environment's.
  commissionBasisPoints: number;
}

const percentToBasisPoints = (name: string, raw: string): number => {
  if (!PERCENT_PATTERN.test(raw)) {
    throw new Error(`${name} is invalid (got ${JSON.stringify(raw)}): expected a plain non-negative number with at most 2 decimal places, e.g. "2.9".`);
  }
  const [whole, frac = ''] = raw.split('.') as [string, string | undefined];
  return parseInt(whole, 10) * 100 + parseInt(frac.padEnd(2, '0'), 10);
};

const percentFromEnv = (name: string, fallback: string): number => percentToBasisPoints(name, process.env[name]?.trim() || fallback);

const centsFromEnv = (name: string, fallback: number): number => {
  const raw = process.env[name]?.trim();
  if (!raw) return fallback;
  if (!/^\d+$/.test(raw)) throw new Error(`${name} is invalid (got ${JSON.stringify(raw)}): expected a whole number of cents, e.g. "100".`);
  return parseInt(raw, 10);
};

export const DEFAULT_PAYSTACK_LOCAL_CARD_FEE_PERCENT = '2.9';
export const DEFAULT_PAYSTACK_LOCAL_CARD_FLAT_FEE_CENTS = 100;
export const DEFAULT_PAYSTACK_FEE_VAT_PERCENT = '15';
export const DEFAULT_PLATFORM_TICKET_FIXED_FEE_CENTS = 0;

export const getPaystackFeeConfig = (): PaystackFeeConfig => {
  const config: PaystackFeeConfig = {
    platformFixedFeeCents: centsFromEnv('PLATFORM_TICKET_FIXED_FEE_CENTS', DEFAULT_PLATFORM_TICKET_FIXED_FEE_CENTS),
    paystackFeeBasisPoints: percentFromEnv('PAYSTACK_LOCAL_CARD_FEE_PERCENT', DEFAULT_PAYSTACK_LOCAL_CARD_FEE_PERCENT),
    paystackFlatFeeCents: centsFromEnv('PAYSTACK_LOCAL_CARD_FLAT_FEE_CENTS', DEFAULT_PAYSTACK_LOCAL_CARD_FLAT_FEE_CENTS),
    paystackVatBasisPoints: percentFromEnv('PAYSTACK_FEE_VAT_PERCENT', DEFAULT_PAYSTACK_FEE_VAT_PERCENT),
  };
  // Paystack's whole rate, VAT included, must leave something of each rand.
  if (config.paystackFeeBasisPoints * (10_000 + config.paystackVatBasisPoints) >= 10_000 * 10_000) {
    throw new Error('PAYSTACK_LOCAL_CARD_FEE_PERCENT with its VAT is 100% or more: ticket prices could never be grossed up.');
  }
  return config;
};

// The whole fee configuration for one rate: the plan's (or the order's
// stored) commission with the environment's Paystack and fixed fees.
export const getTicketFeeConfig = (commissionBasisPoints: number): TicketFeeConfig => {
  if (!isValidTicketCommissionBps(commissionBasisPoints)) {
    throw new Error(`Ticket commission must be whole basis points from 0 to 1000 (got ${commissionBasisPoints}).`);
  }
  return { ...getPaystackFeeConfig(), commissionBasisPoints };
};
