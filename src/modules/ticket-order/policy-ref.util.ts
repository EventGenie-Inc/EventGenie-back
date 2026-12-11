import crypto from 'crypto';
import { frontendUrl } from '../../shared/utils/frontend-url.util.js';

// ─────────────────────────────────────────
//  THE REFUND POLICY REFERENCE (Ticket 9, Round B)
//
//  "RP-7QK4-M2XP-9HTA": an order's public reference for the page showing
//  the refund and cancellation policy it was sold under, printed on each
//  ticket and linked from the confirmation email. It opens that page and
//  nothing else: never the order (that needs the signed order token), never
//  a ticket, never a check-in (the door takes only a signed pass, and the
//  door list never carries it). Random, set at checkout, unique.
//  Not the ticket number: that one a door person can look up by hand.
// ─────────────────────────────────────────

// No 0/O, 1/I/L. 31^12 ≈ 8·10^17.
const ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
const SHAPE = /^RP-[A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4}$/;

export const newPolicyRef = (): string => {
  const chars = [...crypto.randomBytes(12)].map((b) => ALPHABET[b % ALPHABET.length]).join('');
  return `RP-${chars.slice(0, 4)}-${chars.slice(4, 8)}-${chars.slice(8)}`;
};

// The reference as typed or pasted (any case, spaces around); null if it
// can't be one.
export const normalisePolicyRef = (raw: unknown): string | null => {
  if (typeof raw !== 'string') return null;
  const ref = raw.trim().toUpperCase();
  return SHAPE.test(ref) ? ref : null;
};

export const refundPolicyLink = (policyRef: string): string =>
  frontendUrl(`/tickets/refund-policy?ref=${encodeURIComponent(policyRef)}`);
