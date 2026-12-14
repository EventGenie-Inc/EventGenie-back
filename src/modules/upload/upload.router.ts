import { Router, type Request, type Response, type NextFunction } from 'express';
import { authenticate } from '../../shared/middleware/auth.middleware.js';
import { requireEventAdmin, requireVendor } from '../../shared/middleware/role.middleware.js';
import { uploadSignatureLimiter } from '../../shared/middleware/rate-limit.middleware.js';
import { uploadService } from './upload.service.js';
import { type AuthenticatedRequest } from '../../shared/types/common.types.js';
import { isVendorUploadPurpose } from './upload.types.js';

const router = Router();

// Who may ask depends on what for. An event's upload (a cover, Memory Hub):
// any role that can create an event, the same guard as POST /api/events, so
// never a vendor. A vendor space's images: the roles that can save them
// (a super admin, a tenant admin, a vendor; vendor-images.service.ts then
// holds each to their own spaces in their own organisation).
const requireUploadRole = (req: Request, res: Response, next: NextFunction): void =>
  isVendorUploadPurpose((req.body as { purpose?: unknown } | undefined)?.purpose) ? requireVendor(req, res, next) : requireEventAdmin(req, res, next);

router.post('/signature', authenticate, requireUploadRole, uploadSignatureLimiter, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const auth = req as AuthenticatedRequest;
    const result = await uploadService.requestSignature(auth.user.role, auth.user.tenantId, req.body, auth.user.id);
    res.status(200).json({ status: 'ok', data: result });
  } catch (err) { next(err); }
});

export default router;
