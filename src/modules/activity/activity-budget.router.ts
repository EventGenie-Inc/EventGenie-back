import { Router, type Request, type Response, type NextFunction } from 'express';
import { proofUploadSignatureLimiter } from '../../shared/middleware/rate-limit.middleware.js';
import { activityBudgetService as budget } from './activity-budget.service.js';
import { actorOf, answer, activityGuards, param } from './activity.router.js';
import { moneyService } from './money.service.js';

// ─────────────────────────────────────────
//  /api/activities/:id/budget                       GET, PUT { plannedTotal }
//  /api/activities/:id/budget/entries               POST
//  /api/activities/:id/budget/entries/:entryId      PUT, DELETE (soft)
//  .../entries/:entryId/restore                     POST
//  .../entries/:entryId/proofs/signature            POST
//  .../entries/:entryId/proofs                      POST { publicId, fileName }
//  .../entries/:entryId/proofs/:proofId             DELETE
//  .../entries/:entryId/proofs/:proofId/link?download=true  GET
//
//  /api/money/summary?from&to&owner=                GET
//  /api/money/export?from&to&owner=                 GET (CSV)
//  /api/money/categories                            GET, POST { name, direction? }
//  /api/money/categories/:id                        PUT, DELETE (archive)
//  /api/money/categories/:id/restore                POST
//
//  Behind the same guards as the activities; who sees money is the services'.
//  Nothing about money is kept by a browser or a proxy (no-store).
// ─────────────────────────────────────────

const noStore = (_req: Request, res: Response, next: NextFunction): void => {
  res.set('Cache-Control', 'no-store');
  next();
};

export const activityBudgetRouter = Router();
activityBudgetRouter.use('/:id/budget', ...activityGuards, noStore);
const ENTRY = '/:id/budget/entries/:entryId';
activityBudgetRouter.get('/:id/budget', answer((req, actor) => budget.get(param(req, 'id'), actor)));
activityBudgetRouter.put('/:id/budget', answer((req, actor) => budget.setPlannedTotal(param(req, 'id'), actor, req.body)));
activityBudgetRouter.post('/:id/budget/entries', answer((req, actor) => budget.addEntry(param(req, 'id'), actor, req.body), 201));
activityBudgetRouter.put(ENTRY, answer((req, actor) => budget.updateEntry(param(req, 'id'), param(req, 'entryId'), actor, req.body)));
activityBudgetRouter.delete(ENTRY, answer((req, actor) => budget.deleteEntry(param(req, 'id'), param(req, 'entryId'), actor)));
activityBudgetRouter.post(`${ENTRY}/restore`, answer((req, actor) => budget.restoreEntry(param(req, 'id'), param(req, 'entryId'), actor)));
activityBudgetRouter.post(`${ENTRY}/proofs/signature`, proofUploadSignatureLimiter, answer((req, actor) => budget.signProof(param(req, 'id'), param(req, 'entryId'), actor)));
activityBudgetRouter.post(`${ENTRY}/proofs`, answer((req, actor) => budget.addProof(param(req, 'id'), param(req, 'entryId'), actor, req.body), 201));
activityBudgetRouter.delete(`${ENTRY}/proofs/:proofId`, answer((req, actor) => budget.removeProof(param(req, 'id'), param(req, 'entryId'), param(req, 'proofId'), actor)));
activityBudgetRouter.get(`${ENTRY}/proofs/:proofId/link`, answer((req, actor) => budget.getProofLink(param(req, 'id'), param(req, 'entryId'), param(req, 'proofId'), actor, { download: req.query['download'] })));

const query = (req: Request) => ({ from: req.query['from'], to: req.query['to'], owner: req.query['owner'] });

export const moneyRouter = Router();
moneyRouter.use(...activityGuards, noStore);
moneyRouter.get('/summary', answer((req, actor) => moneyService.getSummary(actor, query(req))));
moneyRouter.get('/export', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { fileName, csv } = await moneyService.exportCsv(actorOf(req), query(req));
    res.status(200).set('Content-Type', 'text/csv; charset=utf-8').set('Content-Disposition', `attachment; filename="${fileName}"`).send(csv);
  } catch (err) { next(err); }
});
moneyRouter.get('/categories', answer((_req, actor) => moneyService.getCategories(actor)));
moneyRouter.post('/categories', answer((req, actor) => moneyService.createCategory(actor, req.body), 201));
moneyRouter.put('/categories/:id', answer((req, actor) => moneyService.updateCategory(param(req, 'id'), actor, req.body)));
moneyRouter.delete('/categories/:id', answer((req, actor) => moneyService.archiveCategory(param(req, 'id'), actor)));
moneyRouter.post('/categories/:id/restore', answer((req, actor) => moneyService.restoreCategory(param(req, 'id'), actor)));
