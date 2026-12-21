-- Ticket 14, Round 4 (2026-12-15): a team member locked out by a drop in
-- the organisation's seat limit (Part B). Separate from suspension
-- (isActive / isArchived): a locked member keeps their Firebase account,
-- so sign-in reaches the API, which refuses them with its own message.
-- Additive and guarded: every existing user is unlocked (both null).
ALTER TABLE "User" ADD COLUMN IF NOT EXISTS "lockedAt" TIMESTAMP(3);
ALTER TABLE "User" ADD COLUMN IF NOT EXISTS "lockedReason" TEXT;
