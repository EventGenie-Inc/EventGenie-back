import { Router, type Request, type Response, type NextFunction } from 'express';
import { authenticate } from '../../shared/middleware/auth.middleware.js';
import { requireFeature } from '../../shared/middleware/feature.middleware.js';
import { requireSuperAdminHidden } from '../../shared/middleware/role.middleware.js';
import { type AuthenticatedRequest } from '../../shared/types/common.types.js';
import { apiKeyService } from './api-key.service.js';

// ─────────────────────────────────────────
//  PUBLIC API KEYS (super admin only; anyone else gets the global 404)
//  /api/admin/api-keys              GET  list (prefix only), POST make one
//                                        { name, allowedOrigins, kind?,
//                                        rateLimitPerMinute? } (201, the full
//                                        key in data.key, this once)
//  /api/admin/api-keys/:id          PATCH { name?, rateLimitPerMinute? }
//  /api/admin/api-keys/:id/revoke   POST revoke (409 if already revoked)
//  Behind publicWebsite (a super admin passes it, as everywhere).
// ─────────────────────────────────────────

const router = Router();
router.use(authenticate, requireFeature('publicWebsite'), requireSuperAdminHidden);

router.get('/', async (_req: Request, res: Response, next: NextFunction) => {
  try {
    res.status(200).json({ status: 'ok', data: await apiKeyService.list() });
  } catch (err) { next(err); }
});

router.post('/', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const auth = req as AuthenticatedRequest;
    // Never cached anywhere: the only time the key is ever sent.
    res.set('Cache-Control', 'no-store');
    res.status(201).json({ status: 'ok', data: await apiKeyService.create(req.body, auth.user.id) });
  } catch (err) { next(err); }
});

router.patch('/:id', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const auth = req as AuthenticatedRequest;
    res.status(200).json({ status: 'ok', data: await apiKeyService.update(req.params['id'] as string, req.body, auth.user.id) });
  } catch (err) { next(err); }
});

router.post('/:id/revoke', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const auth = req as AuthenticatedRequest;
    res.status(200).json({ status: 'ok', data: await apiKeyService.revoke(req.params['id'] as string, auth.user.id) });
  } catch (err) { next(err); }
});

export default router;
