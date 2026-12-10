-- Ticket 14, Round 2 (c): the SPARK settings row, starting as an exact copy
-- of FREE's (Levy sets Spark's real values in the super admin). Where FREE
-- has no row (a new database before its seed), nothing is inserted and the
-- seed creates both. A SPARK row that already exists is left alone.
INSERT INTO "SubscriptionTierConfig" (
  "tier", "maxEvents", "maxGuestsPerEvent", "maxSmsPerMonth", "emailEnabled", "smsEnabled",
  "vendorMarketplace", "memoryHubEnabled", "dragDropBuilder", "isAvailable", "updatedAt",
  "maxVendorSpaces", "maxMemoryHubBytesPerEvent", "guestExportEnabled", "publicEventsEnabled",
  "paidTicketingEnabled", "customRsvpFieldsEnabled", "vendorPriorityPlacement",
  "maxDocumentBytesPerEvent", "maxDocumentBytesPerFile", "qrCheckInEnabled",
  "invitationDesignsEnabled", "ticketCommissionBps", "eventCalendarEnabled",
  "maxSeats", "emailCredits", "reminderRoundsPerPeriod", "announcementsPerPeriod"
)
SELECT
  'SPARK', "maxEvents", "maxGuestsPerEvent", "maxSmsPerMonth", "emailEnabled", "smsEnabled",
  "vendorMarketplace", "memoryHubEnabled", "dragDropBuilder", "isAvailable", CURRENT_TIMESTAMP,
  "maxVendorSpaces", "maxMemoryHubBytesPerEvent", "guestExportEnabled", "publicEventsEnabled",
  "paidTicketingEnabled", "customRsvpFieldsEnabled", "vendorPriorityPlacement",
  "maxDocumentBytesPerEvent", "maxDocumentBytesPerFile", "qrCheckInEnabled",
  "invitationDesignsEnabled", "ticketCommissionBps", "eventCalendarEnabled",
  "maxSeats", "emailCredits", "reminderRoundsPerPeriod", "announcementsPerPeriod"
FROM "SubscriptionTierConfig"
WHERE "tier" = 'FREE'
ON CONFLICT ("tier") DO NOTHING;
