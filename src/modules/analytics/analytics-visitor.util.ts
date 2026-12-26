import { createHmac, randomBytes } from 'crypto';
import { ipKeyGenerator } from 'express-rate-limit';
import { type AnalyticsMetric } from '@prisma/client';
import { type AnalyticsSubject } from './analytics.types.js';

// ─────────────────────────────────────────
//  WHO ISN'T COUNTED (Ticket 18, Round 5)
//
//  Bots: a user agent that names itself as one (search engines, the apps
//  that fetch a link's preview, scripts, uptime checks). Read, never kept.
//
//  Repeats: the same address opening or clicking the same thing again
//  within REPEAT_WINDOW_MS counts once, whichever page it came through, so a
//  reload isn't a visitor, and a share link that leads on to the page is one
//  view, not two. This is the only trace of a visitor anywhere, and it is
//  not a visitor: an HMAC of the address and the subject under a key made at
//  start-up and never kept, in this process's memory, forgotten after the
//  window (at most 30 minutes; Levy, 26 Dec). It is never written, logged or
//  sent. The price: people behind one address (an office, a mobile
//  network) opening the same thing within the window count once, so the
//  window is short and the numbers err low.
// ─────────────────────────────────────────

const BOT_AGENTS = new RegExp(
  [
    // "Googlebot", "Slackbot-LinkExpanding", "UptimeRobot"; not a Cubot phone.
    '(?<!cu)bot(?![a-z])',
    'crawl', 'spider', 'slurp', 'scrapy', 'archiver',
    'facebookexternalhit', 'meta-externalagent', 'whatsapp/', 'skypeuripreview', 'bingpreview', 'link ?preview', 'embedly', 'vkshare',
    'mediapartners-google', 'google-inspectiontool', 'googleother', 'feedfetcher',
    'headlesschrome', 'phantomjs', 'lighthouse', 'pingdom', 'statuscake',
    'curl/', 'wget/', 'python-', 'aiohttp', 'go-http-client', 'node-fetch', 'axios/', 'undici', 'libwww', 'postmanruntime',
  ].join('|'),
  'i'
);

export const isKnownBot = (userAgent: string | undefined): boolean => !!userAgent && BOT_AGENTS.test(userAgent);

export const REPEAT_WINDOW_MS = 10 * 60 * 1000;
export const MAX_REMEMBERED = 100_000;

const secret = randomBytes(32);
// Each hash and when it is forgotten. All last equally long, so the oldest
// are always first.
const seen = new Map<string, number>();

export const forgetExpiredRepeats = (now: number = Date.now()): void => {
  for (const [hash, until] of seen) {
    if (until > now) break;
    seen.delete(hash);
  }
};

// Whether this address already did this to this subject within the window;
// remembered from now if not. The address as the rate limiters read it (an
// IPv6 one by its network).
export const isRepeat = (address: string | undefined, subject: AnalyticsSubject, metric: AnalyticsMetric, now: number = Date.now()): boolean => {
  forgetExpiredRepeats(now);
  const hash = createHmac('sha256', secret)
    .update(`${ipKeyGenerator(address ?? 'unknown')}|${subject.subjectType}|${subject.subjectId}|${metric}`)
    .digest('base64');
  if (seen.has(hash)) return true;
  if (seen.size >= MAX_REMEMBERED) seen.delete(seen.keys().next().value!);
  seen.set(hash, now + REPEAT_WINDOW_MS);
  return false;
};

// For tests.
export const rememberedRepeats = (): string[] => [...seen.keys()];
export const clearRepeats = (): void => seen.clear();
