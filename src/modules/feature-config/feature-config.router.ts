import { Router, type NextFunction, type Request, type Response } from 'express';
import { getFeatureFlags } from '../../shared/features/feature-flags.js';
import { getPublicTicketCommission } from '../ticket-sales/ticket-commission-public.js';
import { getPublicPlans } from '../subscription/subscription-plans-public.js';
import { creditPriceSettingsService } from '../credit-purchase/credit-price-settings.service.js';

// Public, no authentication: the frontend reads this before anyone signs
// in, to decide which navigation, routes and buttons exist at all. It is
// the frontend's only source for the flags; it keeps no copy of its own.
// /features carries nothing but a boolean per feature name
// (feature-flags.ts); /ticket-commission the public plans' rates; /plans
// the standard plans' prices and which can be bought.
const router = Router();

// GET /api/config/features -> { vendors: true, ticketing: false, ... }
router.get('/features', (_req: Request, res: Response) => {
  res.status(200).json({ status: 'ok', data: getFeatureFlags() });
});

// GET /api/config/ticket-commission -> the standard plans' and Event Pass
// tiers' ticket commission, in basis points (Ticket 9, Round C; for the
// public Pricing page). Never a custom tier's (ticket-commission-public.ts).
// Cached for 5 minutes by browsers and shared caches: the same for everyone,
// and a super admin's edit may take that long to show.
router.get('/ticket-commission', async (_req: Request, res: Response, next: NextFunction) => {
  try {
    const data = await getPublicTicketCommission();
    res.set('Cache-Control', 'public, max-age=300');
    res.status(200).json({ status: 'ok', data });
  } catch (err) { next(err); }
});

// GET /api/config/plans -> { currency, onceOffDays, plans: [{ tier,
// pricesCents, offered, onceOffPriceCents (Round 8; null for FREE),
// maxSmsPerMonth, emailCredits, reminderRoundsPerPeriod,
// announcementsPerPeriod, maxSeats, maxEvents, and while publicWebsite is
// on publicEventsOnWebsite and publicVendorListing (Ticket 18) and
// vendorPublicPage (Ticket 21) }] } for FREE, SPARK,
// CELEBRATE and ELEVATE (Ticket 14, Round 2b; the limits Round 7c, null
// unlimited; for the public Pricing page and the subscription pages). No
// tenant data, no custom tiers (subscription-plans-public.ts). Cached for 5
// minutes like /ticket-commission: setting Spark's plan codes, or a super
// admin's change to a plan's settings, may take that long to show.
router.get('/plans', async (_req: Request, res: Response, next: NextFunction) => {
  try {
    const data = await getPublicPlans();
    res.set('Cache-Control', 'public, max-age=300');
    res.status(200).json({ status: 'ok', data });
  } catch (err) { next(err); }
});

// GET /api/config/credit-prices -> the prices and minimums of extra credits
// (Ticket 14, Round 7; for the buying calculator): { currency, smsUnitCents,
// smsVolumeUnitCents, smsVolumeMinQuantity, smsMinQuantity, emailUnitCents,
// emailMinQuantity, reminderRoundGuestCents, reminderRoundMinCents,
// announcementGuestCents, announcementPackMinCents, orderMinCents,
// announcementPackSize, updatedAt }. The same for everyone; cached for 5
// minutes like /plans, so a super admin's change may take that long to
// show. The purchase always prices from the settings themselves.
router.get('/credit-prices', async (_req: Request, res: Response, next: NextFunction) => {
  try {
    const data = await creditPriceSettingsService.get();
    res.set('Cache-Control', 'public, max-age=300');
    res.status(200).json({ status: 'ok', data });
  } catch (err) { next(err); }
});

export default router;
