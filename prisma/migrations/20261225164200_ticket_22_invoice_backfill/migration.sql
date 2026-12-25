-- Ticket 22, Round 3: data only, nothing removed or overwritten.
--
-- 1. The billing settings row, with the issuer's legal name Levy gave
--    (MashWare (Pty) Ltd). The registration number, address and contact
--    email stay empty until the super admin sets them; invoices can't be
--    sent before.
-- 2. A PAID invoice (FIRST_MONTH) for every Round 1 quote payment that was
--    confirmed (PAID, or since refunded or reversed) and has none yet,
--    numbered from the gap-free counter's INVOICE scope in the order the
--    payments were confirmed, per South African year, as the app numbers
--    them (document-number.util.ts).
-- 3. The grace period for an organisation whose custom tier a quote's
--    payment made and that has no grace end yet: its end date plus the
--    settings' grace days (5), as each payment now sets it.
-- Safe to run twice: each step skips what is already there.

INSERT INTO "CustomPlanBillingSettings" ("id", "legalName", "graceDays", "updatedAt")
VALUES ('default', 'MashWare (Pty) Ltd', 5, CURRENT_TIMESTAMP)
ON CONFLICT ("id") DO NOTHING;

DO $$
DECLARE
  rec RECORD;
  yr INT;
  val INT;
  settings RECORD;
BEGIN
  SELECT * INTO settings FROM "CustomPlanBillingSettings" WHERE "id" = 'default';
  FOR rec IN
    SELECT p."id" AS "paymentId", p."tenantId", p."quoteId", p."amountCents", p."currency", p."confirmedAt",
           p."periodStart", p."periodEnd", p."customTierId", q."number" AS "quoteNumber",
           t."name" AS "organisationName", t."email" AS "tenantEmail",
           r."contactName", r."contactEmail"
    FROM "CustomPlanQuotePayment" p
    JOIN "CustomPlanQuote" q ON q."id" = p."quoteId"
    JOIN "Tenant" t ON t."id" = p."tenantId"
    LEFT JOIN "CustomTierRequest" r ON r."id" = q."requestId"
    WHERE p."invoiceId" IS NULL
      AND p."status" IN ('PAID', 'REFUNDED', 'REVERSED')
      AND p."confirmedAt" IS NOT NULL AND p."periodStart" IS NOT NULL AND p."periodEnd" IS NOT NULL
      AND p."customTierId" IS NOT NULL
      AND NOT EXISTS (SELECT 1 FROM "CustomPlanInvoice" i WHERE i."paymentId" = p."id")
    ORDER BY p."confirmedAt", p."id"
  LOOP
    yr := EXTRACT(YEAR FROM (rec."confirmedAt" + INTERVAL '2 hours'))::INT;
    INSERT INTO "DocumentNumberCounter" ("scope", "lastValue", "updatedAt")
    VALUES ('INVOICE:' || yr, 1, NOW())
    ON CONFLICT ("scope") DO UPDATE SET "lastValue" = "DocumentNumberCounter"."lastValue" + 1, "updatedAt" = NOW()
    RETURNING "lastValue" INTO val;

    INSERT INTO "CustomPlanInvoice" (
      "id", "number", "kind", "tenantId", "quoteId", "customTierId", "status", "issuer", "customer", "items",
      "amountCents", "currency", "periodStart", "periodEnd", "issuedAt", "dueAt", "paidAt", "paymentId", "createdAt", "updatedAt"
    ) VALUES (
      'inv_' || md5(rec."paymentId"),
      'EVL-INV-' || yr || '-' || CASE WHEN val < 10000 THEN lpad(val::TEXT, 4, '0') ELSE val::TEXT END,
      'FIRST_MONTH', rec."tenantId", rec."quoteId", rec."customTierId", 'PAID',
      jsonb_build_object(
        'legalName', settings."legalName", 'registrationNumber', settings."registrationNumber", 'address', settings."address",
        'contactEmail', settings."contactEmail", 'bankingDetails', settings."bankingDetails", 'footerNote', settings."footerNote"
      ),
      jsonb_build_object('organisationName', rec."organisationName", 'contactName', rec."contactName", 'contactEmail', COALESCE(rec."contactEmail", rec."tenantEmail")),
      jsonb_build_array(jsonb_build_object('description', 'Custom plan (quote ' || rec."quoteNumber" || '), first month', 'amountCents', rec."amountCents")),
      rec."amountCents", rec."currency", rec."periodStart", rec."periodEnd", rec."confirmedAt", rec."periodStart", rec."confirmedAt",
      rec."paymentId", NOW(), NOW()
    );
  END LOOP;
END $$;

UPDATE "Tenant" t
SET "customTierGraceEndsAt" = t."customTierEndsAt" + make_interval(days => (SELECT "graceDays" FROM "CustomPlanBillingSettings" WHERE "id" = 'default'))
WHERE t."customTierGraceEndsAt" IS NULL
  AND t."customTierEndsAt" IS NOT NULL
  AND t."customTierId" IS NOT NULL
  AND EXISTS (SELECT 1 FROM "CustomPlanQuote" q WHERE q."customTierId" = t."customTierId" AND q."tenantId" = t."id" AND q."status" = 'PAID');
