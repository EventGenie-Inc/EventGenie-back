import { renderEmail, type EmailBlock } from '../../shared/messaging/email-layout.js';
import { formatFromHeader, sanitizeDisplayName } from '../../shared/messaging/email-address.util.js';
import { eventSenderAddress, type OutgoingEmail, type OutgoingEmailWithImages } from '../../shared/messaging/email.engine.js';
import { adminRecipients } from '../../shared/messaging/admin-recipients.util.js';
import { frontendUrl } from '../../shared/utils/frontend-url.util.js';
import { formatSastDate, formatSastDateTime } from '../../shared/utils/sast-date.util.js';
import { LAUNCH_CONTACT_EMAIL } from '../subscription-tier-config/tier-refusal-wording.util.js';
import { formatZar } from '../custom-plan-quote/custom-plan-quote-email.util.js';
import { type PaymentAlertOverride } from '../payment-reconciliation/payment-mismatch.util.js';

// ─────────────────────────────────────────
//  CUSTOM PLAN BILLING EMAILS (Ticket 22, Round 3)
//
//  Account emails, calm, one job each, like the quote email. Plain ZAR,
//  never VAT; dates South African. To the organisation's tenant admins (and,
//  for an invoice or receipt, the billing contact), one email each:
//   - the invoice (its PDF attached; "Pay invoice" opens the pay link, a
//     page that goes straight to Paystack, no sign-in needed);
//   - the receipt, once paid (the PAID invoice attached);
//   - 3 days before the end date, unpaid; when the grace period starts;
//     on its last day.
//  To the admin addresses (ADMIN_EMAIL, ADMIN_CC_EMAILS in CC): grace
//  started, and an organisation falling back to the plan underneath.
// ─────────────────────────────────────────

export const invoiceViewUrl = (invoiceId: string): string => frontendUrl(`/billing/custom-plan/invoices/${invoiceId}`);
export const invoicePayUrl = (payToken: string): string => frontendUrl(`/pay/invoice/${payToken}`);

const from = (): string => formatFromHeader('e-velope', eventSenderAddress());
const reasonFor = (organisationName: string): string =>
  `You received this because you look after ${sanitizeDisplayName(organisationName, 80) || 'your organisation'}'s custom plan on e-velope.`;
const contactLine: EmailBlock = { kind: 'paragraph', text: `Questions? Reply to this email, or write to ${LAUNCH_CONTACT_EMAIL}.`, muted: true };

export interface OpenInvoiceFacts {
  id: string;
  number: string;
  amountCents: number;
  dueAt: Date;
}

const invoiceBlocks = (invoice: OpenInvoiceFacts | null): EmailBlock[] =>
  invoice
    ? [
        { kind: 'details', groups: [{ heading: `Invoice ${invoice.number}`, lines: [`${formatZar(invoice.amountCents)}`, `Due ${formatSastDate(invoice.dueAt)}`] }] },
        { kind: 'button', label: 'Pay invoice', href: invoiceViewUrl(invoice.id) },
      ]
    : [{ kind: 'paragraph', text: "We'll send your invoice for the next month. If you haven't received it, reply to this email." }];

const accountEmail = (to: string, subject: string, preheader: string, blocks: EmailBlock[], organisationName: string): OutgoingEmail => {
  const { html, text } = renderEmail({ subject, preheader, blocks: [...blocks, contactLine], reason: reasonFor(organisationName) });
  return { to, from: from(), replyTo: LAUNCH_CONTACT_EMAIL, subject, html, text };
};

// ── The invoice ──
export const buildInvoiceEmail = (input: {
  to: string;
  organisationName: string;
  invoiceId: string;
  number: string;
  amountCents: number;
  periodStart: Date;
  periodEnd: Date;
  dueAt: Date;
  payToken: string;
  pdf: Buffer;
}): OutgoingEmailWithImages => {
  const subject = `Invoice ${input.number} for your custom plan`;
  const email = accountEmail(
    input.to,
    subject,
    `${formatZar(input.amountCents)}, due ${formatSastDate(input.dueAt)}.`,
    [
      { kind: 'title', text: `Invoice ${input.number}` },
      { kind: 'paragraph', text: `Here's the invoice for ${input.organisationName}'s custom plan for the next month. It's attached as a PDF.` },
      {
        kind: 'details',
        groups: [
          { heading: 'Amount', lines: [formatZar(input.amountCents)] },
          { heading: 'Period', lines: [`${formatSastDate(input.periodStart)} to ${formatSastDate(input.periodEnd)}`] },
          { heading: 'Due', lines: [formatSastDate(input.dueAt)] },
        ],
      },
      { kind: 'button', label: 'Pay invoice', href: invoicePayUrl(input.payToken) },
      { kind: 'paragraph', text: 'Pay by the due date to keep your plan running without a break.' },
    ],
    input.organisationName
  );
  return { ...email, attachments: [{ filename: `${input.number}.pdf`, contentType: 'application/pdf', content: input.pdf }] };
};

// ── The receipt ──
export const buildReceiptEmail = (input: {
  to: string;
  organisationName: string;
  number: string;
  amountCents: number;
  paidAt: Date;
  planRunsTo: Date;
  restored: boolean;
  pdf: Buffer;
}): OutgoingEmailWithImages => {
  const subject = `Receipt: invoice ${input.number} paid`;
  const email = accountEmail(
    input.to,
    subject,
    `${formatZar(input.amountCents)} received. Your plan runs to ${formatSastDate(input.planRunsTo)}.`,
    [
      { kind: 'title', text: 'Payment received' },
      {
        kind: 'paragraph',
        text: input.restored
          ? `Thank you. We've received ${formatZar(input.amountCents)} for invoice ${input.number}, and ${input.organisationName}'s custom plan is back, with everything as it was.`
          : `Thank you. We've received ${formatZar(input.amountCents)} for invoice ${input.number}.`,
      },
      { kind: 'details', groups: [{ heading: null, lines: [`Paid on ${formatSastDate(input.paidAt)}`, `Your plan runs to ${formatSastDate(input.planRunsTo)}`] }] },
      { kind: 'paragraph', text: 'The paid invoice is attached.' },
    ],
    input.organisationName
  );
  return { ...email, attachments: [{ filename: `${input.number}.pdf`, contentType: 'application/pdf', content: input.pdf }] };
};

// ── The reminders ──
export const buildDueSoonEmail = (input: { to: string; organisationName: string; endsAt: Date; invoice: OpenInvoiceFacts | null }): OutgoingEmail =>
  accountEmail(
    input.to,
    `Your custom plan's next month is due on ${formatSastDate(input.endsAt)}`,
    `Pay by ${formatSastDate(input.endsAt)} to keep your plan running.`,
    [
      { kind: 'title', text: 'Your next month is due soon' },
      { kind: 'paragraph', text: `${input.organisationName}'s custom plan is paid up to ${formatSastDate(input.endsAt)}. Pay for the next month by then to keep it running without a break.` },
      ...invoiceBlocks(input.invoice),
    ],
    input.organisationName
  );

export const buildGraceStartedEmail = (input: { to: string; organisationName: string; graceEndsAt: Date; invoice: OpenInvoiceFacts | null }): OutgoingEmail =>
  accountEmail(
    input.to,
    'Your custom plan is unpaid',
    `Pay by ${formatSastDate(input.graceEndsAt)} to keep your plan.`,
    [
      { kind: 'title', text: 'Your custom plan is unpaid' },
      {
        kind: 'paragraph',
        text: `We haven't received payment for ${input.organisationName}'s next month. Your plan keeps running until ${formatSastDate(input.graceEndsAt)}. If it's still unpaid then, your account moves to the plan underneath, with its limits, until you pay.`,
      },
      ...invoiceBlocks(input.invoice),
    ],
    input.organisationName
  );

export const buildGraceLastDayEmail = (input: { to: string; organisationName: string; graceEndsAt: Date; invoice: OpenInvoiceFacts | null }): OutgoingEmail =>
  accountEmail(
    input.to,
    'Last day to pay for your custom plan',
    `Your plan ends on ${formatSastDate(input.graceEndsAt)} unless it's paid.`,
    [
      { kind: 'title', text: 'Last day to pay' },
      {
        kind: 'paragraph',
        text: `${input.organisationName}'s custom plan ends on ${formatSastDate(input.graceEndsAt)} unless it's paid. Nothing is deleted: when you pay, the plan comes back as it was.`,
      },
      ...invoiceBlocks(input.invoice),
    ],
    input.organisationName
  );

// ── To the admin addresses ──
const adminEmail = (subject: string, lines: string[], facts: string[]): OutgoingEmail | null => {
  const recipients = adminRecipients();
  if (!recipients) return null;
  const fullSubject = `[e-velope billing] ${subject}`;
  const { html, text } = renderEmail({
    subject: fullSubject,
    preheader: lines[0] ?? subject,
    blocks: [
      { kind: 'title', text: subject },
      ...lines.map((l) => ({ kind: 'paragraph' as const, text: l })),
      { kind: 'details', groups: [{ heading: null, lines: facts }] },
      { kind: 'button', label: 'Open the organisation', href: frontendUrl('/admin/tenants') },
    ],
    reason: 'You received this because this address receives e-velope billing alerts.',
  });
  return { to: recipients.to, ...(recipients.cc.length ? { cc: recipients.cc } : {}), from: formatFromHeader('e-velope billing', eventSenderAddress()), subject: fullSubject, html, text };
};

export const buildAdminGraceStartedEmail = (input: {
  organisationName: string;
  tenantId: string;
  tierName: string;
  endsAt: Date;
  graceEndsAt: Date;
  invoice: { number: string; amountCents: number } | null;
}): OutgoingEmail | null => {
  const organisation = sanitizeDisplayName(input.organisationName, 80) || 'Unknown organisation';
  return adminEmail(
    `Grace period started: ${organisation}`,
    [`${organisation}'s custom plan wasn't paid by its end date. It keeps the plan until ${formatSastDate(input.graceEndsAt)}, then falls back to the plan underneath.`],
    [
      `Organisation: ${organisation}`,
      `Custom plan: ${input.tierName}`,
      `Paid up to: ${formatSastDate(input.endsAt)}`,
      `Grace ends: ${formatSastDate(input.graceEndsAt)}`,
      input.invoice ? `Open invoice: ${input.invoice.number} (${formatZar(input.invoice.amountCents)})` : 'Open invoice: none sent',
      `Tenant: ${input.tenantId}`,
    ]
  );
};

// Levy, 25 Dec: the 3-day reminder ran with no invoice sent for the next
// period.
export const buildAdminInvoiceNotSentEmail = (input: {
  organisationName: string;
  tenantId: string;
  tierName: string;
  endsAt: Date;
}): OutgoingEmail | null => {
  const organisation = sanitizeDisplayName(input.organisationName, 80) || 'Unknown organisation';
  return adminEmail(
    `Invoice not sent yet for ${organisation}`,
    [`Invoice not sent yet for ${organisation}; its custom plan ends on ${formatSastDate(input.endsAt)} (SAST).`],
    [`Organisation: ${organisation}`, `Custom plan: ${input.tierName}`, `Ends: ${formatSastDateTime(input.endsAt)} (SAST)`, `Tenant: ${input.tenantId}`]
  );
};

export const buildAdminFellBackEmail = (input: {
  organisationName: string;
  tenantId: string;
  tierName: string;
  graceEndsAt: Date;
  planUnderneath: string;
  invoice: { number: string } | null;
}): OutgoingEmail | null => {
  const organisation = sanitizeDisplayName(input.organisationName, 80) || 'Unknown organisation';
  return adminEmail(
    `Custom plan ended: ${organisation}`,
    [`${organisation}'s grace period ended unpaid on ${formatSastDate(input.graceEndsAt)}, so it's on ${input.planUnderneath} now. Nothing was deleted: paying restores the custom plan for a month.`],
    [
      `Organisation: ${organisation}`,
      `Custom plan: ${input.tierName}`,
      `Now on: ${input.planUnderneath}`,
      input.invoice ? `Open invoice: ${input.invoice.number}` : 'Open invoice: none',
      `Tenant: ${input.tenantId}`,
    ]
  );
};

// ── Refund needed (the payment alert's wording, as Round 1's quotes) ──
export const buildInvoiceRefundAlert = (input: {
  why: 'ALREADY_PAID' | 'VOID' | 'PLAN_CHANGED';
  organisationName: string;
  tenantId: string;
  number: string;
  amountCents: number;
  reference: string;
  earlierReference?: string | null;
}): PaymentAlertOverride => {
  const organisation = sanitizeDisplayName(input.organisationName, 80) || 'Unknown organisation';
  const what =
    input.why === 'ALREADY_PAID'
      ? `Invoice ${input.number} was already paid, so this second payment granted nothing.`
      : input.why === 'VOID'
        ? `Invoice ${input.number} was void before this payment arrived, so nothing was granted.`
        : `Invoice ${input.number} is for a custom plan the organisation is no longer on, so nothing was granted.`;
  return {
    subject: `Refund needed: invoice ${input.number} (${organisation})`,
    lines: [`Refund needed. ${what}`, "Refund it from Paystack's dashboard (Transactions → the payment → Refund)."],
    facts: [
      `Organisation: ${organisation}`,
      `Invoice: ${input.number}`,
      `Amount: ${formatZar(input.amountCents)}`,
      `Paystack reference: ${input.reference}`,
      ...(input.why === 'ALREADY_PAID' ? [`Paid earlier: ${input.earlierReference ?? 'unknown'}`] : []),
      `Tenant: ${input.tenantId}`,
    ],
  };
};
