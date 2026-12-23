-- Ticket 18, Round 1 (Levy's change): the per-key rate limit is a field on
-- the key, per minute, editable by the super admin. Additive: existing keys
-- get the default.
ALTER TABLE "ApiKey" ADD COLUMN "rateLimitPerMinute" INTEGER NOT NULL DEFAULT 10000;
