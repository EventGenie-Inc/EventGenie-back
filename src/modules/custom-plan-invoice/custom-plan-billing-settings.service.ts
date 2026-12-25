import { type CustomPlanBillingSettings, type Prisma } from '@prisma/client';
import prisma from '../../shared/prisma/prisma.client.js';
import { HttpError } from '../../shared/errors/http-error.js';
import { isValidEmail } from '../../shared/utils/email.util.js';
import { adminAuditService } from '../admin-audit/admin-audit.service.js';
import { ADMIN_AUDIT_ACTIONS } from '../admin-audit/admin-audit.types.js';
import {
  CUSTOM_PLAN_INVOICE_CODES as CODES,
  DEFAULT_GRACE_DAYS,
  ISSUER_FIELD_LABELS,
  MAX_GRACE_DAYS,
  REQUIRED_ISSUER_FIELDS,
  type BillingSettingsInput,
  type InvoiceIssuer,
  type RequiredIssuerField,
} from './custom-plan-invoice.types.js';

// ─────────────────────────────────────────
//  CUSTOM PLAN BILLING SETTINGS (Ticket 22, Round 3; super admin)
//
//  One row ("default", seeded with the legal name, MashWare (Pty) Ltd):
//   - the issuer printed on every invoice: legal name, registration number,
//     address and contact email (all four required before any invoice can
//     be sent: 409 CUSTOM_PLAN_INVOICE_SETTINGS_REQUIRED, naming what's
//     missing), and optional banking details and a footer note. Each
//     invoice keeps a copy as it was when issued, so changing these never
//     changes an invoice already out;
//   - graceDays (default 5, 0 to 30): how long a billed custom plan stays
//     the plan after its end date, unpaid. A change applies at once to every
//     billed custom plan not yet past its end date (its grace end moves);
//     one already in grace keeps the grace it started with.
//  Every change is audited (CUSTOM_PLAN_BILLING_SETTINGS_CHANGED, platform-
//  wide): each field's before and after, in the same transaction.
// ─────────────────────────────────────────

type Db = Prisma.TransactionClient | typeof prisma;

const ID = 'default';
const DAY_MS = 24 * 60 * 60 * 1000;
const MAX_LENGTH: Record<keyof InvoiceIssuer, number> = {
  legalName: 120,
  registrationNumber: 40,
  address: 500,
  contactEmail: 254,
  bankingDetails: 500,
  footerNote: 500,
};
const ISSUER_KEYS = Object.keys(MAX_LENGTH) as (keyof InvoiceIssuer)[];

export interface BillingSettingsView extends InvoiceIssuer {
  graceDays: number;
  // The required fields still empty: invoices can't be sent until none.
  missing: RequiredIssuerField[];
  updatedAt: Date | null;
}

const read = async (db: Db = prisma): Promise<CustomPlanBillingSettings | null> => db.customPlanBillingSettings.findUnique({ where: { id: ID } });

export const issuerOf = (row: Pick<CustomPlanBillingSettings, keyof InvoiceIssuer> | null): InvoiceIssuer => ({
  legalName: row?.legalName ?? null,
  registrationNumber: row?.registrationNumber ?? null,
  address: row?.address ?? null,
  contactEmail: row?.contactEmail ?? null,
  bankingDetails: row?.bankingDetails ?? null,
  footerNote: row?.footerNote ?? null,
});

const missingOf = (issuer: InvoiceIssuer): RequiredIssuerField[] => REQUIRED_ISSUER_FIELDS.filter((k) => !issuer[k]?.trim());

const view = (row: CustomPlanBillingSettings | null): BillingSettingsView => {
  const issuer = issuerOf(row);
  return { ...issuer, graceDays: row?.graceDays ?? DEFAULT_GRACE_DAYS, missing: missingOf(issuer), updatedAt: row?.updatedAt ?? null };
};

const invalid = (message: string): HttpError => new HttpError(422, message, CODES.SETTINGS_INVALID);

const parseText = (key: keyof InvoiceIssuer, value: unknown): string | null => {
  if (value === null) return null;
  if (typeof value !== 'string') throw invalid(`${ISSUER_FIELD_LABELS[key]} must be text.`);
  const trimmed = value.trim();
  if (trimmed.length > MAX_LENGTH[key]) throw invalid(`Keep ${ISSUER_FIELD_LABELS[key].toLowerCase()} to ${MAX_LENGTH[key]} characters.`);
  if (key === 'contactEmail' && trimmed && !isValidEmail(trimmed)) throw invalid('Enter a valid contact email address.');
  return trimmed || null;
};

const parseGraceDays = (value: unknown): number => {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0 || value > MAX_GRACE_DAYS) {
    throw invalid(`Grace days must be a whole number from 0 to ${MAX_GRACE_DAYS}.`);
  }
  return value;
};

export const customPlanBillingSettingsService = {
  // GET /api/admin/custom-plan-billing-settings
  get: async (): Promise<BillingSettingsView> => view(await read()),

  // PUT /api/admin/custom-plan-billing-settings
  update: async (body: BillingSettingsInput, actorUserId: string, now: Date = new Date()): Promise<BillingSettingsView> => {
    const b = (body ?? {}) as Record<string, unknown>;
    const data: Partial<Record<keyof InvoiceIssuer, string | null>> & { graceDays?: number } = {};
    for (const key of ISSUER_KEYS) if (b[key] !== undefined) data[key] = parseText(key, b[key]);
    if (b['graceDays'] !== undefined) data.graceDays = parseGraceDays(b['graceDays']);
    if (Object.keys(data).length === 0) return view(await read());

    const saved = await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended('custom-plan-billing-settings', 0))`;
      const before = view(await read(tx));
      const row = await tx.customPlanBillingSettings.upsert({
        where: { id: ID },
        create: { id: ID, ...data, updatedById: actorUserId },
        update: { ...data, updatedById: actorUserId },
      });
      const after = view(row);
      const changed = (Object.keys(data) as (keyof typeof data)[]).filter((k) => before[k] !== after[k]);
      if (changed.length === 0) return after;

      // A new grace length: every billed custom plan not yet past its end
      // date gets it (end date + the new days). Those already in grace keep
      // theirs.
      let graceMoved = 0;
      if (changed.includes('graceDays')) {
        graceMoved = await tx.$executeRaw`
          UPDATE "Tenant"
          SET "customTierGraceEndsAt" = "customTierEndsAt" + make_interval(days => ${after.graceDays}::int)
          WHERE "customTierGraceEndsAt" IS NOT NULL AND "customTierEndsAt" IS NOT NULL AND "customTierEndsAt" > ${now}`;
      }
      await adminAuditService.record(
        {
          actorUserId,
          tenantId: null,
          action: ADMIN_AUDIT_ACTIONS.CUSTOM_PLAN_BILLING_SETTINGS_CHANGED,
          details: {
            changed,
            before: Object.fromEntries(changed.map((k) => [k, before[k]])),
            after: Object.fromEntries(changed.map((k) => [k, after[k]])),
            ...(changed.includes('graceDays') && { graceMovedForOrganisations: graceMoved }),
          },
        },
        tx
      );
      return after;
    });
    return saved;
  },

  graceDays: async (db: Db = prisma): Promise<number> => (await read(db))?.graceDays ?? DEFAULT_GRACE_DAYS,

  // A billed custom plan's grace end for an end date.
  graceEndFor: async (endsAt: Date, db: Db = prisma): Promise<Date> =>
    new Date(endsAt.getTime() + (await customPlanBillingSettingsService.graceDays(db)) * DAY_MS),

  // The issuer as it stands (copied onto an invoice when issued).
  issuer: async (db: Db = prisma): Promise<InvoiceIssuer> => issuerOf(await read(db)),

  // Refuses (409) while a required field is empty, naming each.
  requireComplete: async (db: Db = prisma): Promise<InvoiceIssuer> => {
    const issuer = issuerOf(await read(db));
    const missing = missingOf(issuer);
    if (missing.length) {
      throw new HttpError(
        409,
        `Invoices can't be sent until the billing settings are complete. Missing: ${missing.map((k) => ISSUER_FIELD_LABELS[k].toLowerCase()).join(', ')}.`,
        CODES.SETTINGS_REQUIRED
      );
    }
    return issuer;
  },

  missing: async (db: Db = prisma): Promise<RequiredIssuerField[]> => missingOf(issuerOf(await read(db))),
};
