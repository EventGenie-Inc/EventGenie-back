import prisma from '../../shared/prisma/prisma.client.js';
import { type CreateSubscriptionTierConfigDto, type UpdateSubscriptionTierConfigDto } from './subscription-tier-config.type.js';
import { type SubscriptionTier, type SubscriptionTierConfig } from '@prisma/client';

// maxMemoryHubBytesPerEvent and maxDocumentBytesPerEvent are BIGINT columns
// (limits above 2 GB), which Prisma returns as a JS bigint. Every row leaves
// this file with them as plain numbers instead: a bigint can't be written to JSON (every response
// carrying a config would be a 500) and can't be compared with the
// number of bytes in use. A number holds whole bytes exactly up to 8 PB.
// dragDropBuilder, a setting nothing ever used, is left out (its column
// stays until the design clean-up migration drops it). So is
// maxGuestsPerEvent (Ticket 14, Round 7: it limits nothing; never returned
// or written; its column is dropped after go-live), and
// vendorPriorityPlacement (Ticket 16, Round 1: no prioritisation rule yet;
// the same, its column dropped later).
export type TierConfigRow = Omit<
  SubscriptionTierConfig,
  'maxMemoryHubBytesPerEvent' | 'maxDocumentBytesPerEvent' | 'dragDropBuilder' | 'maxGuestsPerEvent' | 'vendorPriorityPlacement'
> & {
  maxMemoryHubBytesPerEvent: number | null;
  maxDocumentBytesPerEvent: number | null;
};

const toPlain = ({ dragDropBuilder: _unused, maxGuestsPerEvent: _gone, vendorPriorityPlacement: _noRule, ...row }: SubscriptionTierConfig): TierConfigRow => ({
  ...row,
  maxMemoryHubBytesPerEvent: row.maxMemoryHubBytesPerEvent === null ? null : Number(row.maxMemoryHubBytesPerEvent),
  maxDocumentBytesPerEvent: row.maxDocumentBytesPerEvent === null ? null : Number(row.maxDocumentBytesPerEvent),
});
const toPlainOrNull = (row: SubscriptionTierConfig | null): TierConfigRow | null => (row ? toPlain(row) : null);

export const subscriptionTierConfigRepository = {

  findAll: async () =>
    (
      await prisma.subscriptionTierConfig.findMany({
        orderBy: { tier: 'asc' },
      })
    ).map(toPlain),

  findByTier: async (tier: SubscriptionTier) =>
    toPlainOrNull(
      await prisma.subscriptionTierConfig.findUnique({
        where: { tier },
      })
    ),

  create: (data: CreateSubscriptionTierConfigDto) =>
    prisma.subscriptionTierConfig.create({
      data: {
        tier: data.tier,
        maxEvents: data.maxEvents ?? null,
        maxSmsPerMonth: data.maxSmsPerMonth ?? null,
        maxVendorSpaces: data.maxVendorSpaces ?? null,
        maxMemoryHubBytesPerEvent: data.maxMemoryHubBytesPerEvent ?? null,
        maxDocumentBytesPerEvent: data.maxDocumentBytesPerEvent ?? null,
        maxDocumentBytesPerFile: data.maxDocumentBytesPerFile ?? null,
        maxSeats: data.maxSeats ?? null,
        emailCredits: data.emailCredits ?? null,
        reminderRoundsPerPeriod: data.reminderRoundsPerPeriod ?? null,
        announcementsPerPeriod: data.announcementsPerPeriod ?? null,
        emailEnabled: data.emailEnabled,
        smsEnabled: data.smsEnabled,
        vendorMarketplace: data.vendorMarketplace,
        memoryHubEnabled: data.memoryHubEnabled,
        guestExportEnabled: data.guestExportEnabled,
        publicEventsEnabled: data.publicEventsEnabled ?? false,
        paidTicketingEnabled: data.paidTicketingEnabled ?? false,
        customRsvpFieldsEnabled: data.customRsvpFieldsEnabled ?? false,
        qrCheckInEnabled: data.qrCheckInEnabled ?? true,
        invitationDesignsEnabled: data.invitationDesignsEnabled ?? false,
        eventCalendarEnabled: data.eventCalendarEnabled ?? false,
        publicEventsOnWebsite: data.publicEventsOnWebsite ?? false,
        publicVendorListing: data.publicVendorListing ?? false,
        vendorPublicPage: data.vendorPublicPage ?? false,
        ...(data.ticketCommissionBps !== undefined && { ticketCommissionBps: data.ticketCommissionBps }),
      },
    }).then(toPlain),

  update: (tier: SubscriptionTier, data: UpdateSubscriptionTierConfigDto) =>
    prisma.subscriptionTierConfig.update({
      where: { tier },
      data: {
        ...(data.maxEvents !== undefined && { maxEvents: data.maxEvents ?? null }),
        ...(data.maxSmsPerMonth !== undefined && { maxSmsPerMonth: data.maxSmsPerMonth ?? null }),
        ...(data.maxVendorSpaces !== undefined && { maxVendorSpaces: data.maxVendorSpaces ?? null }),
        ...(data.maxMemoryHubBytesPerEvent !== undefined && { maxMemoryHubBytesPerEvent: data.maxMemoryHubBytesPerEvent ?? null }),
        ...(data.maxDocumentBytesPerEvent !== undefined && { maxDocumentBytesPerEvent: data.maxDocumentBytesPerEvent ?? null }),
        ...(data.maxDocumentBytesPerFile !== undefined && { maxDocumentBytesPerFile: data.maxDocumentBytesPerFile ?? null }),
        ...(data.maxSeats !== undefined && { maxSeats: data.maxSeats ?? null }),
        ...(data.emailCredits !== undefined && { emailCredits: data.emailCredits ?? null }),
        ...(data.reminderRoundsPerPeriod !== undefined && { reminderRoundsPerPeriod: data.reminderRoundsPerPeriod ?? null }),
        ...(data.announcementsPerPeriod !== undefined && { announcementsPerPeriod: data.announcementsPerPeriod ?? null }),
        ...(data.emailEnabled !== undefined && { emailEnabled: data.emailEnabled }),
        ...(data.smsEnabled !== undefined && { smsEnabled: data.smsEnabled }),
        ...(data.vendorMarketplace !== undefined && { vendorMarketplace: data.vendorMarketplace }),
        ...(data.memoryHubEnabled !== undefined && { memoryHubEnabled: data.memoryHubEnabled }),
        ...(data.guestExportEnabled !== undefined && { guestExportEnabled: data.guestExportEnabled }),
        ...(data.publicEventsEnabled !== undefined && { publicEventsEnabled: data.publicEventsEnabled }),
        ...(data.paidTicketingEnabled !== undefined && { paidTicketingEnabled: data.paidTicketingEnabled }),
        ...(data.customRsvpFieldsEnabled !== undefined && { customRsvpFieldsEnabled: data.customRsvpFieldsEnabled }),
        ...(data.qrCheckInEnabled !== undefined && { qrCheckInEnabled: data.qrCheckInEnabled }),
        ...(data.invitationDesignsEnabled !== undefined && { invitationDesignsEnabled: data.invitationDesignsEnabled }),
        ...(data.eventCalendarEnabled !== undefined && { eventCalendarEnabled: data.eventCalendarEnabled }),
        ...(data.publicEventsOnWebsite !== undefined && { publicEventsOnWebsite: data.publicEventsOnWebsite }),
        ...(data.publicVendorListing !== undefined && { publicVendorListing: data.publicVendorListing }),
        ...(data.vendorPublicPage !== undefined && { vendorPublicPage: data.vendorPublicPage }),
        ...(data.ticketCommissionBps !== undefined && { ticketCommissionBps: data.ticketCommissionBps }),
        ...(data.isAvailable !== undefined && { isAvailable: data.isAvailable }),
      },
    }).then(toPlain),

  setAvailability: (tier: SubscriptionTier, isAvailable: boolean) =>
    prisma.subscriptionTierConfig.update({
      where: { tier },
      data: { isAvailable },
    }).then(toPlain),
};