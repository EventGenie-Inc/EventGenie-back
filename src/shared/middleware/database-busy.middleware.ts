import { AsyncResource } from 'node:async_hooks';
import { type NextFunction, type Request, type Response } from 'express';
import { type DecodedIdToken } from 'firebase-admin/auth';
import jwt from 'jsonwebtoken';
import { type SessionTokenPayload } from '../../modules/auth/auth.types.js';
import { verifiedNow } from '../firebase/firebase-token.js';
import { busyAfterMs, roomForMore } from '../prisma/database-pool.js';
import { skipServerErrorReport } from '../monitoring/error-reporting.js';

// ─────────────────────────────────────────
//  TOO BUSY: A SHORT LINE, THEN A QUICK 503 (EG-80, Round 3)
//
//  While requests are queueing for a database connection (database-pool.ts),
//  new ones wait here, in the order they came, and are let in as the queue
//  clears. Let in at once, 2,000 would all move forward together and all
//  finish last; a few at a time, each is quick once inside, and of 2,000
//  people after the last 100 tickets most come to a sale that is over and
//  are told so for next to nothing.
//
//  Nobody waits here longer than DATABASE_BUSY_AFTER_MS (5 seconds): then it
//  is a 503 with Retry-After, and for the next second newcomers get theirs
//  at once. Signed-in people (the door, the organisers) go before visitors:
//  a sale must not hold up a gate. Their tokens are checked first, or anyone
//  could go to the front by sending the header.
//
//  TWO CODES, for the browser that sends a request again by itself:
//    SERVER_BUSY            nothing was done (refused here, or a read):
//                           anything can be sent again.
//    SERVER_BUSY_UNCERTAIN  a write that was let in and then got no
//                           connection: it may have been done, or half done.
//                           Only what is safe to repeat can be sent again.
//
//  Never for /health (Render would restart a server that is only busy),
//  Paystack's webhook (it gets its own answer, and Paystack sends it again)
//  or the feature flags (they need no database, and the site needs them
//  first: the scanner's page waits for them, and a sale shows no tickets
//  until they are there).
//  Logged once a minute with how many: a rush must not flood Sentry.
// ─────────────────────────────────────────

export const SERVER_BUSY = 'SERVER_BUSY';
export const SERVER_BUSY_MESSAGE = "We're very busy right now. Please try again in a few seconds.";
export const SERVER_BUSY_UNCERTAIN = 'SERVER_BUSY_UNCERTAIN';
export const SERVER_BUSY_UNCERTAIN_MESSAGE = "We're very busy right now, so we can't tell whether that went through. Please check before you try again.";

const NEVER_HELD = ['/health', '/api/payments/webhook', '/api/config/features'];
const BUSY_AFTER_MS = busyAfterMs();
const SERVE_EVERY_MS = 10;
const LOG_EVERY_MS = 60_000;

let sinceLog = { refused: 0, gaveUp: 0 };
let loggedAt = -Infinity;
const count = (what: 'refused' | 'gaveUp'): void => {
  sinceLog[what]++;
  if (Date.now() - loggedAt < LOG_EVERY_MS) return;
  console.warn(`[database] too busy: ${sinceLog.refused} requests refused on arrival, ${sinceLog.gaveUp} gave up waiting for a connection`);
  loggedAt = Date.now();
  sinceLog = { refused: 0, gaveUp: 0 };
};

export const sendBusy = (res: Response, what: 'refused' | 'gaveUp'): void => {
  count(what);
  skipServerErrorReport(res);
  // Spread out, so everyone refused together doesn't come back together.
  res.set('Retry-After', String(1 + Math.floor(Math.random() * 4)));
  const uncertain = what === 'gaveUp' && res.req.method !== 'GET' && res.req.method !== 'HEAD';
  res.status(503).json({
    status: 'error',
    message: uncertain ? SERVER_BUSY_UNCERTAIN_MESSAGE : SERVER_BUSY_MESSAGE,
    code: uncertain ? SERVER_BUSY_UNCERTAIN : SERVER_BUSY,
  });
};

// ── The line at the door ──

interface Waiting {
  since: number;
  letIn: () => void;
  refuse: () => void;
}
const staff: Waiting[] = [];
const visitors: Waiting[] = [];
let refusedAt = -Infinity;
// Let in during this turn of the event loop: they haven't asked for a
// connection yet, so the pool doesn't show them.
let justIn = 0;
const room = (): number => roomForMore() - justIn;
const countIn = (): void => {
  if (justIn++ === 0) setImmediate(() => { justIn = 0; });
};
let timer: NodeJS.Timeout | null = null;

const tooLong = (w: Waiting | undefined): boolean => w !== undefined && performance.now() - w.since >= BUSY_AFTER_MS;

const serve = (): void => {
  for (const line of [staff, visitors]) {
    while (tooLong(line[0])) {
      refusedAt = performance.now();
      line.shift()!.refuse();
    }
  }
  while (room() > 0) {
    const next = staff.shift() ?? visitors.shift();
    if (!next) break;
    countIn();
    next.letIn();
  }
  if (staff.length + visitors.length === 0 && timer) {
    clearInterval(timer);
    timer = null;
  }
};

// Both tokens good, and for the same person, by what is in memory: no
// database, and no waiting for Google (verifiedNow). Our own token first: it
// costs a hash, and a made-up one ends there. Who may do what is still
// authenticate's to decide; it takes the two signatures from here instead of
// checking them again, so a gate at its busiest pays nothing for this.
interface GoodTokens { session: SessionTokenPayload; google: DecodedIdToken }
const goodTokens = new WeakMap<Request, GoodTokens>();
export const tokensCheckedAtTheDoor = (req: Request): GoodTokens | undefined => goodTokens.get(req);

const isSignedIn = (req: Request): boolean => {
  const token = req.headers['x-session-token'];
  const bearer = req.headers.authorization;
  if (typeof token !== 'string' || !bearer?.startsWith('Bearer ')) return false;
  try {
    const session = jwt.verify(token, process.env['JWT_SECRET']!) as SessionTokenPayload;
    const google = verifiedNow(bearer.slice('Bearer '.length));
    if (!google || google.uid !== session.firebaseUid) return false;
    goodTokens.set(req, { session, google });
    return true;
  } catch {
    return false;
  }
};

export const waitAtTheDoor = (req: Request, res: Response, next: NextFunction): void => {
  if (NEVER_HELD.some((p) => req.path === p || req.path.startsWith(`${p}/`))) {
    next();
    return;
  }
  const goIn = (): void => { countIn(); next(); };
  // Nobody waiting, and room: who they are makes no difference.
  if (staff.length + visitors.length === 0 && room() > 0) {
    goIn();
    return;
  }
  const line = isSignedIn(req) ? staff : visitors;
  if (line === staff && staff.length === 0 && room() > 0) {
    goIn();
    return;
  }
  // The line is longer than we can serve in time: no use joining it.
  if (line === visitors && performance.now() - refusedAt < 1000) {
    sendBusy(res, 'refused');
    return;
  }
  const waiting: Waiting = {
    since: performance.now(),
    // As if never held: the same async context (the signed-in user, Sentry's).
    letIn: AsyncResource.bind(() => { res.off('close', leave); next(); }),
    refuse: () => { res.off('close', leave); sendBusy(res, 'refused'); },
  };
  // Gone before their turn: nothing is done for them.
  const leave = (): void => {
    const at = line.indexOf(waiting);
    if (at >= 0) line.splice(at, 1);
  };
  res.once('close', leave);
  line.push(waiting);
  timer ??= setInterval(serve, SERVE_EVERY_MS);
};
