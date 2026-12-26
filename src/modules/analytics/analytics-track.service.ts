import { type AnalyticsMetric, type AnalyticsSource, type AnalyticsSubjectType } from '@prisma/client';
import { HttpError } from '../../shared/errors/http-error.js';
import { findEventWithPublicPage, findListedEvent } from '../public-website/public-events.service.js';
import { discoverVendor } from '../vendor/vendor-discovery.js';
import { vendorPageService } from '../vendor-page/vendor-page.service.js';
import { ANALYTICS_ERROR_CODES as CODES, type AnalyticsSubject } from './analytics.types.js';

// ─────────────────────────────────────────
//  WHAT THE BEACON MAY REPORT (POST /public/v1/track; Ticket 18, Round 5)
//
//  Views and clicks a browser sees and the server doesn't. Appearances are
//  counted by the server as it sends the results, and share links as it
//  serves them, so neither is accepted here: one thing, counted once.
//
//  The subject must be open to the public where the beacon says it was seen,
//  by the rule that place already uses:
//    EVENT   WEBSITE        listed on the website (GET /public/v1/events)
//            EVENT_PAGE     its public page opens and it is published. Not
//                           only website-listed ones: the page is public
//                           either way
//    VENDOR  WEBSITE        listed on the website
//            VENDOR_PAGE    its /v/ page is live
//            APP_DISCOVERY  found by the app's vendor discovery
//  Anything else, whatever the reason, is one 404.
//
//  An event may be named by its id or by its share token: its public page
//  knows only the token (its answer carries no ids). Only the id is counted.
// ─────────────────────────────────────────

type TrackedMetric = Exclude<AnalyticsMetric, 'APPEARANCE'>;

const ACCEPTED: Record<AnalyticsSubjectType, { metrics: readonly TrackedMetric[]; sources: readonly AnalyticsSource[] }> = {
  EVENT: { metrics: ['VIEW', 'CLICK_REGISTER', 'CLICK_TICKETS'], sources: ['WEBSITE', 'EVENT_PAGE'] },
  VENDOR: { metrics: ['VIEW', 'CLICK_WEBSITE'], sources: ['WEBSITE', 'VENDOR_PAGE', 'APP_DISCOVERY'] },
};

const MAX_SUBJECT_ID_CHARS = 100;

export interface TrackInput extends AnalyticsSubject {
  metric: TrackedMetric;
  source: AnalyticsSource;
}

const pick = <T extends string>(field: string, value: unknown, allowed: readonly T[]): T => {
  if (!(allowed as readonly unknown[]).includes(value)) {
    throw new HttpError(400, `${field} must be one of ${allowed.join(', ')}.`, CODES.TRACK_INVALID);
  }
  return value as T;
};

export const parseTrack = (body: unknown): TrackInput => {
  const b = body && typeof body === 'object' ? (body as Record<string, unknown>) : {};
  const subjectType = pick('subjectType', b['subjectType'], Object.keys(ACCEPTED) as AnalyticsSubjectType[]);
  const subjectId = b['subjectId'];
  if (typeof subjectId !== 'string' || subjectId.length === 0 || subjectId.length > MAX_SUBJECT_ID_CHARS) {
    throw new HttpError(400, 'subjectId must be the id of an event or a vendor.', CODES.TRACK_INVALID);
  }
  return {
    subjectType,
    subjectId,
    metric: pick('metric', b['metric'], ACCEPTED[subjectType].metrics),
    source: pick('source', b['source'], ACCEPTED[subjectType].sources),
  };
};

const findPublicSubject = async ({ subjectType, subjectId, source }: TrackInput): Promise<string | null> => {
  if (subjectType === 'EVENT') return source === 'WEBSITE' ? findListedEvent(subjectId) : findEventWithPublicPage(subjectId);
  if (source === 'VENDOR_PAGE') return (await vendorPageService.isPageLive(subjectId)) ? subjectId : null;
  return (await discoverVendor(subjectId, undefined, { audience: source === 'WEBSITE' ? 'WEBSITE' : 'APP' }))?.id ?? null;
};

// Each answer is kept for a minute, as the public reads' are, and beacons
// arriving together share one lookup: a busy page isn't a query per visitor.
const ANSWER_TTL_MS = 60_000;
const MAX_ANSWERS = 5_000;
const answers = new Map<string, { expiresAt: number; id: Promise<string | null> }>();

export const resolvePublicSubject = async (input: TrackInput, now: number = Date.now()): Promise<AnalyticsSubject> => {
  const key = `${input.subjectType}|${input.source}|${input.subjectId}`;
  let answer = answers.get(key);
  if (!answer || answer.expiresAt <= now) {
    answers.delete(key);
    if (answers.size >= MAX_ANSWERS) answers.delete(answers.keys().next().value!);
    answer = { expiresAt: now + ANSWER_TTL_MS, id: findPublicSubject(input) };
    answers.set(key, answer);
    // A failed lookup isn't an answer.
    answer.id.catch(() => answers.delete(key));
  }
  const id = await answer.id;
  if (!id) throw new HttpError(404, "This event or vendor isn't public.", CODES.TRACK_SUBJECT_NOT_FOUND);
  return { subjectType: input.subjectType, subjectId: id };
};

// For tests.
export const clearTrackAnswers = (): void => answers.clear();
