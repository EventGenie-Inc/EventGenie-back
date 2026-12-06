// ─────────────────────────────────────────
//  THE TICKETING TERMS AND WHAT THE BUYER IS TOLD (Ticket 9, Round B;
//  docs/changelog/2026-12-06-1529-ticket-9-round-b.md)
//
//  The one place for the versions and wording the lawyer will supply. All
//  text here is a PLACEHOLDER until then. To publish new terms: change the
//  text AND the version. Every organisation must then accept the new
//  version before it can switch on ticket sales for another event; events
//  already selling keep selling (ticketing-terms.service.ts).
//
//  The hosting confirmation's wording is versioned the same way; a new
//  version doesn't undo confirmations already given (the version given is
//  stored on each).
// ─────────────────────────────────────────

export const TICKETING_TERMS_VERSION = '2026-12-06-placeholder';

export const TICKETING_TERMS_TITLE = 'e-velope Ticketing Terms (placeholder)';

export const TICKETING_TERMS_TEXT = [
  'PLACEHOLDER: the final wording will be supplied by our lawyer.',
  'e-velope (operated by MashWare) provides the technology for selling tickets. The organiser is the seller of every ticket sold for its events and is responsible to the buyer for the event and the ticket.',
  'The organiser is responsible for refunds, cancellations, chargebacks and disputes on its tickets, and repays MashWare any amount MashWare covers on its behalf within 7 days of written demand.',
  'The organiser meets its duties under the Consumer Protection Act and the Protection of Personal Information Act, and keeps records of the refunds it issues.',
].join('\n\n');

// The four declarations, each accepted by ticking it. The keys are the
// request's and the stored record's (TicketingTermsAcceptance columns).
export const TICKETING_DECLARATIONS = [
  { key: 'bankingDetailsAccurate', text: 'The banking details we have given for payouts are accurate and belong to us.' },
  {
    key: 'responsibleForRefundsAndDisputes',
    text: 'We are responsible for refunds, cancellations, chargebacks and disputes on our tickets, and will repay MashWare any amount it covers within 7 days of written demand.',
  },
  { key: 'meetsCpaAndPopiaDuties', text: 'We will meet our duties under the Consumer Protection Act and the Protection of Personal Information Act.' },
  { key: 'keepsRefundRecords', text: 'We will keep records of the refunds we issue.' },
] as const;

export type TicketingDeclarationKey = (typeof TICKETING_DECLARATIONS)[number]['key'];

export const HOSTING_CONFIRMATION_VERSION = '2026-12-06-placeholder';
export const HOSTING_CONFIRMATION_TEXT =
  'PLACEHOLDER: I confirm that we are allowed to host this event and to sell tickets for it (we hold, or have permission to use, the venue, the performers and any content the event offers).';

// A paid event's refund and cancellation policy, in characters.
export const REFUND_POLICY_MIN = 30;
export const REFUND_POLICY_MAX = 2000;

// e-velope's fees are never refunded by e-velope (the buyer is told so).
export const FEES_REFUNDABLE = false as const;

// On the confirmation email and every ticket.
export const soldByLine = (sellerName: string): string => `Sold by ${sellerName}. e-velope provides the ticketing.`;
