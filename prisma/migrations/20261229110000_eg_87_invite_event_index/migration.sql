-- EG-87, Round 1: an event's invites, for the organisation dashboard's guest
-- and check-in counts. Without it each count reads every organisation's
-- invites. Additive: an index only. Building it holds off writes to Invite
-- for as long as that takes (well under a second at 250,000 rows).
CREATE INDEX "Invite_eventId_idx" ON "Invite"("eventId");
