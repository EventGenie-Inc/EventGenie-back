import { type ActivityKind, type ActivityStatus, type ActivityTodoStatus, type PlatformRole } from '@prisma/client';
import { type ActivityTodoSummary } from './activity.types.js';

// ─────────────────────────────────────────
//  TO-DOS (EG-84, Round 3; docs/changelog/2026-12-28-1702-eg-84-todos.md)
//
//  /api/activities/:activityId/todos…  → ActivityTodoList, reads and writes
//  GET /api/todos/mine, GET /api/todos?scope=managed → TodoListAcross
//  Their error codes: ACTIVITY_ERROR_CODES (activity.types.ts).
// ─────────────────────────────────────────

export const TODO_LIMITS = {
  title: 200,
  notes: 2000,
  perActivity: 200,
  // The most to-dos a list across activities answers; `total` counts all.
  acrossActivities: 500,
} as const;

export interface PersonView {
  userId: string;
  name: string;
}

export interface ActivityTodoView {
  id: string;
  title: string;
  notes: string | null;
  status: ActivityTodoStatus;
  // null: nobody, or someone who no longer sees the activity.
  assignee: PersonView | null;
  // YYYY-MM-DD, and HH:mm on it: South African time as entered.
  dueDate: string | null;
  dueTime: string | null;
  overdue: boolean;
  doneBy: PersonView | null;
  doneAt: Date | null;
  createdBy: PersonView;
  // The caller may tick and untick it: they manage the activity, or it is
  // theirs.
  canTick: boolean;
  createdAt: Date;
  updatedAt: Date;
}

export interface ActivityTodoList {
  todos: ActivityTodoView[];
  todoSummary: ActivityTodoSummary;
  canManageTodos: boolean;
}

export interface TodoAcrossView extends ActivityTodoView {
  activity: {
    id: string;
    kind: ActivityKind;
    title: string;
    status: ActivityStatus;
    firstDate: string | null;
    lastDate: string | null;
    canManage: boolean;
  };
}

export interface TodoListAcross {
  todos: TodoAcrossView[];
  total: number;
}

export interface TodoAssigneeOption {
  userId: string;
  name: string;
  role: PlatformRole;
}
