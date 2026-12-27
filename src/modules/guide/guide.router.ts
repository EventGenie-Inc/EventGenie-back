import { Router, type NextFunction, type Request, type Response } from 'express';
import { authenticate } from '../../shared/middleware/auth.middleware.js';
import { requireSuperAdminHidden } from '../../shared/middleware/role.middleware.js';
import { designUploadSignatureLimiter } from '../../shared/middleware/rate-limit.middleware.js';
import { type AuthenticatedRequest } from '../../shared/types/common.types.js';
import { guideService } from './guide.service.js';

// ─────────────────────────────────────────
//  THE GET STARTED GUIDE, /api/admin/guide (Ticket 19; super admin only,
//  anyone else gets the global 404; every change audited). The website reads
//  it at GET /public/v1/guide. Not behind publicWebsite: the guide is live
//  before the rest of the public website is.
//
//    GET    /                          every folder with its videos, in order
//    POST   /folders                   { name, description?, isPublished? }
//    PUT    /folders/order             { folderIds }
//    PUT    /folders/:id               any of the same
//    DELETE /folders/:id               an empty one only (409 GUIDE_FOLDER_NOT_EMPTY)
//    PUT    /folders/:id/videos/order  { videoIds }
//    POST   /videos/upload-signature   a signed video upload
//    POST   /videos                    { folderId, publicId, title, description?, isPublished?, durationSeconds? }
//    PUT    /videos/:id                { title?, description?, isPublished?, folderId? }
//    DELETE /videos/:id                and its file
// ─────────────────────────────────────────

const wrap = (fn: (req: AuthenticatedRequest) => Promise<unknown>, status = 200) =>
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      res.status(status).json({ status: 'ok', data: await fn(req as AuthenticatedRequest) });
    } catch (err) { next(err); }
  };

const id = (req: Request): string => req.params['id'] as string;

export const adminGuideRouter = Router();
adminGuideRouter.use(authenticate, requireSuperAdminHidden);

adminGuideRouter.get('/', wrap(() => guideService.list()));
adminGuideRouter.post('/folders', wrap((req) => guideService.createFolder(req.body, req.user.id), 201));
adminGuideRouter.put('/folders/order', wrap((req) => guideService.reorderFolders(req.body, req.user.id)));
adminGuideRouter.put('/folders/:id', wrap((req) => guideService.updateFolder(id(req), req.body, req.user.id)));
adminGuideRouter.delete('/folders/:id', wrap((req) => guideService.removeFolder(id(req), req.user.id)));
adminGuideRouter.put('/folders/:id/videos/order', wrap((req) => guideService.reorderVideos(id(req), req.body, req.user.id)));
adminGuideRouter.post('/videos/upload-signature', designUploadSignatureLimiter, wrap((req) => guideService.signVideoUpload(req.user.id)));
adminGuideRouter.post('/videos', wrap((req) => guideService.createVideo(req.body, req.user.id), 201));
adminGuideRouter.put('/videos/:id', wrap((req) => guideService.updateVideo(id(req), req.body, req.user.id)));
adminGuideRouter.delete('/videos/:id', wrap((req) => guideService.removeVideo(id(req), req.user.id)));
