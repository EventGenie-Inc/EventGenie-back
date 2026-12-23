-- Ticket 16, Round 6 (Levy, 23 Dec): vendor discovery matches text without
-- regard to case or accents ("cafe" finds "Café"), in SQL
-- (src/modules/vendor/vendor-discovery.ts). Additive: a trusted extension,
-- no table changes. Not in schema.prisma (no postgresqlExtensions preview
-- feature), so db:check-drift doesn't see it.
CREATE EXTENSION IF NOT EXISTS unaccent;
