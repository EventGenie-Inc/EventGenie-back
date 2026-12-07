import { Router, type NextFunction, type Request, type Response } from 'express';
import { getFeatureFlags } from '../../shared/features/feature-flags.js';
import { getPublicTicketCommission } from '../ticket-sales/ticket-commission-public.js';

// Public, no authentication: the frontend reads this before anyone signs
// in, to decide which navigation, routes and buttons exist at all. It is
// the frontend's only source for the flags; it keeps no copy of its own.
// /features carries nothing but a boolean per feature name
// (feature-flags.ts); /ticket-commission the public plans' rates.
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

export default router;
