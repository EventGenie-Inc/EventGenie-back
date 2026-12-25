import { isFeatureEnabled } from '../../shared/features/feature-flags.js';
import { PLAN_LIMIT_KEYS, PLAN_SWITCH_KEYS, type PlanLimitKey, type PlanSwitchKey } from './effective-plan.util.js';
import { SETTING_FEATURE } from './plan-settings.util.js';
import { normalizeTierLimit, TIER_LIMIT_LABELS } from './tier-limit-validation.util.js';
import { HttpError } from '../../shared/errors/http-error.js';

// ─────────────────────────────────────────
//  THE PLAN SETTINGS CATALOGUE (Ticket 22)
//
//  Every plan setting a plan can have, with its label, read from the one
//  list the plans themselves use (PLAN_SWITCH_KEYS and PLAN_LIMIT_KEYS of
//  effective-plan.util.ts), so a setting added there is offered here with
//  no second list to keep in step. A setting whose feature is switched off
//  (plan-settings.util.ts's SETTING_FEATURE) is left out: never offered,
//  priced or ticked (STEERING "Feature flags").
//
//  Used by the custom plan request (what can be ticked), the price list and
//  the calculator (custom-plan-quote module), and the custom tier editor's
//  messages (custom-tier.service.ts).
// ─────────────────────────────────────────

export const PLAN_SWITCH_LABELS: Record<PlanSwitchKey, string> = {
  emailEnabled: 'Email',
  smsEnabled: 'SMS',
  vendorMarketplace: 'Vendor marketplace',
  memoryHubEnabled: 'Memory Hub',
  guestExportEnabled: 'Guest list export',
  publicEventsEnabled: 'Public events',
  paidTicketingEnabled: 'Paid ticketing',
  customRsvpFieldsEnabled: 'Additional fields',
  qrCheckInEnabled: 'QR check-in',
  invitationDesignsEnabled: 'Invitation designs',
  eventCalendarEnabled: 'Events calendar',
  publicEventsOnWebsite: "Events on e-velope's website",
  publicVendorListing: "Vendors on e-velope's website",
  vendorPublicPage: 'Vendor public page',
};

export const PLAN_LIMIT_LABELS: Record<PlanLimitKey, string> = TIER_LIMIT_LABELS;

const isOffered = (key: string): boolean => {
  const feature = (SETTING_FEATURE as Record<string, (typeof SETTING_FEATURE)[keyof typeof SETTING_FEATURE] | undefined>)[key];
  return !feature || isFeatureEnabled(feature);
};

// The switches and limits on offer now, in the plans' own order.
export const offeredSwitchKeys = (): PlanSwitchKey[] => PLAN_SWITCH_KEYS.filter(isOffered);
export const offeredLimitKeys = (): PlanLimitKey[] => PLAN_LIMIT_KEYS.filter(isOffered);

export const isPlanSwitchKey = (key: unknown): key is PlanSwitchKey => typeof key === 'string' && (PLAN_SWITCH_KEYS as readonly string[]).includes(key);
export const isPlanLimitKey = (key: unknown): key is PlanLimitKey => typeof key === 'string' && (PLAN_LIMIT_KEYS as readonly string[]).includes(key);

export interface PlanSettingOption {
  key: string;
  label: string;
}

// GET /api/custom-tier-requests/options: what can be ticked and asked for.
export const planSettingOptions = (): { features: PlanSettingOption[]; limits: PlanSettingOption[] } => ({
  features: offeredSwitchKeys().map((key) => ({ key, label: PLAN_SWITCH_LABELS[key] })),
  limits: offeredLimitKeys().map((key) => ({ key, label: PLAN_LIMIT_LABELS[key] })),
});

// ── Reading what was ticked and asked for ──

// A list of switch keys, each on offer: deduplicated, in the catalogue's
// order. Left out or null: none. Anything else: 422 with `code`.
export const parseWantedFeatures = (value: unknown, code: string): PlanSwitchKey[] => {
  if (value === undefined || value === null) return [];
  const offered = offeredSwitchKeys();
  if (!Array.isArray(value) || value.some((k) => !isPlanSwitchKey(k) || !offered.includes(k))) {
    throw new HttpError(422, `Tick features from the list: ${offered.join(', ')}.`, code);
  }
  return offered.filter((k) => value.includes(k));
};

// { limitKey: a whole number of 0 or more, or null/blank for unlimited },
// each key on offer, checked by the plans' own limit rules
// (tier-limit-validation.util.ts). Left out, null or {}: none asked (null).
export const parseWantedLimits = (value: unknown, code: string): Partial<Record<PlanLimitKey, number | null>> | null => {
  if (value === undefined || value === null) return null;
  const offered = offeredLimitKeys();
  if (typeof value !== 'object' || Array.isArray(value)) {
    throw new HttpError(422, 'Send the limits wanted as { setting: number }.', code);
  }
  const entries = Object.entries(value as Record<string, unknown>);
  const unknown = entries.filter(([k]) => !isPlanLimitKey(k) || !offered.includes(k)).map(([k]) => k);
  if (unknown.length) throw new HttpError(422, `${unknown.join(', ')} ${unknown.length === 1 ? "isn't a limit" : "aren't limits"} on offer. Choose from: ${offered.join(', ')}.`, code);
  if (entries.length === 0) return null;
  const out: Partial<Record<PlanLimitKey, number | null>> = {};
  for (const key of offered) {
    if (!(key in (value as object))) continue;
    try {
      out[key] = normalizeTierLimit((value as Record<string, unknown>)[key], key);
    } catch (err) {
      if (err instanceof HttpError) throw new HttpError(422, err.message, code);
      throw err;
    }
  }
  return out;
};
