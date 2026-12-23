import { Router, type Request, type Response } from 'express';
import { requireFeature } from '../../shared/middleware/feature.middleware.js';
import { publicApiGuard } from './api-key.middleware.js';

// ─────────────────────────────────────────
//  THE PUBLIC API, /public/v1 (Ticket 18; publicWebsite)
//
//  What e-velope's public website reads, with a publishable key (the
//  X-Api-Key header) and never a sign-in. Off (publicWebsite): 404 for
//  every caller, before any key is looked at. Every route is behind the
//  key gate (api-key.middleware.ts). Round 1 has only:
//
//  GET /public/v1/ping  -> { status: 'ok', data: { ok: true } }, proving a
//                          key works from where it's called. Reads nothing.
//
//  Round 2 adds the upcoming events and vendors here. Whatever a route
//  returns is public data through an explicit allowlist (STEERING
//  "Guest-facing responses").
// ─────────────────────────────────────────

const router = Router();
router.use(requireFeature('publicWebsite'), ...publicApiGuard);

router.get('/ping', (_req: Request, res: Response) => {
  res.set('Cache-Control', 'no-store');
  res.status(200).json({ status: 'ok', data: { ok: true } });
});

export default router;
