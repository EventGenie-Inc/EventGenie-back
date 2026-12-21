import { type SubscriptionTier } from '@prisma/client';
import prisma from '../../src/shared/prisma/prisma.client.js';
import { planValuesFromConfig, type PlanValues } from '../../src/modules/subscription-tier-config/effective-plan.util.js';

// ─────────────────────────────────────────
//  The shared SubscriptionTierConfig rows, put back exactly as found.
//
//  Every test file shares the three standard tier rows, and the code reads
//  a missing row differently from any row (tier-capabilities.util.ts: no
//  ELEVATE row means paid ticketing on, a row with it off means off). So a
//  file that writes a tier row must leave the table as it found it: a row
//  that was there comes back whole (updatedAt included), and a row that
//  wasn't goes. Restoring only "a row I found" leaves the one it created
//  behind, and the next file runs against it.
//
//    const restore = await saveTierConfigs(['ELEVATE']);
//    await writeTierConfig('ELEVATE', { guestExportEnabled: true });
//    await restore();   // in afterAll, or a finally
// ─────────────────────────────────────────

// Writes the tier's row so that it reads exactly as no row would (the code's
// own no-row fallback, planValuesFromConfig(null, tier)), with only `values`
// changed: on a fresh test database a file then gets just the settings it
// asked for, never the "everything off" of a bare row. The whole row is
// written, so it doesn't matter what was there before. Save first.
export const writeTierConfig = (tier: SubscriptionTier, values: Partial<PlanValues> = {}) => {
  const data = { ...planValuesFromConfig(null, tier), ...values };
  return prisma.subscriptionTierConfig.upsert({ where: { tier }, create: { tier, ...data }, update: data });
};

export const saveTierConfigs = async (tiers: SubscriptionTier[]): Promise<() => Promise<void>> => {
  const saved = await prisma.subscriptionTierConfig.findMany({ where: { tier: { in: tiers } } });
  return async () => {
    for (const tier of tiers) {
      const row = saved.find((r) => r.tier === tier);
      if (row) {
        const { tier: _tier, ...values } = row;
        await prisma.subscriptionTierConfig.upsert({ where: { tier }, create: row, update: values });
      } else {
        await prisma.subscriptionTierConfig.deleteMany({ where: { tier } });
      }
    }
  };
};
