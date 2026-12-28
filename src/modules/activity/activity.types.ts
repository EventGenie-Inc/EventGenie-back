import { type ActivityBudgetSummary } from './activity-budget.types.js';
import { type ActivityKind, type ActivityStatus, type EventStatus, type PlatformRole } from '@prisma/client';

// ─────────────────────────────────────────
//  ACTIVITIES (EG-84; docs/changelog/2026-12-28-1055-eg-84-activities.md)
//
//  GET /api/calendar?from&to   → CalendarActivity[]
//  GET /api/activities/:id     → ActivityDetail
//  GET /api/activities/create-options?q → ActivityCreateOptions
// ─────────────────────────────────────────

// The colours an activity can carry: names, not values, so each theme
// draws its own.
export const ACTIVITY_COLORS = ['BLUE', 'GREEN', 'YELLOW', 'ORANGE', 'RED', 'PINK', 'PURPLE', 'TEAL', 'GREY'] as const;
export type ActivityColor = (typeof ACTIVITY_COLORS)[number];

export const ACTIVITY_LIMITS = {
  title: 200,
  description: 5000,
  location: 300,
  roleNote: 100,
  days: 62,
  search: 100,
} as const;

// The longest range GET /api/calendar answers, in days (both ends counted).
export const ACTIVITY_CALENDAR_MAX_RANGE_DAYS = 93;

// The most events create-options lists at once; ?q finds the rest.
export const ACTIVITY_LINKABLE_EVENTS_MAX = 50;

export const ACTIVITY_ERROR_CODES = {
  // 422: a field is missing or not valid.
  INVALID: 'ACTIVITY_INVALID',
  // 403: the caller sees the activity but may not make this change.
  NOT_ALLOWED: 'ACTIVITY_NOT_ALLOWED',
  // 409: an event's own activity is changed by editing the event.
  MANAGED_BY_EVENT: 'ACTIVITY_MANAGED_BY_EVENT',
  // 409: that person is already on the activity.
  MEMBER_EXISTS: 'ACTIVITY_MEMBER_EXISTS',
  // 403: the caller sees the activity, but not its money. The same whether
  // or not it has any.
  MONEY_NOT_ALLOWED: 'ACTIVITY_MONEY_NOT_ALLOWED',
  // 422: money access is for an event admin who manages the activity.
  MONEY_ACCESS_NOT_ELIGIBLE: 'ACTIVITY_MONEY_ACCESS_NOT_ELIGIBLE',
  // 404: the vendor chosen as the owner isn't one the caller may choose.
  VENDOR_NOT_FOUND: 'ACTIVITY_VENDOR_NOT_FOUND',
  // To-dos: activity-todo.types.ts.
  TODO_NOT_FOUND: 'ACTIVITY_TODO_NOT_FOUND',
  // 422: a to-do goes only to someone who sees the activity.
  TODO_ASSIGNEE_NOT_ELIGIBLE: 'ACTIVITY_TODO_ASSIGNEE_NOT_ELIGIBLE',
  // 409: the order sent isn't of the to-dos there are now.
  TODO_ORDER_STALE: 'ACTIVITY_TODO_ORDER_STALE',
  // 422: the activity has as many to-dos as it can.
  TODO_LIMIT: 'ACTIVITY_TODO_LIMIT',
} as const;

export interface ActivityDayView {
  id: string;
  // YYYY-MM-DD, the date picked.
  date: string;
  allDay: boolean;
  // HH:mm, South African time as entered; null when all-day (or when an
  // event's day has none).
  startTime: string | null;
  endTime: string | null;
  // The end is on the next date (a night's work).
  endsNextDay: boolean;
  // An event's venue on that day, or the activity's own place.
  location: string | null;
  isOnline: boolean;
  // Its position among all the activity's days, from 1.
  dayNumber: number;
}

export interface ActivityOwnerView {
  type: 'ORGANISATION' | 'VENDOR';
  vendorSpaceId: string | null;
  name: string;
}

export interface ActivityEventView {
  id: string;
  name: string;
  // The effective status, as the events list gives it; null when the
  // caller can't open the event.
  status: EventStatus | null;
  canOpen: boolean;
}

// The activity's to-dos, counted. overdue is the part of open past its due
// date (or time), South African time.
export interface ActivityTodoSummary {
  open: number;
  done: number;
  overdue: number;
}

export interface CalendarActivity {
  id: string;
  kind: ActivityKind;
  title: string;
  status: ActivityStatus;
  color: ActivityColor | null;
  owner: ActivityOwnerView;
  // EVENT: the event it is. CUSTOM: the event it is linked to, or null.
  event: ActivityEventView | null;
  // The whole activity, whatever the range.
  firstDate: string | null;
  lastDate: string | null;
  totalDays: number;
  // In the feed, only the days in the range.
  days: ActivityDayView[];
  // canManage: one of its admins, or its creator. canEdit: canManage, and
  // it isn't an event's own activity.
  canManage: boolean;
  canEdit: boolean;
  todoSummary: ActivityTodoSummary;
}

export interface ActivityPermissions {
  canManage: boolean;
  // Edit, delete and change the status.
  canEdit: boolean;
  canManageMembers: boolean;
  // Add, edit, assign, reorder, tick and delete any of its to-dos.
  canManageTodos: boolean;
  // The caller was added to it, and can remove themselves.
  canLeave: boolean;
  canGrantMoneyAccess: boolean;
  // Its budget may be read and changed (/api/activities/:id/budget).
  canSeeMoney: boolean;
}

export interface ActivityMemberView {
  userId: string;
  name: string;
  role: PlatformRole;
  roleNote: string | null;
  addedAt: Date;
}

// Someone the caller may add: never an email.
export interface ActivityMemberOption {
  userId: string;
  name: string;
  role: PlatformRole;
}

// What the caller may choose for a new activity: exactly what the save
// takes from them.
export interface ActivityCreateOptions {
  owners: ActivityOwnerView[];
  // One of `owners` must be sent (vendorSpaceId): the caller can't make one
  // for the organisation, which is what sending none means.
  ownerRequired: boolean;
  linkableEvents: { id: string; name: string; firstDate: string | null }[];
  memberOptions: ActivityMemberOption[];
}

export interface ActivityDetail extends Omit<CalendarActivity, 'canManage' | 'canEdit'> {
  description: string | null;
  location: string | null;
  createdBy: { userId: string; name: string };
  members: ActivityMemberView[];
  permissions: ActivityPermissions;
  // Only with canSeeMoney; left out otherwise, never empty or zero.
  budgetSummary?: ActivityBudgetSummary;
  // Only for whoever may grant it (tenant admins); left out otherwise.
  moneyAccess?: { userId: string; name: string; grantedAt: Date }[];
  // The same: every event admin who can be given access to its money.
  moneyAccessOptions?: { userId: string; name: string; hasAccess: boolean }[];
  createdAt: Date;
  updatedAt: Date;
}

export interface ActivityActor {
  userId: string;
  role: PlatformRole;
  tenantId: string | null;
}
