-- Ticket 14, Round 2 (b): a new SPARK value, the paid Spark plan. Its own
-- migration: a value added by ADD VALUE can't be used in the transaction
-- that adds it. Placed after FREE, so the order is FREE, SPARK, CELEBRATE,
-- ELEVATE. No row uses it.
ALTER TYPE "SubscriptionTier" ADD VALUE 'SPARK' AFTER 'FREE';
