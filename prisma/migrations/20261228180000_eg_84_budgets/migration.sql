-- ─────────────────────────────────────────
--  EG-84, ROUND 4: a budget on every activity (additive only)
--
--  MoneyCategory (with the twelve built-in ones, tenantId null),
--  ActivityBudget, ActivityBudgetEntry, ActivityBudgetProof; a StoredFile
--  kind and delivery type for the proofs, and the entry each was signed for.
--  ActivityAuditEntry: `money` marks an entry that holds amounts, and
--  activityId may be null (a change to the organisation's categories).
--  Nothing existing changes.
-- ─────────────────────────────────────────

-- CreateEnum
CREATE TYPE "MoneyDirection" AS ENUM ('IN', 'OUT');

-- CreateEnum
CREATE TYPE "MoneyEntryStatus" AS ENUM ('PLANNED', 'PAID');

-- AlterEnum
ALTER TYPE "StoredFileDeliveryType" ADD VALUE 'AUTHENTICATED';

-- AlterEnum
ALTER TYPE "StoredFileKind" ADD VALUE 'ACTIVITY_PROOF';

-- AlterTable
ALTER TABLE "ActivityAuditEntry" ADD COLUMN "money" BOOLEAN NOT NULL DEFAULT false,
ALTER COLUMN "activityId" DROP NOT NULL;

-- AlterTable
ALTER TABLE "StoredFile" ADD COLUMN "activityEntryId" TEXT;

-- CreateTable
CREATE TABLE "MoneyCategory" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT,
    "name" TEXT NOT NULL,
    "direction" "MoneyDirection",
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "isArchived" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "MoneyCategory_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ActivityBudget" (
    "activityId" TEXT NOT NULL,
    "plannedTotalCents" INTEGER,
    "updatedBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ActivityBudget_pkey" PRIMARY KEY ("activityId")
);

-- CreateTable
CREATE TABLE "ActivityBudgetEntry" (
    "id" TEXT NOT NULL,
    "activityId" TEXT NOT NULL,
    "direction" "MoneyDirection" NOT NULL,
    "status" "MoneyEntryStatus" NOT NULL,
    "categoryId" TEXT NOT NULL,
    "description" TEXT NOT NULL,
    "amountCents" INTEGER NOT NULL,
    "vatCents" INTEGER,
    "date" DATE NOT NULL,
    "counterpartySpaceId" TEXT,
    "counterpartyName" TEXT,
    "todoId" TEXT,
    "createdByUserId" TEXT NOT NULL,
    "isArchived" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "updatedBy" TEXT NOT NULL,

    CONSTRAINT "ActivityBudgetEntry_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ActivityBudgetProof" (
    "id" TEXT NOT NULL,
    "entryId" TEXT NOT NULL,
    "storedFileId" TEXT NOT NULL,
    "fileName" TEXT NOT NULL,
    "uploadedByUserId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ActivityBudgetProof_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "MoneyCategory_tenantId_idx" ON "MoneyCategory"("tenantId");

-- CreateIndex
CREATE INDEX "ActivityBudgetEntry_activityId_isArchived_date_idx" ON "ActivityBudgetEntry"("activityId", "isArchived", "date");

-- CreateIndex
CREATE INDEX "ActivityBudgetEntry_categoryId_idx" ON "ActivityBudgetEntry"("categoryId");

-- CreateIndex
CREATE INDEX "ActivityBudgetEntry_counterpartySpaceId_idx" ON "ActivityBudgetEntry"("counterpartySpaceId");

-- CreateIndex
CREATE INDEX "ActivityBudgetEntry_todoId_idx" ON "ActivityBudgetEntry"("todoId");

-- CreateIndex
CREATE UNIQUE INDEX "ActivityBudgetProof_storedFileId_key" ON "ActivityBudgetProof"("storedFileId");

-- CreateIndex
CREATE INDEX "ActivityBudgetProof_entryId_idx" ON "ActivityBudgetProof"("entryId");

-- AddForeignKey
ALTER TABLE "MoneyCategory" ADD CONSTRAINT "MoneyCategory_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ActivityBudget" ADD CONSTRAINT "ActivityBudget_activityId_fkey" FOREIGN KEY ("activityId") REFERENCES "Activity"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ActivityBudgetEntry" ADD CONSTRAINT "ActivityBudgetEntry_activityId_fkey" FOREIGN KEY ("activityId") REFERENCES "Activity"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ActivityBudgetEntry" ADD CONSTRAINT "ActivityBudgetEntry_categoryId_fkey" FOREIGN KEY ("categoryId") REFERENCES "MoneyCategory"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ActivityBudgetEntry" ADD CONSTRAINT "ActivityBudgetEntry_counterpartySpaceId_fkey" FOREIGN KEY ("counterpartySpaceId") REFERENCES "VendorSpace"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ActivityBudgetEntry" ADD CONSTRAINT "ActivityBudgetEntry_todoId_fkey" FOREIGN KEY ("todoId") REFERENCES "ActivityTodo"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ActivityBudgetEntry" ADD CONSTRAINT "ActivityBudgetEntry_createdByUserId_fkey" FOREIGN KEY ("createdByUserId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ActivityBudgetProof" ADD CONSTRAINT "ActivityBudgetProof_entryId_fkey" FOREIGN KEY ("entryId") REFERENCES "ActivityBudgetEntry"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ActivityBudgetProof" ADD CONSTRAINT "ActivityBudgetProof_storedFileId_fkey" FOREIGN KEY ("storedFileId") REFERENCES "StoredFile"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- What Prisma can't express.
CREATE UNIQUE INDEX "MoneyCategory_tenantId_name_live_key" ON "MoneyCategory"("tenantId", lower("name")) WHERE "isArchived" = false;

ALTER TABLE "ActivityBudget" ADD CONSTRAINT "ActivityBudget_planned_total" CHECK ("plannedTotalCents" >= 0);

ALTER TABLE "ActivityBudgetEntry" ADD CONSTRAINT "ActivityBudgetEntry_amounts" CHECK (
  "amountCents" > 0 AND ("vatCents" IS NULL OR ("vatCents" >= 0 AND "vatCents" <= "amountCents"))
);

ALTER TABLE "ActivityBudgetEntry" ADD CONSTRAINT "ActivityBudgetEntry_one_counterparty" CHECK (
  "counterpartySpaceId" IS NULL OR "counterpartyName" IS NULL
);

-- The built-in categories.
INSERT INTO "MoneyCategory" ("id", "tenantId", "name", "direction", "sortOrder", "updatedAt") VALUES
  ('money-venue', NULL, 'Venue', 'OUT', 1, CURRENT_TIMESTAMP),
  ('money-catering', NULL, 'Catering', 'OUT', 2, CURRENT_TIMESTAMP),
  ('money-decor', NULL, 'Décor', 'OUT', 3, CURRENT_TIMESTAMP),
  ('money-photography', NULL, 'Photography', 'OUT', 4, CURRENT_TIMESTAMP),
  ('money-entertainment', NULL, 'Entertainment', 'OUT', 5, CURRENT_TIMESTAMP),
  ('money-staff', NULL, 'Staff', 'OUT', 6, CURRENT_TIMESTAMP),
  ('money-transport', NULL, 'Transport', 'OUT', 7, CURRENT_TIMESTAMP),
  ('money-equipment', NULL, 'Equipment', 'OUT', 8, CURRENT_TIMESTAMP),
  ('money-marketing', NULL, 'Marketing', 'OUT', 9, CURRENT_TIMESTAMP),
  ('money-deposits', NULL, 'Deposits', 'IN', 10, CURRENT_TIMESTAMP),
  ('money-payments-received', NULL, 'Payments received', 'IN', 11, CURRENT_TIMESTAMP),
  ('money-other', NULL, 'Other', NULL, 12, CURRENT_TIMESTAMP);
