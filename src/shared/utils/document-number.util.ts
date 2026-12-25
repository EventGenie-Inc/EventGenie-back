import { type Prisma } from '@prisma/client';

// ─────────────────────────────────────────
//  GAP-FREE DOCUMENT NUMBERS (Ticket 22: quotes; Round 3: invoices)
//
//  EVL-Q-2026-0001, EVL-Q-2026-0002, … One DocumentNumberCounter row per
//  scope and year ("QUOTE:2026"), its last number taken. The next number is
//  taken INSIDE the transaction that writes the document: the upsert locks
//  the row until that transaction ends, so two at once take consecutive
//  numbers one after the other, and a transaction that rolls back gives its
//  number back with everything else. A Postgres SEQUENCE would not do: its
//  numbers are never given back, so a failed write leaves a gap.
//
//  The year is South Africa's (UTC+2 all year), the calendar the documents
//  are dated in. Four digits, padded; past 9,999 a year it simply grows.
// ─────────────────────────────────────────

const SAST_OFFSET_MS = 2 * 60 * 60 * 1000;

export const sastYearOf = (at: Date): number => new Date(at.getTime() + SAST_OFFSET_MS).getUTCFullYear();

// The next number in `scope` for `at`'s year. Only ever inside a
// transaction: the row stays locked until it commits or rolls back.
export const nextDocumentNumber = async (tx: Prisma.TransactionClient, scope: string, at: Date): Promise<{ year: number; value: number }> => {
  const year = sastYearOf(at);
  const key = `${scope}:${year}`;
  const rows = await tx.$queryRaw<{ lastValue: number }[]>`
    INSERT INTO "DocumentNumberCounter" ("scope", "lastValue", "updatedAt")
    VALUES (${key}, 1, NOW())
    ON CONFLICT ("scope") DO UPDATE SET "lastValue" = "DocumentNumberCounter"."lastValue" + 1, "updatedAt" = NOW()
    RETURNING "lastValue"`;
  return { year, value: Number(rows[0]!.lastValue) };
};

export const formatDocumentNumber = (prefix: string, year: number, value: number): string => `${prefix}-${year}-${String(value).padStart(4, '0')}`;

export const QUOTE_NUMBER_SCOPE = 'QUOTE';
export const QUOTE_NUMBER_PREFIX = 'EVL-Q';
