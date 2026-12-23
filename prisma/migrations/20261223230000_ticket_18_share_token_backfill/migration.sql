-- Ticket 18, Round 2 (Levy, 23 Dec): an event on e-velope's website needs a
-- public page link, which needs its share token. From now on switching
-- "Show on e-velope's website" on creates one if the event has none
-- (event-switches.service.ts); this gives one to every event already
-- switched on without. Data only, additive: no token is changed or removed.
--
-- The same format and strength as the app's generator
-- (crypto.randomBytes(32).toString('hex'): 64 lowercase hex digits, 256
-- random bits). gen_random_uuid() (core Postgres, a cryptographic random
-- source) gives 32 hex digits of which the version digit (13th) is fixed
-- and the variant digit (17th) only half random; dropping both leaves 30
-- fully random digits. Three of them, cut to 64 digits: 256 random bits,
-- no extension needed. The subquery names the row, so it runs per event.
UPDATE "Event" e
SET "shareToken" = (
  SELECT substr(
    string_agg(
      overlay(overlay(replace(gen_random_uuid()::text, '-', '') PLACING '' FROM 17 FOR 1) PLACING '' FROM 13 FOR 1),
      ''
    ),
    1, 64
  )
  FROM generate_series(1, 3) AS part
  WHERE e."id" IS NOT NULL
)
WHERE e."showOnWebsite" = true AND e."shareToken" IS NULL;
