import { type PaymentProduct } from '../payment-reconciliation/payment-mismatch.util.js';

// The payment a refund or chargeback is about, found by our reference or
// Paystack's transaction id.
export interface OriginalPayment {
  product: PaymentProduct;
  tenantId: string | null;
  eventId: string | null;
  relatedType: string;
  relatedId: string;
  reference: string | null;
  transactionId: string | null;
  // What was paid, in cents: a refund of at least this much is full.
  paidCents: number;
  currency: string;
  // The SUBSCRIPTION_CHARGE_SUCCEEDED ledger row, for a subscription.
  ledgerEntryId: string | null;
  // A subscription payment that granted nothing (PAYMENT_DUPLICATE or
  // PAYMENT_AMOUNT_MISMATCH): taking it back changes nothing.
  grantedNothing?: boolean;
}

// What taking a payment back did (REFUND_ISSUED / DISPUTE_LOST payload).
export type TakeBackEffect =
  | 'PASS_REMOVED'
  | 'PASS_LOWERED'
  | 'PASS_UNCHANGED'
  | 'SMS_CREDITS_REMOVED'
  | 'SUBSCRIPTION_ENDED'
  | 'SUBSCRIPTION_NOT_CURRENT_CHARGE'
  | 'NOTHING_WAS_GRANTED'
  | 'ALREADY_TAKEN_BACK'
  | 'TICKET_NOT_CHANGED'
  // A ticket order (ticket sales Round B): its valid tickets voided.
  | 'TICKETS_VOIDED'
  // Extra credits (Ticket 14, Round 7): what was left of them removed.
  | 'CREDITS_REMOVED'
  // A once-off (Ticket 14, Round 8): its days taken away. ENDED: it was the
  // one in force and has stopped now. SHORTENED: an extension's days were
  // taken away (the earlier days stay). NOT_CURRENT: already over or
  // replaced, so nothing in force changed.
  | 'ONCE_OFF_ENDED'
  | 'ONCE_OFF_SHORTENED'
  | 'ONCE_OFF_NOT_CURRENT'
  // A custom plan quote's payment (Ticket 22). ENDED: the custom tier it made
  // was the one in force and has stopped now. NOT_CURRENT: it had already
  // ended or been replaced.
  | 'CUSTOM_PLAN_ENDED'
  | 'CUSTOM_PLAN_NOT_CURRENT'
  // A monthly invoice's payment (Round 3): the month it paid for taken back
  // (the plan's end date moved back to that month's start, or to now), when
  // it was the latest paid month; otherwise CUSTOM_PLAN_NOT_CURRENT.
  | 'CUSTOM_PLAN_MONTH_TAKEN_BACK'
  | 'PARTIAL_RECORDED_ONLY';

export interface TakeBackResult {
  effect: TakeBackEffect;
  details: Record<string, unknown>;
}
