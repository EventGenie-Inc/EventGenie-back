import { Router } from 'express';
import { activityGuards, answer, param } from './activity.router.js';
import { activityTodoService } from './activity-todo.service.js';

// ─────────────────────────────────────────
//  /api/activities/:activityId/todos                    GET, POST
//  /api/activities/:activityId/todos/assignee-options   GET
//  /api/activities/:activityId/todos/order              PUT { todoIds }
//  /api/activities/:activityId/todos/:todoId            PUT, DELETE (soft)
//  /api/activities/:activityId/todos/:todoId/restore    POST
//  /api/activities/:activityId/todos/:todoId/status     PUT { status }
//  /api/todos/mine?status&from&to                       GET
//  /api/todos?scope=managed&from&to                     GET
//
//  Behind the activities' own guards. Every change answers with the
//  activity's whole to-do list, as GET does.
// ─────────────────────────────────────────

export const activityTodoRouter = Router({ mergeParams: true });
activityTodoRouter.use(...activityGuards);
activityTodoRouter.get('/', answer((req, actor) => activityTodoService.getList(param(req, 'activityId'), actor)));
activityTodoRouter.post('/', answer((req, actor) => activityTodoService.create(param(req, 'activityId'), actor, req.body), 201));
activityTodoRouter.get('/assignee-options', answer((req, actor) => activityTodoService.getAssigneeOptions(param(req, 'activityId'), actor)));
// Above /:todoId, which would take it for a to-do's id.
activityTodoRouter.put('/order', answer((req, actor) => activityTodoService.reorder(param(req, 'activityId'), actor, req.body)));
activityTodoRouter.put('/:todoId', answer((req, actor) => activityTodoService.update(param(req, 'activityId'), param(req, 'todoId'), actor, req.body)));
activityTodoRouter.delete('/:todoId', answer((req, actor) => activityTodoService.archive(param(req, 'activityId'), param(req, 'todoId'), actor)));
activityTodoRouter.post('/:todoId/restore', answer((req, actor) => activityTodoService.restore(param(req, 'activityId'), param(req, 'todoId'), actor)));
activityTodoRouter.put('/:todoId/status', answer((req, actor) => activityTodoService.setStatus(param(req, 'activityId'), param(req, 'todoId'), actor, req.body)));

export const todoListsRouter = Router();
todoListsRouter.use(...activityGuards);
todoListsRouter.get('/mine', answer((req, actor) => activityTodoService.getMine(actor, req.query)));
todoListsRouter.get('/', answer((req, actor) => activityTodoService.getManaged(actor, req.query)));
