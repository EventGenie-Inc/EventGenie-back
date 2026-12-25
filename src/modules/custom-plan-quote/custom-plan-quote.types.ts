import { type CustomPlanPriceKind, type CustomPlanQuoteStatus } from '@prisma/client';
import { type PlanLimitKey, type PlanSwitchKey, type PlanValues } from '../subscription-tier-config/effective-plan.util.js';

// ─────────────────────────────────────────
//  CUSTOM PLAN QUOTES (Ticket 22, Round 1) — shapes and codes.
//  Amounts are whole ZAR cents, with no VAT (MashWare (Pty) Ltd is not
//  VAT-registered).
// ─────────────────────────────────────────

// ── The price list ──

export interface CustomPlanPriceView {
  key: string;
  kind: CustomPlanPriceKind;
  label: string;
  // null: unpriced (R0 in the calculator, flagged).
  unitCents: number | null;
  // LIMIT: the unit unitCents is for (1 seat, 100 SMS); FEATURE: always 1.
  unitSize: number;
  updatedAt: Date | null;
}

// PUT /api/admin/custom-plan-prices { prices: [{ key, unitCents, unitSize? }] }:
// only the keys sent change; unitCents null makes one unpriced again.
export interface CustomPlanPriceInput {
  prices?: unknown;
}

// ── The calculator ──

export type LineItemFlag = 'UNPRICED' | 'UNLIMITED' | null;

export interface QuoteLineItem {
  kind: CustomPlanPriceKind;
  key: string;
  label: string;
  // LIMIT: the number asked for (null: unlimited); FEATURE: null.
  quantity: number | null;
  unitSize: number;
  unitCents: number;
  // How many units are charged: ceil(quantity / unitSize); 1 for a feature.
  units: number;
  amountCents: number;
  // UNPRICED: no price for it yet; UNLIMITED: an unlimited limit can't be
  // priced per unit. Either way it counts as R0 here.
  flag: LineItemFlag;
}

// POST /api/admin/custom-plan-quotes/calculate and the send's body.
// requestId: start from that request's ticks and limits; tenantId: from
// scratch for that organisation. features / limits replace the request's
// when sent. finalCents: the price asked (left out: the subtotal);
// adjustmentReason: needed when it differs from the subtotal.
export interface CalculateInput {
  requestId?: unknown;
  tenantId?: unknown;
  features?: unknown;
  limits?: unknown;
  finalCents?: unknown;
  adjustmentReason?: unknown;
}

export interface SendQuoteInput extends CalculateInput {
  // 'YYYY-MM-DD' (the end of that day) or an ISO date-time; left out: 14
  // days from now.
  validUntil?: unknown;
}

export interface Calculation {
  tenantId: string;
  requestId: string | null;
  features: PlanSwitchKey[];
  limits: Partial<Record<PlanLimitKey, number | null>>;
  lineItems: QuoteLineItem[];
  subtotalCents: number;
  finalCents: number;
  adjustmentReason: string | null;
  // Any line counted as R0 for want of a price (UNPRICED or UNLIMITED).
  hasUnpricedItems: boolean;
  currency: 'ZAR';
  // Every plan setting the custom tier would get.
  planSettings: PlanValues;
  // The limits not asked for, which keep the organisation's current plan's
  // values (currentPlanName's), unpriced.
  limitsFromCurrentPlan: PlanLimitKey[];
  currentPlanName: string;
}

// ── Quotes ──

export const OPEN_QUOTE_STATUSES: readonly CustomPlanQuoteStatus[] = ['SENT', 'ACCEPTED'];

export const QUOTE_DEFAULT_VALID_DAYS = 14;
// A valid-until later than this is refused (a typo guard).
export const QUOTE_MAX_VALID_DAYS = 365;
// The most a monthly price may be, R1,000,000 (a typo guard); and the
// least a quote may ask, R1 (Paystack takes no smaller payment).
export const QUOTE_MAX_CENTS = 100_000_000;
export const QUOTE_MIN_CENTS = 100;
export const REASON_MAX_LENGTH = 500;

// History actions (CustomPlanQuoteEvent.action).
export const QUOTE_EVENT_ACTIONS = {
  SENT: 'SENT',
  REPLACED: 'REPLACED',
  WITHDRAWN: 'WITHDRAWN',
  DECLINED: 'DECLINED',
  ACCEPTED: 'ACCEPTED',
  EXPIRED: 'EXPIRED',
  PAYMENT_STARTED: 'PAYMENT_STARTED',
  PAYMENT_FAILED: 'PAYMENT_FAILED',
  PAID: 'PAID',
  // A payment that couldn't be honoured (the quote withdrawn or declined
  // first, a second payment, the wrong amount): nothing granted.
  PAYMENT_NOT_GRANTED: 'PAYMENT_NOT_GRANTED',
  // A full refund or a lost chargeback of its payment.
  PAYMENT_TAKEN_BACK: 'PAYMENT_TAKEN_BACK',
  // Round 3: the monthly invoices of the quote's custom tier (details: the
  // invoice's id and number). Sent, issued as paid (the first month),
  // paid (extended or restored), voided; the grace period and the fall-back.
  INVOICE_SENT: 'INVOICE_SENT',
  INVOICE_ISSUED_PAID: 'INVOICE_ISSUED_PAID',
  INVOICE_PAID: 'INVOICE_PAID',
  INVOICE_VOIDED: 'INVOICE_VOIDED',
  GRACE_STARTED: 'GRACE_STARTED',
  FELL_BACK: 'FELL_BACK',
} as const;

export const CUSTOM_PLAN_QUOTE_CODES = {
  NOT_FOUND: 'CUSTOM_PLAN_QUOTE_NOT_FOUND',
  PRICES_INVALID: 'CUSTOM_PLAN_PRICES_INVALID',
  FEATURES_INVALID: 'CUSTOM_PLAN_QUOTE_FEATURES_INVALID',
  LIMITS_INVALID: 'CUSTOM_PLAN_QUOTE_LIMITS_INVALID',
  // requestId or tenantId (exactly one), unknown, or the internal organisation.
  TARGET_INVALID: 'CUSTOM_PLAN_QUOTE_TARGET_INVALID',
  PRICE_INVALID: 'CUSTOM_PLAN_QUOTE_PRICE_INVALID',
  ADJUSTMENT_REASON_REQUIRED: 'CUSTOM_PLAN_QUOTE_ADJUSTMENT_REASON_REQUIRED',
  VALID_UNTIL_INVALID: 'CUSTOM_PLAN_QUOTE_VALID_UNTIL_INVALID',
  REASON_INVALID: 'CUSTOM_PLAN_QUOTE_REASON_INVALID',
  STATUS_INVALID: 'CUSTOM_PLAN_QUOTE_STATUS_INVALID',
  // The action doesn't fit the quote's state (details: its status).
  NOT_OPEN: 'CUSTOM_PLAN_QUOTE_NOT_OPEN',
  EXPIRED: 'CUSTOM_PLAN_QUOTE_EXPIRED',
  // Only the organisation's tenant admins accept or decline.
  FORBIDDEN: 'CUSTOM_PLAN_QUOTE_FORBIDDEN',
  // A Paystack subscription that will renew: cancel its renewal before
  // accepting (SUBSCRIPTION_RENEWING_MESSAGE).
  SUBSCRIPTION_RENEWING: 'CUSTOM_PLAN_QUOTE_SUBSCRIPTION_RENEWING',
} as const;

export const SUBSCRIPTION_RENEWING_MESSAGE = 'Your subscription renews automatically. Cancel its renewal first, then accept this quote.';
