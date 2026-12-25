import { renderEmail } from '../../shared/messaging/email-layout.js';
import { formatFromHeader, sanitizeDisplayName } from '../../shared/messaging/email-address.util.js';
import { eventSenderAddress, type OutgoingEmail } from '../../shared/messaging/email.engine.js';
import { frontendUrl } from '../../shared/utils/frontend-url.util.js';
import { formatSastDate } from '../../shared/utils/sast-date.util.js';
import { LAUNCH_CONTACT_EMAIL } from '../subscription-tier-config/tier-refusal-wording.util.js';

// ─────────────────────────────────────────
//  THE QUOTE EMAIL (Ticket 22, Round 1): an account email, calm, one job,
//  like the custom tier emails. To the request's contact (else the
//  organisation's address); replies go to e-velope. Amounts are plain ZAR:
//  MashWare (Pty) Ltd is not VAT-registered, so VAT is never mentioned.
//  Button: "View quote" → <FRONTEND_BASE_URL>/billing/custom-plan/quotes/:id.
// ─────────────────────────────────────────

// R1,234.50
export const formatZar = (cents: number): string => {
  const whole = Math.floor(cents / 100).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return `R${whole}.${String(cents % 100).padStart(2, '0')}`;
};

export const buildQuoteSentEmail = (input: {
  to: string;
  contactName: string | null;
  organisationName: string;
  quoteId: string;
  number: string;
  items: { label: string; quantity: number | null }[];
  monthlyCents: number;
  validUntil: Date;
}): OutgoingEmail => {
  const organisation = sanitizeDisplayName(input.organisationName, 80) || 'your organisation';
  const subject = `Your custom plan quote ${input.number}`;
  // South African time (Round 3): the valid-until is a moment.
  const until = formatSastDate(input.validUntil);
  const { html, text } = renderEmail({
    subject,
    preheader: `${formatZar(input.monthlyCents)} a month, valid until ${until}.`,
    blocks: [
      { kind: 'title', text: `Your custom plan quote ${input.number}` },
      {
        kind: 'paragraph',
        text: `${input.contactName ? `Hi ${input.contactName}, here` : 'Here'}'s the custom plan we've put together for ${input.organisationName}.`,
      },
      {
        kind: 'details',
        groups: [
          {
            heading: 'Your plan includes',
            lines: input.items.length
              ? input.items.map((i) => (i.quantity === null ? i.label : `${i.label}: ${i.quantity.toLocaleString('en-ZA')}`))
              : ['The plan settings shown in the app'],
          },
          { heading: 'Price', lines: [`${formatZar(input.monthlyCents)} a month`, `Valid until ${until}`] },
        ],
      },
      { kind: 'paragraph', text: "Open the quote to accept it and pay for the first month. Your plan starts as soon as we've received payment." },
      { kind: 'button', label: 'View quote', href: frontendUrl(`/billing/custom-plan/quotes/${input.quoteId}`) },
      { kind: 'paragraph', text: `Questions? Reply to this email, or write to ${LAUNCH_CONTACT_EMAIL}.`, muted: true },
    ],
    reason: `You received this because e-velope prepared a custom plan quote for ${organisation}.`,
  });
  return { to: input.to, from: formatFromHeader('e-velope', eventSenderAddress()), replyTo: LAUNCH_CONTACT_EMAIL, subject, html, text };
};

// ─────────────────────────────────────────
//  REFUND NEEDED (Ticket 22, Round 1): a quote payment that granted nothing
//  (the quote was withdrawn or declined while its checkout was open) or a
//  second payment for a quote already paid. The wording of the payment alert
//  (payment-alert.service.ts: ADMIN_EMAIL, ADMIN_CC_EMAILS in CC, after
//  commit): the organisation, the quote number, the amount, Paystack's
//  reference and "Refund needed".
// ─────────────────────────────────────────
export const buildQuoteRefundAlert = (input: {
  why: 'WITHDRAWN' | 'DECLINED' | 'ALREADY_PAID';
  organisationName: string;
  tenantId: string;
  number: string;
  amountCents: number;
  reference: string;
  // The quote's earlier payment, for a second one.
  earlierReference?: string | null;
}) => {
  const organisation = sanitizeDisplayName(input.organisationName, 80) || 'Unknown organisation';
  const what =
    input.why === 'ALREADY_PAID'
      ? `Custom plan quote ${input.number} was already paid, so this second payment granted nothing.`
      : `Custom plan quote ${input.number} was ${input.why.toLowerCase()} before this payment arrived, so nothing was granted.`;
  return {
    subject: `Refund needed: custom plan quote ${input.number} (${organisation})`,
    lines: [`Refund needed. ${what}`, "Refund it from Paystack's dashboard (Transactions → the payment → Refund)."],
    facts: [
      `Organisation: ${organisation}`,
      `Quote: ${input.number}`,
      `Amount: ${formatZar(input.amountCents)}`,
      `Paystack reference: ${input.reference}`,
      ...(input.why === 'ALREADY_PAID' ? [`Paid earlier: ${input.earlierReference ?? 'unknown'}`] : []),
      `Tenant: ${input.tenantId}`,
    ],
  };
};
