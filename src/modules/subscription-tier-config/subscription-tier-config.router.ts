import { Router, type Request, type Response, type NextFunction } from 'express';
import { subscriptionTierConfigService } from './subscription-tier-config.service.js';
import { authenticate } from '../../shared/middleware/auth.middleware.js';
import { requireSuperAdmin } from '../../shared/middleware/role.middleware.js';
import { type SubscriptionTier } from '@prisma/client';
import { type AuthenticatedRequest } from '../../shared/types/common.types.js';

const router = Router();

// All subscription tier config routes are SUPER_ADMIN only —
// this is platform-level configuration, not tenant-level
router.use(authenticate, requireSuperAdmin);

// GET /api/subscription-tiers
// Returns all three tier configurations
router.get('/', async (_req: Request, res: Response, next: NextFunction) => {
  try {
    const configs = await subscriptionTierConfigService.getAll();
    res.status(200).json({ status: 'ok', data: configs });
  } catch (err) { next(err); }
});

// GET /api/subscription-tiers/:tier/seat-drop-preview?maxSeats=N
// Ticket 14, Round 4: before saving a lower seat limit, how many
// organisations on the tier would be over it (empty maxSeats: none).
router.get('/:tier/seat-drop-preview', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const tier = req.params['tier'] as SubscriptionTier;
    const preview = await subscriptionTierConfigService.previewSeatDrop(tier, req.query['maxSeats']);
    res.status(200).json({ status: 'ok', data: preview });
  } catch (err) { next(err); }
});

// GET /api/subscription-tiers/:tier
// tier param: FREE | SPARK | CELEBRATE | ELEVATE
router.get('/:tier', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const tier = req.params['tier'] as SubscriptionTier;
    const config = await subscriptionTierConfigService.getByTier(tier);
    res.status(200).json({ status: 'ok', data: config });
  } catch (err) { next(err); }
});

// POST /api/subscription-tiers
// Creates a tier config — used during initial platform setup
router.post('/', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const config = await subscriptionTierConfigService.create(req.body, (req as AuthenticatedRequest).user.id);
    res.status(201).json({ status: 'ok', data: config });
  } catch (err) { next(err); }
});

// PUT /api/subscription-tiers/:tier
// Updates limits and feature flags for a tier
router.put('/:tier', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const tier = req.params['tier'] as SubscriptionTier;
    const config = await subscriptionTierConfigService.update(tier, req.body, (req as AuthenticatedRequest).user.id);
    res.status(200).json({ status: 'ok', data: config });
  } catch (err) { next(err); }
});

// PUT /api/subscription-tiers/:tier/availability
// Hides/shows a tier for NEW registrations only —
// existing tenants on that tier are unaffected
router.put('/:tier/availability', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const tier = req.params['tier'] as SubscriptionTier;
    const { isAvailable } = req.body;
    const config = await subscriptionTierConfigService.setAvailability(tier, isAvailable, (req as AuthenticatedRequest).user.id);
    res.status(200).json({ status: 'ok', data: config });
  } catch (err) { next(err); }
});

export default router;