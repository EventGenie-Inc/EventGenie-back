-- ─────────────────────────────────────────
--  EG-84, ROUND 3: to-do lists on activities (additive only: one enum, one
--  table). See ActivityTodo in schema.prisma. The two CHECKs at the end are
--  ones Prisma can't express.
-- ─────────────────────────────────────────

-- CreateEnum
CREATE TYPE "ActivityTodoStatus" AS ENUM ('OPEN', 'DONE');

-- CreateTable
CREATE TABLE "ActivityTodo" (
    "id" TEXT NOT NULL,
    "activityId" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "notes" TEXT,
    "assigneeUserId" TEXT,
    "dueDate" DATE,
    "dueTime" TIMESTAMP(3),
    "status" "ActivityTodoStatus" NOT NULL DEFAULT 'OPEN',
    "doneByUserId" TEXT,
    "doneAt" TIMESTAMP(3),
    "sortOrder" INTEGER NOT NULL,
    "createdByUserId" TEXT NOT NULL,
    "isArchived" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "updatedBy" TEXT NOT NULL,

    CONSTRAINT "ActivityTodo_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "ActivityTodo_activityId_isArchived_sortOrder_idx" ON "ActivityTodo"("activityId", "isArchived", "sortOrder");

-- CreateIndex
CREATE INDEX "ActivityTodo_assigneeUserId_isArchived_status_idx" ON "ActivityTodo"("assigneeUserId", "isArchived", "status");

-- AddForeignKey
ALTER TABLE "ActivityTodo" ADD CONSTRAINT "ActivityTodo_activityId_fkey" FOREIGN KEY ("activityId") REFERENCES "Activity"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ActivityTodo" ADD CONSTRAINT "ActivityTodo_assigneeUserId_fkey" FOREIGN KEY ("assigneeUserId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ActivityTodo" ADD CONSTRAINT "ActivityTodo_doneByUserId_fkey" FOREIGN KEY ("doneByUserId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ActivityTodo" ADD CONSTRAINT "ActivityTodo_createdByUserId_fkey" FOREIGN KEY ("createdByUserId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


ALTER TABLE "ActivityTodo" ADD CONSTRAINT "ActivityTodo_time_needs_date" CHECK ("dueTime" IS NULL OR "dueDate" IS NOT NULL);

ALTER TABLE "ActivityTodo" ADD CONSTRAINT "ActivityTodo_done_at" CHECK (("status" = 'DONE') = ("doneAt" IS NOT NULL));
