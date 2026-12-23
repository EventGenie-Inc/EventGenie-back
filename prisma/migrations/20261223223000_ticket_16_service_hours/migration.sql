-- Ticket 16, Round 8 (Levy, 23 Dec): a vendor service's hours as one
-- structured field, a list of { day, open, close }. Additive and nullable
-- (null: the vendor hasn't set hours). The old free-text operatingDays and
-- operatingHours are not converted (dev test data only); they stay unused
-- and are dropped in the later clean-up.
ALTER TABLE "VendorService" ADD COLUMN "operatingSchedule" JSONB;
