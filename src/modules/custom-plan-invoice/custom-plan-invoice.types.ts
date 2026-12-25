// ─────────────────────────────────────────
//  CUSTOM PLAN INVOICES (Ticket 22, Round 3) — shapes and codes.
//
//  Plain invoices: MashWare (Pty) Ltd is not VAT-registered, so there is no
//  VAT line and the documents are never called a "tax invoice". Amounts are
//  whole ZAR cents.
// ─────────────────────────────────────────

export const INVOICE_NUMBER_SCOPE = 'INVOICE';
export const INVOICE_NUMBER_PREFIX = 'EVL-INV';

// The default grace period after a billed custom plan's end date (the same
// as a failed subscription renewal's, effective-tier.util.ts), and the most
// the super admin may set.
export const DEFAULT_GRACE_DAYS = 5;
export const MAX_GRACE_DAYS = 30;

// The reminder 3 days before the end date, and the grace period's last day.
export const DUE_SOON_DAYS = 3;
export const LAST_DAY_HOURS = 24;

export const CUSTOM_PLAN_INVOICE_CODES = {
  NOT_FOUND: 'CUSTOM_PLAN_INVOICE_NOT_FOUND',
  SETTINGS_REQUIRED: 'CUSTOM_PLAN_INVOICE_SETTINGS_REQUIRED',
  SETTINGS_INVALID: 'CUSTOM_PLAN_BILLING_SETTINGS_INVALID',
  NO_CUSTOM_PLAN: 'CUSTOM_PLAN_INVOICE_NO_CUSTOM_PLAN',
  OPEN_INVOICE_EXISTS: 'CUSTOM_PLAN_INVOICE_OPEN_EXISTS',
  AMOUNT_INVALID: 'CUSTOM_PLAN_INVOICE_AMOUNT_INVALID',
  ADJUSTMENT_REASON_REQUIRED: 'CUSTOM_PLAN_INVOICE_ADJUSTMENT_REASON_REQUIRED',
  DESCRIPTION_INVALID: 'CUSTOM_PLAN_INVOICE_DESCRIPTION_INVALID',
  NOT_OPEN: 'CUSTOM_PLAN_INVOICE_NOT_OPEN',
  PLAN_CHANGED: 'CUSTOM_PLAN_INVOICE_PLAN_CHANGED',
  VOID_REASON_REQUIRED: 'CUSTOM_PLAN_INVOICE_VOID_REASON_REQUIRED',
  FORBIDDEN: 'CUSTOM_PLAN_INVOICE_FORBIDDEN',
  SUBSCRIPTION_RENEWING: 'CUSTOM_PLAN_INVOICE_SUBSCRIPTION_RENEWING',
  STATUS_INVALID: 'CUSTOM_PLAN_INVOICE_STATUS_INVALID',
  NOT_PAYABLE: 'CUSTOM_PLAN_INVOICE_NOT_PAYABLE',
} as const;

// The pay link of an invoice PAID or VOID (410).
export const NOT_PAYABLE_MESSAGE = 'This invoice is no longer payable.';

export const INVOICE_SUBSCRIPTION_RENEWING_MESSAGE =
  'Your subscription renews automatically. Cancel its renewal first, then pay this invoice.';

// The issuer, as printed (a copy on each invoice, as it was when issued).
export interface InvoiceIssuer {
  legalName: string | null;
  registrationNumber: string | null;
  address: string | null;
  contactEmail: string | null;
  bankingDetails: string | null;
  footerNote: string | null;
}

export interface InvoiceCustomer {
  organisationName: string;
  contactName: string | null;
  contactEmail: string;
}

export interface InvoiceItem {
  description: string;
  amountCents: number;
}

// The fields an invoice can't be sent without.
export const REQUIRED_ISSUER_FIELDS = ['legalName', 'registrationNumber', 'address', 'contactEmail'] as const;
export type RequiredIssuerField = (typeof REQUIRED_ISSUER_FIELDS)[number];

export const ISSUER_FIELD_LABELS: Record<keyof InvoiceIssuer, string> = {
  legalName: 'Legal name',
  registrationNumber: 'Registration number',
  address: 'Address',
  contactEmail: 'Contact email',
  bankingDetails: 'Banking details',
  footerNote: 'Footer note',
};

// PUT /api/admin/custom-plan-billing-settings: only the fields sent change;
// null (or empty) clears one.
export interface BillingSettingsInput {
  legalName?: unknown;
  registrationNumber?: unknown;
  address?: unknown;
  contactEmail?: unknown;
  bankingDetails?: unknown;
  footerNote?: unknown;
  graceDays?: unknown;
}

// POST /api/admin/tenants/:tenantId/custom-plan-invoices: left out, each is
// the prefilled value (the quote's monthly price, its description).
export interface SendInvoiceInput {
  amountCents?: unknown;
  adjustmentReason?: unknown;
  description?: unknown;
}

// Kinds of billing notice (CustomPlanBillingNotice.kind).
export const BILLING_NOTICE_KINDS = {
  DUE_SOON: 'INVOICE_DUE_SOON',
  // The admin addresses told no invoice was sent by the 3-day reminder
  // (Levy, 25 Dec).
  INVOICE_NOT_SENT: 'INVOICE_NOT_SENT',
  GRACE_STARTED: 'GRACE_STARTED',
  GRACE_LAST_DAY: 'GRACE_LAST_DAY',
  FELL_BACK: 'FELL_BACK',
} as const;

// The audit log's actor for what the system does on its own.
export const BILLING_SYSTEM_ACTOR = 'system';
