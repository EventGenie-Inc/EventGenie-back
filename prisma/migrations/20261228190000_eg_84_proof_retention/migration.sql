-- ─────────────────────────────────────────
--  EG-84, ROUND 4b: a deleted entry's proofs are kept for 30 days (additive)
--
--  ActivityBudgetProof.removeAt: when a proof of a deleted entry, or of a
--  deleted activity, is removed for good. ActivityBudgetEntry.proofsRemovedAt:
--  when that happened to an entry's proofs.
-- ─────────────────────────────────────────

-- AlterTable
ALTER TABLE "ActivityBudgetEntry" ADD COLUMN "proofsRemovedAt" TIMESTAMP(3);

-- AlterTable
ALTER TABLE "ActivityBudgetProof" ADD COLUMN "removeAt" TIMESTAMP(3);

-- CreateIndex
CREATE INDEX "ActivityBudgetProof_removeAt_idx" ON "ActivityBudgetProof"("removeAt");

-- Proofs of what was deleted before this: their 30 days start now. (Prisma
-- stores UTC.)
UPDATE "ActivityBudgetProof" AS p
SET "removeAt" = (now() AT TIME ZONE 'UTC') + INTERVAL '30 days'
FROM "ActivityBudgetEntry" e
JOIN "Activity" a ON a."id" = e."activityId"
WHERE p."entryId" = e."id" AND p."removeAt" IS NULL AND (e."isArchived" OR a."isArchived");
