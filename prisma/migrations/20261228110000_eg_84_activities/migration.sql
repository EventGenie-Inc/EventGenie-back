-- ─────────────────────────────────────────
--  EG-84, ROUND 1: activities (additive only: two enums, five tables)
--
--  Everything on the calendar is an activity: an event's own (EVENT, exactly
--  one per event) or one made from the calendar (CUSTOM). See the models'
--  comments in schema.prisma. The next migration gives every existing event
--  its activity.
--
--  Two CHECKs Prisma can't express, at the end: an EVENT activity has its
--  event and nothing of a custom one, and an all-day day has no times.
-- ─────────────────────────────────────────

-- CreateEnum
CREATE TYPE "ActivityKind" AS ENUM ('EVENT', 'CUSTOM');

-- CreateEnum
CREATE TYPE "ActivityStatus" AS ENUM ('PLANNED', 'DONE', 'CANCELLED');

-- CreateTable
CREATE TABLE "Activity" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "kind" "ActivityKind" NOT NULL,
    "title" TEXT NOT NULL,
    "description" TEXT,
    "location" TEXT,
    "color" TEXT,
    "status" "ActivityStatus" NOT NULL DEFAULT 'PLANNED',
    "vendorSpaceId" TEXT,
    "eventId" TEXT,
    "linkedEventId" TEXT,
    "firstDate" DATE,
    "lastDate" DATE,
    "createdByUserId" TEXT NOT NULL,
    "isArchived" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "updatedBy" TEXT NOT NULL,

    CONSTRAINT "Activity_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ActivityDay" (
    "id" TEXT NOT NULL,
    "activityId" TEXT NOT NULL,
    "eventDayId" TEXT,
    "date" DATE NOT NULL,
    "allDay" BOOLEAN NOT NULL DEFAULT false,
    "startTime" TIMESTAMP(3),
    "endTime" TIMESTAMP(3),
    "location" TEXT,
    "isOnline" BOOLEAN NOT NULL DEFAULT false,

    CONSTRAINT "ActivityDay_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ActivityMember" (
    "id" TEXT NOT NULL,
    "activityId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "roleNote" TEXT,
    "addedByUserId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ActivityMember_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ActivityMoneyAccess" (
    "id" TEXT NOT NULL,
    "activityId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "grantedByUserId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ActivityMoneyAccess_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ActivityAuditEntry" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "activityId" TEXT NOT NULL,
    "actorUserId" TEXT NOT NULL,
    "actorEmail" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "before" JSONB,
    "after" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ActivityAuditEntry_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "Activity_eventId_key" ON "Activity"("eventId");

-- CreateIndex
CREATE INDEX "Activity_tenantId_isArchived_firstDate_lastDate_idx" ON "Activity"("tenantId", "isArchived", "firstDate", "lastDate");

-- CreateIndex
CREATE INDEX "Activity_vendorSpaceId_idx" ON "Activity"("vendorSpaceId");

-- CreateIndex
CREATE INDEX "Activity_linkedEventId_idx" ON "Activity"("linkedEventId");

-- CreateIndex
CREATE INDEX "Activity_createdByUserId_idx" ON "Activity"("createdByUserId");

-- CreateIndex
CREATE UNIQUE INDEX "ActivityDay_eventDayId_key" ON "ActivityDay"("eventDayId");

-- CreateIndex
CREATE INDEX "ActivityDay_activityId_date_idx" ON "ActivityDay"("activityId", "date");

-- CreateIndex
CREATE INDEX "ActivityMember_userId_idx" ON "ActivityMember"("userId");

-- CreateIndex
CREATE UNIQUE INDEX "ActivityMember_activityId_userId_key" ON "ActivityMember"("activityId", "userId");

-- CreateIndex
CREATE INDEX "ActivityMoneyAccess_userId_idx" ON "ActivityMoneyAccess"("userId");

-- CreateIndex
CREATE UNIQUE INDEX "ActivityMoneyAccess_activityId_userId_key" ON "ActivityMoneyAccess"("activityId", "userId");

-- CreateIndex
CREATE INDEX "ActivityAuditEntry_activityId_createdAt_idx" ON "ActivityAuditEntry"("activityId", "createdAt");

-- CreateIndex
CREATE INDEX "ActivityAuditEntry_tenantId_createdAt_idx" ON "ActivityAuditEntry"("tenantId", "createdAt");

-- AddForeignKey
ALTER TABLE "Activity" ADD CONSTRAINT "Activity_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Activity" ADD CONSTRAINT "Activity_vendorSpaceId_fkey" FOREIGN KEY ("vendorSpaceId") REFERENCES "VendorSpace"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Activity" ADD CONSTRAINT "Activity_eventId_fkey" FOREIGN KEY ("eventId") REFERENCES "Event"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Activity" ADD CONSTRAINT "Activity_linkedEventId_fkey" FOREIGN KEY ("linkedEventId") REFERENCES "Event"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Activity" ADD CONSTRAINT "Activity_createdByUserId_fkey" FOREIGN KEY ("createdByUserId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ActivityDay" ADD CONSTRAINT "ActivityDay_activityId_fkey" FOREIGN KEY ("activityId") REFERENCES "Activity"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ActivityDay" ADD CONSTRAINT "ActivityDay_eventDayId_fkey" FOREIGN KEY ("eventDayId") REFERENCES "EventDay"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ActivityMember" ADD CONSTRAINT "ActivityMember_activityId_fkey" FOREIGN KEY ("activityId") REFERENCES "Activity"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ActivityMember" ADD CONSTRAINT "ActivityMember_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ActivityMoneyAccess" ADD CONSTRAINT "ActivityMoneyAccess_activityId_fkey" FOREIGN KEY ("activityId") REFERENCES "Activity"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ActivityMoneyAccess" ADD CONSTRAINT "ActivityMoneyAccess_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


ALTER TABLE "Activity" ADD CONSTRAINT "Activity_kind_shape" CHECK (
  ("kind" = 'EVENT' AND "eventId" IS NOT NULL AND "linkedEventId" IS NULL AND "vendorSpaceId" IS NULL)
  OR ("kind" = 'CUSTOM' AND "eventId" IS NULL)
);

ALTER TABLE "ActivityDay" ADD CONSTRAINT "ActivityDay_all_day_no_times" CHECK (
  NOT "allDay" OR ("startTime" IS NULL AND "endTime" IS NULL)
);
