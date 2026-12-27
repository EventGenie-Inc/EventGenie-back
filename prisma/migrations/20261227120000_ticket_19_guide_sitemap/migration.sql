-- ─────────────────────────────────────────
--  TICKET 19, ROUND 1: the Get Started Guide, and events' own addresses on
--  the website (additive only)
--
--  GuideFolder and GuideVideo; a StoredFile kind for the videos, and the
--  Cloudinary account a file is in (null: the main one, every file so far);
--  Event.websiteId, the short id in /upcoming-events/<name>-<id>, given the
--  first time the website reads the event. Nothing existing changes and
--  nothing is backfilled.
-- ─────────────────────────────────────────

ALTER TYPE "StoredFileKind" ADD VALUE 'GUIDE_VIDEO';

ALTER TABLE "StoredFile" ADD COLUMN "cloudName" TEXT;

ALTER TABLE "Event" ADD COLUMN "websiteId" TEXT;
CREATE UNIQUE INDEX "Event_websiteId_key" ON "Event"("websiteId");

CREATE TABLE "GuideFolder" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "isPublished" BOOLEAN NOT NULL DEFAULT false,
    "createdById" TEXT NOT NULL,
    "updatedById" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "GuideFolder_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "GuideVideo" (
    "id" TEXT NOT NULL,
    "folderId" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "description" TEXT,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "isPublished" BOOLEAN NOT NULL DEFAULT false,
    "storedFileId" TEXT NOT NULL,
    "durationSeconds" INTEGER,
    "width" INTEGER,
    "height" INTEGER,
    "createdById" TEXT NOT NULL,
    "updatedById" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "GuideVideo_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "GuideFolder_sortOrder_idx" ON "GuideFolder"("sortOrder");
CREATE UNIQUE INDEX "GuideVideo_storedFileId_key" ON "GuideVideo"("storedFileId");
CREATE INDEX "GuideVideo_folderId_sortOrder_idx" ON "GuideVideo"("folderId", "sortOrder");

-- RESTRICT: a folder with videos can't be removed, nor a video's file row.
ALTER TABLE "GuideVideo" ADD CONSTRAINT "GuideVideo_folderId_fkey" FOREIGN KEY ("folderId") REFERENCES "GuideFolder"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "GuideVideo" ADD CONSTRAINT "GuideVideo_storedFileId_fkey" FOREIGN KEY ("storedFileId") REFERENCES "StoredFile"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
