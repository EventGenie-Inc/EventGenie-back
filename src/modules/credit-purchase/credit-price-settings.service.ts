import { type Prisma } from '@prisma/client';
import prisma from '../../shared/prisma/prisma.client.js';
import { HttpError } from '../../shared/errors/http-error.js';
import { adminAuditService } from '../admin-audit/admin-audit.service.js';
import { ADMIN_AUDIT_ACTIONS } from '../admin-audit/admin-audit.types.js';
import {
  ANNOUNCEMENT_PACK_SIZE,
  CREDIT_PRICE_FIELDS,
  DEFAULT_CREDIT_PRICES,
  type CreditPrices,
} from './credit-pricing.util.js';

// ─────────────────────────────────────────
//  EXTRA CREDIT PRICES (Ticket 14, Part E; Round 7)
//
//  One row (CreditPriceSettings, id "default"), edited only by the super
//  admin: every price, the SMS volume price and threshold, and every
//  minimum. No row yet: DEFAULT_CREDIT_PRICES (Part E's numbers). Every
//  change is audit-logged (CREDIT_PRICES_CHANGED) in the same transaction.
//
//  GET /api/config/credit-prices        public (the calculator), cached 5 min
//  GET /api/admin/credit-prices         super admin
//  PUT /api/admin/credit-prices         super admin: any of the fields, each
//      a whole number (cents, or a quantity for the minimums and the volume
//      threshold); 422 CREDIT_PRICES_INVALID otherwise.
//
//  A change applies to quotes and checkouts started after it. A checkout
//  already started is charged, and granted, what it was priced at.
// ─────────────────────────────────────────

const SETTINGS_ID = 'default';

export const CREDIT_PRICES_INVALID = 'CREDIT_PRICES_INVALID';

// The most a price or minimum may be set to (R100,000), a typo guard.
const MAX_SETTING = 10_000_000;

// The ones that can't be 0: a threshold or a quantity minimum of 0 would
// mean "every order", which is what 1 already means.
const AT_LEAST_ONE: ReadonlySet<keyof CreditPrices> = new Set(['smsVolumeMinQuantity', 'smsMinQuantity', 'emailMinQuantity']);

const LABELS: Record<keyof CreditPrices, string> = {
  smsUnitCents: 'the SMS price',
  smsVolumeUnitCents: 'the SMS volume price',
  smsVolumeMinQuantity: 'the SMS volume threshold',
  smsMinQuantity: 'the SMS minimum',
  emailUnitCents: 'the email price',
  emailMinQuantity: 'the email minimum',
  reminderRoundGuestCents: 'the reminder round price per guest',
  reminderRoundMinCents: 'the reminder rounds minimum',
  announcementGuestCents: 'the announcement price per guest',
  announcementPackMinCents: 'the announcement packs minimum',
  orderMinCents: 'the purchase minimum',
};

type Db = Prisma.TransactionClient | typeof prisma;

const pick = (row: CreditPrices): CreditPrices =>
  Object.fromEntries(CREDIT_PRICE_FIELDS.map((f) => [f, row[f]])) as unknown as CreditPrices;

export interface CreditPriceSettingsView extends CreditPrices {
  currency: 'ZAR';
  // Announcements in one pack (fixed).
  announcementPackSize: number;
  // When the super admin last saved them (null: the defaults, never saved).
  updatedAt: Date | null;
}

const view = (prices: CreditPrices, updatedAt: Date | null): CreditPriceSettingsView => ({
  currency: 'ZAR',
  ...prices,
  announcementPackSize: ANNOUNCEMENT_PACK_SIZE,
  updatedAt,
});

const read = async (db: Db = prisma): Promise<{ prices: CreditPrices; updatedAt: Date | null }> => {
  const row = await db.creditPriceSettings.findUnique({ where: { id: SETTINGS_ID } });
  return row ? { prices: pick(row), updatedAt: row.updatedAt } : { prices: { ...DEFAULT_CREDIT_PRICES }, updatedAt: null };
};

const parseUpdate = (body: unknown): Partial<CreditPrices> => {
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new HttpError(400, 'Send the prices to change.');
  const b = body as Record<string, unknown>;
  const out: Partial<CreditPrices> = {};
  for (const field of CREDIT_PRICE_FIELDS) {
    const raw = b[field];
    if (raw === undefined) continue;
    const min = AT_LEAST_ONE.has(field) ? 1 : 0;
    if (typeof raw !== 'number' || !Number.isInteger(raw) || raw < min || raw > MAX_SETTING) {
      throw new HttpError(422, `Enter a whole number from ${min} to ${MAX_SETTING} for ${LABELS[field]}.`, CREDIT_PRICES_INVALID);
    }
    out[field] = raw;
  }
  if (!Object.keys(out).length) throw new HttpError(400, 'Send the prices to change.');
  return out;
};

export const creditPriceSettingsService = {
  // The prices in force now (a checkout reads them in its own request).
  getPrices: async (db: Db = prisma): Promise<CreditPrices> => (await read(db)).prices,

  get: async (): Promise<CreditPriceSettingsView> => {
    const { prices, updatedAt } = await read();
    return view(prices, updatedAt);
  },

  update: async (body: unknown, actorUserId: string): Promise<CreditPriceSettingsView> => {
    const changes = parseUpdate(body);
    return prisma.$transaction(async (tx) => {
      // One writer at a time, so `before` is what was really replaced.
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended('credit-price-settings', 0))`;
      const before = (await read(tx)).prices;
      const after = { ...before, ...changes };
      const row = await tx.creditPriceSettings.upsert({
        where: { id: SETTINGS_ID },
        create: { id: SETTINGS_ID, ...after, updatedById: actorUserId },
        update: { ...changes, updatedById: actorUserId },
      });
      const changed = CREDIT_PRICE_FIELDS.filter((f) => before[f] !== after[f]);
      if (changed.length) {
        await adminAuditService.record(
          {
            actorUserId,
            tenantId: null,
            action: ADMIN_AUDIT_ACTIONS.CREDIT_PRICES_CHANGED,
            details: {
              changed,
              before: Object.fromEntries(changed.map((f) => [f, before[f]])),
              after: Object.fromEntries(changed.map((f) => [f, after[f]])),
            },
          },
          tx
        );
      }
      return view(pick(row), row.updatedAt);
    });
  },
};
