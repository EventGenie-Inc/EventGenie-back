import { type CustomPlanPrice, type Prisma } from '@prisma/client';
import prisma from '../../shared/prisma/prisma.client.js';
import { HttpError } from '../../shared/errors/http-error.js';
import { adminAuditService } from '../admin-audit/admin-audit.service.js';
import { ADMIN_AUDIT_ACTIONS } from '../admin-audit/admin-audit.types.js';
import { type PlanLimitKey } from '../subscription-tier-config/effective-plan.util.js';
import {
  PLAN_LIMIT_LABELS,
  PLAN_SWITCH_LABELS,
  isPlanLimitKey,
  isPlanSwitchKey,
  offeredLimitKeys,
  offeredSwitchKeys,
} from '../subscription-tier-config/plan-setting-catalogue.util.js';
import { CUSTOM_PLAN_QUOTE_CODES as CODES, QUOTE_MAX_CENTS, type CustomPlanPriceInput, type CustomPlanPriceView } from './custom-plan-quote.types.js';

// ─────────────────────────────────────────
//  THE CUSTOM PLAN PRICE LIST (Ticket 22, Round 1; super admin only)
//
//  A monthly price, in ZAR cents (no VAT), for each plan setting on offer
//  (the plan settings catalogue): a FEATURE (a switch) its price a month; a
//  LIMIT its price a month per unit (unitSize of it: 1 seat, 100 SMS, 1 GB).
//  A setting with no price is unpriced: R0 in the calculator, flagged, never
//  silently free. Every change is audit-logged (CUSTOM_PLAN_PRICES_CHANGED,
//  each key's before and after) in the same transaction.
//
//  GET /api/admin/custom-plan-prices
//  PUT /api/admin/custom-plan-prices { prices: [{ key, unitCents, unitSize? }] }
//      only the keys sent change; unitCents null: unpriced again.
//
//  A change applies to calculations and quotes made after it: a quote sent
//  keeps the prices it was sent with.
// ─────────────────────────────────────────

const INT_MAX = 2_147_483_647;
const GB = 1024 * 1024 * 1024;

// The unit a limit is priced per until the super admin chooses another.
export const DEFAULT_UNIT_SIZE: Partial<Record<PlanLimitKey, number>> = {
  maxSmsPerMonth: 100,
  emailCredits: 100,
  maxMemoryHubBytesPerEvent: GB,
  maxDocumentBytesPerEvent: GB,
  maxDocumentBytesPerFile: 1024 * 1024,
};

type Db = Prisma.TransactionClient | typeof prisma;

const labelOf = (key: string): string =>
  isPlanSwitchKey(key) ? PLAN_SWITCH_LABELS[key] : isPlanLimitKey(key) ? PLAN_LIMIT_LABELS[key] : key;

const invalid = (message: string): HttpError => new HttpError(422, message, CODES.PRICES_INVALID);

const wholeNumber = (value: unknown, min: number, max: number, message: string): number => {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < min || value > max) throw invalid(message);
  return value;
};

export const customPlanPriceService = {
  // Every price row, by key (read by the calculator too).
  readAll: async (db: Db = prisma): Promise<Map<string, CustomPlanPrice>> =>
    new Map((await db.customPlanPrice.findMany()).map((row) => [row.key, row])),

  // GET: every setting on offer, features first, priced or not.
  list: async (): Promise<CustomPlanPriceView[]> => {
    const rows = await customPlanPriceService.readAll();
    return [
      ...offeredSwitchKeys().map((key) => ({ key, kind: 'FEATURE' as const, unitSize: 1 })),
      ...offeredLimitKeys().map((key) => ({ key, kind: 'LIMIT' as const, unitSize: DEFAULT_UNIT_SIZE[key] ?? 1 })),
    ].map(({ key, kind, unitSize }) => {
      const row = rows.get(key);
      return { key, kind, label: labelOf(key), unitCents: row?.unitCents ?? null, unitSize: row?.unitSize ?? unitSize, updatedAt: row?.updatedAt ?? null };
    });
  },

  // PUT: the keys sent, each checked before anything is written; the
  // changes and their audit entry in one transaction.
  update: async (body: CustomPlanPriceInput, actorUserId: string): Promise<CustomPlanPriceView[]> => {
    const prices = (body ?? {}).prices;
    if (!Array.isArray(prices) || prices.length === 0) throw invalid('Send prices: [{ key, unitCents, unitSize? }].');
    const features = offeredSwitchKeys() as string[];
    const limits = offeredLimitKeys() as string[];
    const seen = new Set<string>();
    const parsed = prices.map((entry: unknown) => {
      const e = (entry ?? {}) as Record<string, unknown>;
      const key = e['key'];
      if (typeof key !== 'string' || (!features.includes(key) && !limits.includes(key))) {
        throw invalid(`${typeof key === 'string' ? key : 'That'} isn't a plan setting on offer.`);
      }
      if (seen.has(key)) throw invalid(`${labelOf(key)} is in the list twice.`);
      seen.add(key);
      const kind = features.includes(key) ? ('FEATURE' as const) : ('LIMIT' as const);
      const unitCents =
        e['unitCents'] === null
          ? null
          : wholeNumber(e['unitCents'], 0, QUOTE_MAX_CENTS, `Enter ${labelOf(key)}'s price in whole cents, from 0 to ${QUOTE_MAX_CENTS}, or null for unpriced.`);
      let unitSize = kind === 'FEATURE' ? 1 : DEFAULT_UNIT_SIZE[key as PlanLimitKey] ?? 1;
      if (e['unitSize'] !== undefined) {
        if (kind === 'FEATURE' && e['unitSize'] !== 1) throw invalid(`${labelOf(key)} is a feature: it's priced a month, with no unit.`);
        unitSize = wholeNumber(e['unitSize'], 1, INT_MAX, `Enter the unit ${labelOf(key)} is priced per as a whole number of 1 or more.`);
      }
      return { key, kind, unitCents, unitSize };
    });

    await prisma.$transaction(async (tx) => {
      const before = await customPlanPriceService.readAll(tx);
      const changed: { key: string; before: { unitCents: number; unitSize: number } | null; after: { unitCents: number; unitSize: number } | null }[] = [];
      for (const p of parsed) {
        const old = before.get(p.key);
        const was = old ? { unitCents: old.unitCents, unitSize: old.unitSize } : null;
        if (p.unitCents === null) {
          if (!old) continue;
          await tx.customPlanPrice.delete({ where: { key: p.key } });
          changed.push({ key: p.key, before: was, after: null });
          continue;
        }
        if (old && old.unitCents === p.unitCents && old.unitSize === p.unitSize) continue;
        await tx.customPlanPrice.upsert({
          where: { key: p.key },
          create: { key: p.key, kind: p.kind, unitCents: p.unitCents, unitSize: p.unitSize, updatedById: actorUserId },
          update: { unitCents: p.unitCents, unitSize: p.unitSize, updatedById: actorUserId },
        });
        changed.push({ key: p.key, before: was, after: { unitCents: p.unitCents, unitSize: p.unitSize } });
      }
      if (changed.length) {
        await adminAuditService.record({ actorUserId, tenantId: null, action: ADMIN_AUDIT_ACTIONS.CUSTOM_PLAN_PRICES_CHANGED, details: { changed } }, tx);
      }
    });
    return customPlanPriceService.list();
  },
};
