import { type SubscriptionTier } from '@prisma/client';

export interface CreateSubscriptionTierConfigDto {
  tier: SubscriptionTier;
  // number | null — null is a meaningful value for all five limits
  // (unlimited, STEERING.md "Tier enforcement"), not a missing one, and a
  // SUPER_ADMIN must be able to send it explicitly to set a tier back to
  // unlimited. Validated and normalised (blank string -> null) by
  // tier-limit-validation.util.ts's normalizeTierLimits.
  maxEvents?: number | null;
  // maxGuestsPerEvent: no longer accepted (Ticket 14, Round 7); sent, it is
  // ignored.
  maxSmsPerMonth?: number | null;
  maxVendorSpaces?: number | null;
  maxMemoryHubBytesPerEvent?: number | null;
  // Guests' documents: the event's allowance and one document's limit, in
  // bytes (null = unlimited; one document: the route's fixed ceiling).
  maxDocumentBytesPerEvent?: number | null;
  maxDocumentBytesPerFile?: number | null;
  // Ticket 14 (Round 1: settings only). null = unlimited, 0 = none.
  maxSeats?: number | null;
  emailCredits?: number | null;
  reminderRoundsPerPeriod?: number | null;
  announcementsPerPeriod?: number | null;
  emailEnabled: boolean;
  smsEnabled: boolean;
  vendorMarketplace: boolean;
  memoryHubEnabled: boolean;
  guestExportEnabled: boolean;
  // Free Pilot — tier-capabilities.util.ts. Optional on create: an omitted
  // one gets that tier's old in-code default.
  publicEventsEnabled?: boolean;
  paidTicketingEnabled?: boolean;
  customRsvpFieldsEnabled?: boolean;
  // vendorPriorityPlacement: no longer accepted (Ticket 16, Round 1); sent,
  // it is ignored.
  qrCheckInEnabled?: boolean;
  invitationDesignsEnabled?: boolean;
  // The events calendar. Optional on create: an omitted one is on except on Free
  // and Spark, which starts as a copy of Free (tier-capabilities.util.ts).
  eventCalendarEnabled?: boolean;
  // Ticket 18, the public website. Optional on create: an omitted
  // publicEventsOnWebsite is on except on Free and Spark
  // (tier-capabilities.util.ts); an omitted publicVendorListing is off.
  publicEventsOnWebsite?: boolean;
  publicVendorListing?: boolean;
  // Ticket 21: the vendor public page. Omitted on create: off.
  vendorPublicPage?: boolean;
  // e-velope's ticket commission, basis points 0 to 1000 (200 = 2%); 422
  // TICKET_COMMISSION_OUT_OF_RANGE outside it. Omitted on create: 200.
  ticketCommissionBps?: number;
}

export interface UpdateSubscriptionTierConfigDto {
  // See CreateSubscriptionTierConfigDto's comment.
  maxEvents?: number | null;
  maxSmsPerMonth?: number | null;
  maxVendorSpaces?: number | null;
  maxMemoryHubBytesPerEvent?: number | null;
  maxDocumentBytesPerEvent?: number | null;
  maxDocumentBytesPerFile?: number | null;
  // Ticket 14 (Round 1: settings only). null = unlimited, 0 = none.
  maxSeats?: number | null;
  emailCredits?: number | null;
  reminderRoundsPerPeriod?: number | null;
  announcementsPerPeriod?: number | null;
  emailEnabled?: boolean;
  smsEnabled?: boolean;
  vendorMarketplace?: boolean;
  memoryHubEnabled?: boolean;
  guestExportEnabled?: boolean;
  publicEventsEnabled?: boolean;
  paidTicketingEnabled?: boolean;
  customRsvpFieldsEnabled?: boolean;
  qrCheckInEnabled?: boolean;
  invitationDesignsEnabled?: boolean;
  eventCalendarEnabled?: boolean;
  publicEventsOnWebsite?: boolean;
  publicVendorListing?: boolean;
  vendorPublicPage?: boolean;
  // e-velope's ticket commission, basis points 0 to 1000 (200 = 2%); 422
  // TICKET_COMMISSION_OUT_OF_RANGE outside it. Omitted on create: 200.
  ticketCommissionBps?: number;
  isAvailable?: boolean;
}