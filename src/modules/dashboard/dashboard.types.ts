import { type EventStatus, type PlatformRole } from '@prisma/client';
import { type MoneyTotals } from '../activity/activity-budget.types.js';

// GET /api/dashboard/summary (EG-87). A section the caller may not see is
// ABSENT, never null or zeros: a zero always means "none".

export interface DashboardUpcomingEvent {
  id: string;
  name: string;
  // YYYY-MM-DD: the event's first day, and its next one still to end (the
  // same until a longer event has started).
  firstDate: string;
  nextDate: string;
  // The first day's venue; null when none is given, or when it is online.
  venue: string | null;
  isOnline: boolean;
}

export interface DashboardEvents {
  // Deleted events left out. COMPLETED: published, and its last day over.
  byStatus: Record<EventStatus, number>;
  upcoming: {
    // Published events with a day still to end in the next 30 days.
    count: number;
    // The first three of them, by first date.
    next: DashboardUpcomingEvent[];
  };
}

export interface DashboardGuests {
  // Every published event that isn't over, however far ahead. People,
  // plus-ones included, each counted once: someone holding a ticket is a
  // ticket holder, however else they were on the list.
  // An organiser's invitations, whatever the answer: yes + no + waiting.
  invited: number;
  // Registered themselves (approved, or no approval needed) and still coming.
  registered: number;
  // One per valid ticket.
  ticketHolders: number;
  // The three together.
  total: number;
  // The invited's answers alone.
  rsvps: { yes: number; no: number; waiting: number };
  // Every day with a venue from 30 days ago to 30 days ahead. Counted per
  // day, as at the door: someone at both days of a wedding counts twice.
  checkIns: {
    // Said yes to the day, registered for it, or hold a ticket for it.
    expected: number;
    // Those of them who arrived: never more than expected.
    checkedIn: number;
    // Arrived without having said yes.
    walkIns: number;
  };
}

export interface DashboardVendors {
  byStatus: { listed: number; hidden: number; archived: number };
  // Of the vendors that aren't archived.
  services: number;
  products: number;
  livePages: number;
}

export type TeamRole = Exclude<PlatformRole, 'SUPER_ADMIN'>;

export interface DashboardTeam {
  // Active and paused members; suspended ones are counted apart.
  byRole: Record<TeamRole, number>;
  active: number;
  // Locked out when the plan's seats went down.
  paused: number;
  suspended: number;
  // Seats in use count open invitations too, never the account's creator.
  // limit null: unlimited.
  seats: { used: number; limit: number | null };
}

export interface DashboardCredit {
  // The plan's and bought ones together; null: unlimited.
  left: number | null;
  unlimited: boolean;
  // The plan's number each month; null: unlimited.
  monthlyAllowance: number | null;
}

export interface DashboardCredits {
  email: DashboardCredit;
  // processing: shown as on its way, not in `left`. Absent while the sms
  // feature is off.
  sms?: DashboardCredit & { processing: number };
  reminderRounds: DashboardCredit;
  // Absent while the announcements feature is off.
  announcements?: DashboardCredit;
}

export interface DashboardActivities {
  // This week, Monday to Sunday, South African time.
  week: { from: string; to: string };
  // What the caller's Calendar shows in it.
  thisWeek: number;
  // The caller's own open to-dos. overdue and dueThisWeek are both part of
  // open, and never the same to-do.
  todos: { open: number; overdue: number; dueThisWeek: number };
}

export interface DashboardFinances {
  // This month, South African time. As GET /api/money/summary for the same
  // dates: whole cents.
  from: string;
  to: string;
  currency: 'ZAR';
  totals: MoneyTotals;
}

export interface DashboardSummary {
  events?: DashboardEvents;
  guests?: DashboardGuests;
  vendors?: DashboardVendors;
  team?: DashboardTeam;
  credits?: DashboardCredits;
  activities?: DashboardActivities;
  finances?: DashboardFinances;
}

export interface DashboardActor {
  userId: string;
  role: PlatformRole;
  tenantId: string | null;
}
