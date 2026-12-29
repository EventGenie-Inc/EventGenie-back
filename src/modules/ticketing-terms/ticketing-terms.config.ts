import { type TicketFeePayer } from '@prisma/client';

// ─────────────────────────────────────────
//  THE TICKETING TERMS AND WHAT THE BUYER IS TOLD (Ticket 9, Round B;
//  EG-63, docs/changelog/2026-12-29-1406-eg-63-who-pays-fees.md)
//
//  The one place the app reads the terms and the buyers' notices from. The
//  source of record is docs/legal/ticketing-terms-<version>.md, and
//  tests/ticket-sales/ticketing-terms-text.test.ts holds this file to it,
//  word for word. MashWare's draft, until the lawyer's version replaces it.
//
//  To publish new terms: add the new docs/legal file (keep the old ones),
//  copy its words here AND change both versions to its own. Every
//  organisation must then accept the new version before it can switch on
//  ticket sales for another event; events already selling keep selling
//  (ticketing-terms.service.ts). Acceptances keep the version they were
//  given for.
//
//  The hosting confirmation's wording is versioned the same way; a new
//  version doesn't undo confirmations already given (the version given is
//  stored on each).
// ─────────────────────────────────────────

export const TICKETING_TERMS_VERSION = '2026-12-29-draft';

export const TICKETING_TERMS_TITLE = 'Ticketing Terms for Organisers';

// Headings, clauses and sub-clauses, one paragraph each.
export const TICKETING_TERMS_TEXT = [
  '1. Who we are and what these terms cover',
  '1.1 e-velope is operated by MashWare (Pty) Ltd ("MashWare", "we"). These Ticketing Terms apply to any organiser ("you") who sells paid tickets for an event through e-velope, and form part of the e-velope Terms of Service. If the two conflict on ticket sales, these terms apply.',
  '1.2 You must accept these terms before ticket sales can be switched on for any of your events, and again whenever a new version is published before you can switch on sales for another event.',
  '2. You are the seller',
  '2.1 For paid events, you are the seller of record and are solely responsible for the organisation, promotion, delivery, cancellation, postponement and refunding of the event.',
  '2.2 e-velope and MashWare provide technology, ticketing and payment facilitation services only, and are not parties to the contract between you and the guest who buys a ticket.',
  '2.3 Your name is shown to buyers as the seller on the event page, at checkout, on every ticket and in every confirmation.',
  '3. Prices and fees',
  "3.1 For each event, you choose who pays e-velope's fees, which are e-velope's commission and the payment processing fee charged by Paystack:",
  '(a) Guests pay. The fees are added to the ticket price and shown to the guest as a booking fee before they pay. You receive the full ticket price.',
  '(b) You pay. The guest pays exactly the ticket price you set. The fees are deducted from the ticket proceeds paid to you.',
  '3.2 The price a guest sees on the event page is the total they pay for a ticket, including any fees they pay under your choice in 3.1.',
  '3.3 You may change your choice in 3.1 at any time. A change applies only to orders placed after it, and never changes what a guest has already paid.',
  "3.4 e-velope's commission is the rate for your plan, shown to you before you switch on ticket sales. A change to your rate applies only to orders placed after the change.",
  '3.5 Whoever pays them under 3.1, the commission earned by MashWare and the processing fees charged by Paystack are non-refundable. Where a guest receives a refund from you, or an event is cancelled, postponed or abandoned, they remain payable and will not be refunded unless applicable law requires it.',
  '4. How you are paid',
  '4.1 Ticket proceeds, less any fees you pay under clause 3.1, are paid directly to your verified bank account through Paystack, our payment provider, normally on the next business day. Each payout statement shows the ticket sales, the fees deducted and the amount paid. MashWare does not hold ticket proceeds for you and does not retain them for refund purposes.',
  "4.2 You must keep your banking details accurate. A change to your payout account takes effect 24 hours after it is made, and your organisation's admins are told about it.",
  '5. Your refund and cancellation policy',
  '5.1 Before ticket sales open for an event, you must publish a clear refund and cancellation policy for it on e-velope. Buyers see it on the event page and at checkout, and each order keeps the policy as it stood when the ticket was bought.',
  '5.2 You must honour your published policy and any refund obligations imposed by law, including the Consumer Protection Act.',
  '5.3 Where an event is cancelled or materially postponed, you remain solely responsible for refunding affected guests.',
  '6. Refunds are paid by you',
  '6.1 You pay refunds directly to the guest, by EFT or another lawful method you choose. e-velope and MashWare do not process refunds for you and have no obligation to fund or administer them.',
  `6.2 When you refund a guest, cancel their tickets in e-velope with the reason "I've refunded the buyer". This stops the tickets from being used and keeps a record of the refund.`,
  '7. Chargebacks and reimbursement',
  '7.1 You bear sole responsibility for any chargeback, payment reversal, disputed transaction, fraudulent transaction or refund claim relating to tickets sold for your events.',
  '7.2 If MashWare, e-velope or any payment provider pays, funds or absorbs a refund, chargeback, reversal, processing cost, penalty, assessment, dispute fee or related amount arising from your event, you irrevocably agree to reimburse MashWare within seven (7) calendar days of written demand or invoice. Failure to do so is a material breach of these terms.',
  '8. What we may do if money is owed',
  '8.1 Until all outstanding amounts are paid in full, MashWare may issue an invoice for the amount owed, pause your ticket sales, prevent you from creating new paid events, refuse changes to your payout account, restrict other platform functionality, or terminate your account.',
  '8.2 While your account is restricted, tickets already sold remain valid and your guests can still attend.',
  '8.3 You remain liable for legal and collection costs reasonably incurred in recovering outstanding amounts.',
  '9. Records',
  'You must keep records of refunds you issue to guests for at least five (5) years.',
  "10. Guests' personal information",
  "Buyers' names and contact details are collected to issue tickets, manage attendance and give each buyer access to the event's guest portal. They are shared with you as the organiser so you can run your event, and you must use them only for that purpose and in line with the Protection of Personal Information Act. MashWare processes them to provide the ticketing service, as described in the e-velope Privacy Policy.",
  '11. Changes to these terms',
  'MashWare may publish a new version of these terms. Sales already running continue under the version you accepted; switching on sales for any other event requires accepting the new version.',
].join('\n\n');

export const TICKETING_DECLARATIONS_INTRO = 'An admin of the organisation ticks all four when accepting the terms.';

// The four declarations, each accepted by ticking it. The keys are the
// request's and the stored record's (TicketingTermsAcceptance columns).
export const TICKETING_DECLARATIONS = [
  {
    key: 'bankingDetailsAccurate',
    text: 'I confirm that the banking details for our payout account are accurate and belong to our organisation.',
  },
  {
    key: 'responsibleForRefundsAndDisputes',
    text: 'I accept that our organisation is responsible for refunds, cancellations, chargebacks and disputes for tickets we sell, and will reimburse MashWare within seven (7) days of written demand for any amount it covers.',
  },
  {
    key: 'meetsCpaAndPopiaDuties',
    text: 'I confirm that our organisation will comply with its obligations under the Consumer Protection Act and the Protection of Personal Information Act.',
  },
  {
    key: 'keepsRefundRecords',
    text: 'I confirm that our organisation will keep records of refunds we issue to guests.',
  },
] as const;

export type TicketingDeclarationKey = (typeof TICKETING_DECLARATIONS)[number]['key'];

export const HOSTING_CONFIRMATION_VERSION = '2026-12-29-draft';
export const HOSTING_CONFIRMATION_INTRO = 'Ticked once per event before its ticket sales are switched on.';
export const HOSTING_CONFIRMATION_TEXT =
  'I confirm that our organisation is authorised to host this event and to sell tickets for it, and that the event details and refund policy published on e-velope are accurate.';

// A paid event's refund and cancellation policy, in characters.
export const REFUND_POLICY_MIN = 30;
export const REFUND_POLICY_MAX = 2000;

// e-velope's fees are never refunded by e-velope (the buyer is told so).
export const FEES_REFUNDABLE = false as const;

// ── What buyers are told ──
// {organiserName} and {bookingFee} are filled in; [words in brackets] are
// the link to the event's refund policy, for whoever shows the notice.

// At checkout, above the Pay button: by who pays the fees.
export const CHECKOUT_NOTICES: Record<TicketFeePayer, string> = {
  GUESTS:
    'Sold by {organiserName}. e-velope provides the ticketing. The total includes a booking fee of {bookingFee}, which isn’t refundable. Refunds are handled by {organiserName} under their refund policy. [View the refund policy]',
  ORGANISER:
    'Sold by {organiserName}. e-velope provides the ticketing. You pay the ticket price only; there’s no booking fee. Refunds are handled by {organiserName} under their refund policy. [View the refund policy]',
};

// On every ticket and in the confirmation email: the ticket's footer has a
// line for each, then the link.
export const TICKET_NOTICE_LINES = [
  'Sold by {organiserName}. e-velope provides the ticketing.',
  'Questions about this event or refunds: contact {organiserName}.',
] as const;
export const TICKET_NOTICE_LINK = 'Refund policy';
export const TICKET_NOTICE = `${TICKET_NOTICE_LINES.join(' ')} [${TICKET_NOTICE_LINK}]`;

// The paragraph for the public Terms of Service (a page of the frontend's).
export const BUYING_TICKETS_PARAGRAPH =
  "Buying tickets. When you buy a ticket on e-velope, you buy it from the event's organiser, who is the seller and is responsible for the event, including its cancellation, postponement and refunds. MashWare (Pty) Ltd provides the ticketing and payment technology and is not a party to your purchase. The price shown is the total you pay. Depending on the organiser’s choice, it either includes a booking fee, shown before you pay, or the organiser pays the fees and you pay the ticket price only. A booking fee isn’t refundable unless the law requires it. Each event's refund policy is shown before you pay. Your name and contact details are shared with the organiser so they can manage your attendance, and you can see your tickets and the event's details in your guest portal.";

// In one pass, so a name is only ever text: "$&" or "{bookingFee}" typed in
// one is left as it is.
const fill = (template: string, values: { organiserName: string; bookingFee?: string }): string =>
  template.replace(/\{(organiserName|bookingFee)\}/g, (slot, key: 'organiserName' | 'bookingFee') => values[key] ?? slot);

// 122_400 → "R1,224.00", as the frontend writes money.
const rand = (cents: number): string =>
  `R${String(Math.floor(cents / 100)).replace(/\B(?=(\d{3})+(?!\d))/g, ',')}.${String(cents % 100).padStart(2, '0')}`;

export const checkoutNotice = (organiserName: string, feePayer: TicketFeePayer, bookingFeeCents: number): string =>
  fill(CHECKOUT_NOTICES[feePayer], { organiserName, bookingFee: rand(bookingFeeCents) });

// The confirmation email's paragraph; its link is a block of its own.
export const ticketNotice = (organiserName: string): string => fill(TICKET_NOTICE_LINES.join(' '), { organiserName });
