import { type EventVisibility, type PlatformRole, type Prisma } from '@prisma/client';
import { HttpError } from '../../shared/errors/http-error.js';
import { isFeatureEnabled } from '../../shared/features/feature-flags.js';
import { tenantRepository } from '../tenant/tenant.repository.js';
import { resolveTenantPlan } from '../subscription-tier-config/effective-plan.util.js';
import { launchUnavailableMessage, tierRefusalMessage } from '../subscription-tier-config/tier-refusal-wording.util.js';
import { PUBLIC_EVENTS_UNAVAILABLE_MESSAGE } from './public-events-availability.util.js';
import { eventRepository } from './event.repository.js';
import { eventService } from './event.service.js';

// ─────────────────────────────────────────
//  THE CONTROL CENTRE'S TWO SWITCHES (Ticket 18, Round 1; Levy, 23 Dec)
//
//  PUT /api/events/:id/visibility { visibility: 'PUBLIC' | 'PRIVATE' }
//    Public or private, in place. It IS an event edit: eventService.update
//    with only the visibility, so every rule and check is Edit event's own,
//    the same code (assertEventFieldsValid, assertEventUpdateAllowed: the
//    publicEvents feature, ticket sales' "a paid event stays public", the
//    plan's publicEventsEnabled on a change to public; then the host name
//    every edit asks for), with the same statuses, words and codes. Going
//    private also switches the event off e-velope's website, as every edit
//    does (eventRepository.update).
//
//  PUT /api/events/:id/website { showOnWebsite: boolean }
//    "Show on e-velope's website". On only while the event is PUBLIC (422
//    EVENT_WEBSITE_PUBLIC_ONLY), with the publicEvents feature on (422, as
//    making an event public is), and the ORGANISATION's plan has
//    publicEventsOnWebsite (403 EVENT_WEBSITE_NOT_ON_PLAN; the tenant's plan,
//    resolveTenantPlan, never raised by an Event Pass or a grant). Off is
//    always allowed. Only a change is checked: re-sending the stored value
//    succeeds, so a lapsed plan never stops an organiser saving (the
//    website itself checks the plan when it reads, Round 2). Switching on
//    gives the event a share token if it has none (Round 2, Levy), so the
//    website can link to its public page; one already there is kept.
//    The rule is planWebsiteSwitch and applyWebsiteSwitch below, shared with
//    the full event update (event.showOnWebsite, Round 3a).
//
//  Both are scoped and locked like every event write (eventService.getById:
//  another tenant's, an unassigned or an archived event is a 404), record
//  who changed them (updatedBy), and a super admin's change is in the audit
//  log the way any event edit of theirs is (admin-audit.middleware.ts,
//  against the event's tenant).
// ─────────────────────────────────────────

export const EVENT_SWITCH_ERROR_CODES = {
  VISIBILITY_INVALID: 'EVENT_VISIBILITY_INVALID',
  WEBSITE_INVALID: 'EVENT_WEBSITE_INVALID',
  WEBSITE_PUBLIC_ONLY: 'EVENT_WEBSITE_PUBLIC_ONLY',
  WEBSITE_NOT_ON_PLAN: 'EVENT_WEBSITE_NOT_ON_PLAN',
} as const;

const CODES = EVENT_SWITCH_ERROR_CODES;

const PUBLIC_ONLY_MESSAGE = "Only public events can be shown on e-velope's website. Make this event public first.";

const bodyField = (body: unknown, field: string): unknown =>
  body && typeof body === 'object' && !Array.isArray(body) ? (body as Record<string, unknown>)[field] : undefined;

// ─────────────────────────────────────────
//  THE WEBSITE SWITCH'S RULE — written once, for PUT /api/events/:id/website
//  and the full event update (event-full-update.service.ts): checked first
//  (planWebsiteSwitch, writes nothing), then written (applyWebsiteSwitch,
//  inside the caller's transaction when it has one).
// ─────────────────────────────────────────

export const parseShowOnWebsite = (value: unknown): boolean => {
  if (typeof value !== 'boolean') throw new HttpError(422, 'showOnWebsite must be true or false.', CODES.WEBSITE_INVALID);
  return value;
};

export interface WebsiteSwitchChange {
  showOnWebsite: boolean;
  // False: the stored value re-sent, only its share token was missing.
  switched: boolean;
  needsShareToken: boolean;
}

// `visibility`: the event's once this save lands. On with a private event
// is refused even where it is already on (the full update making the event
// private in the same request). Null: nothing to write.
export const planWebsiteSwitch = async (
  event: { tenantId: string; visibility: EventVisibility; showOnWebsite: boolean; shareToken: string | null },
  showOnWebsite: boolean,
  visibility: EventVisibility = event.visibility
): Promise<WebsiteSwitchChange | null> => {
  if (showOnWebsite && visibility !== 'PUBLIC') throw new HttpError(422, PUBLIC_ONLY_MESSAGE, CODES.WEBSITE_PUBLIC_ONLY);

  if (showOnWebsite && !event.showOnWebsite) {
    // Before any plan check, like every switched-off feature's refusal.
    if (!isFeatureEnabled('publicEvents')) throw new HttpError(422, PUBLIC_EVENTS_UNAVAILABLE_MESSAGE);
    const tenant = await tenantRepository.findById(event.tenantId);
    if (!tenant) throw new HttpError(404, 'Tenant not found');
    const plan = await resolveTenantPlan(tenant);
    if (!plan.values.publicEventsOnWebsite) {
      throw new HttpError(
        403,
        tierRefusalMessage(
          `The ${plan.name} plan doesn't include showing events on e-velope's website. Upgrade your plan to show this event there.`,
          launchUnavailableMessage("Showing events on e-velope's website"),
          plan
        ),
        CODES.WEBSITE_NOT_ON_PLAN
      );
    }
  }

  const switched = showOnWebsite !== event.showOnWebsite;
  // On the website, the event links to its public page, which needs a share
  // token (Round 2, Levy): made now if it has none, a re-send too, never
  // replacing one already shared.
  const needsShareToken = showOnWebsite && !event.shareToken;
  return switched || needsShareToken ? { showOnWebsite, switched, needsShareToken } : null;
};

export const applyWebsiteSwitch = async (
  id: string,
  userId: string,
  change: WebsiteSwitchChange,
  tx?: Prisma.TransactionClient
): Promise<void> => {
  // Made private since it was read: refused as in planWebsiteSwitch.
  if (change.switched && (await eventRepository.setShowOnWebsite(id, userId, change.showOnWebsite, tx)) === 0) {
    throw new HttpError(422, PUBLIC_ONLY_MESSAGE, CODES.WEBSITE_PUBLIC_ONLY);
  }
  if (change.needsShareToken) await eventRepository.ensureShareToken(id, tx);
};

export const eventSwitchesService = {
  setVisibility: async (id: string, userId: string, requestingRole: PlatformRole, tenantId: string | null, body: unknown) => {
    const visibility = bodyField(body, 'visibility');
    if (visibility !== 'PUBLIC' && visibility !== 'PRIVATE') {
      throw new HttpError(422, 'Choose PUBLIC or PRIVATE.', CODES.VISIBILITY_INVALID);
    }
    // The same answer as PUT /api/events/:id.
    return eventService.update(id, userId, requestingRole, tenantId, { visibility });
  },

  setShowOnWebsite: async (id: string, userId: string, requestingRole: PlatformRole, tenantId: string | null, body: unknown) => {
    const showOnWebsite = parseShowOnWebsite(bodyField(body, 'showOnWebsite'));
    const event = await eventService.getById(id, requestingRole, tenantId);
    const change = await planWebsiteSwitch(event, showOnWebsite);
    if (change) await applyWebsiteSwitch(id, userId, change);
    return eventService.getById(id, requestingRole, tenantId);
  },
};
