-- ─────────────────────────────────────────
--  COUNTING AN EVENT'S GUESTS (EG-80, Round 3d; docs/changelog/,
--  eg-80-seat-count). Additive only: three indexes.
--
--  The counts read an event's guests, and a day's answers, whole and once
--  (src/shared/prisma/set-join.util.ts): each now by its own index. A host's
--  plus-ones had none, so every reply locking its party, and every guest
--  deleted, read the whole table.
-- ─────────────────────────────────────────

CREATE INDEX "Guest_eventId_idx" ON "Guest"("eventId");
CREATE INDEX "Guest_hostGuestId_idx" ON "Guest"("hostGuestId");
CREATE INDEX "Attendance_eventDayId_idx" ON "Attendance"("eventDayId");
