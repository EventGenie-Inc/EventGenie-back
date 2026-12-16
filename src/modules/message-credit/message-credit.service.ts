import { type Prisma, type MessageCreditPool } from '@prisma/client';
import prisma from '../../shared/prisma/prisma.client.js';
import { HttpError } from '../../shared/errors/http-error.js';
import { tenantRepository } from '../tenant/tenant.repository.js';
import { isEventPassActive, type EntitlementDerivableEvent } from '../event-pass/event-entitlement.util.js';
import {
  resolveTenantPlan,
  type PlanValues,
  type ResolvedPlan,
} from '../subscription-tier-config/effective-plan.util.js';
import { resolveCreditPeriod, type CreditPeriod, type CreditPeriodTenant } from '../subscription-tier-config/credit-period.util.js';
import { launchLimitMessage, tierRefusalMessage } from '../subscription-tier-config/tier-refusal-wording.util.js';
import { messageCreditRepository, type NewCreditUse } from './message-credit.repository.js';
import {
  CREDIT_REASONS,
  CREDIT_TYPES,
  CREDITS_INSUFFICIENT,
  CREDITS_NOT_IN_PLAN,
  type ChannelBalance,
  type ChargeReason,
  type CreditBalance,
  type CreditChannel,
  type CreditShortage,
  type CreditType,
} from './message-credit.types.js';

// ─────────────────────────────────────────
//  INVITATION CREDITS — the one credit service (Ticket 14, Part C; Round 5)
//
//  Every invitation sent by email or SMS uses one credit of its channel:
//  first sends and resends (the email-send queue, enqueueLocked) and the
//  emails sent through public registration (sendRegistrationEmail). Ticket
//  confirmations and account emails (sign-in codes, team invitations,
//  passwords, billing) never come here.
//
//  PLAN CREDITS: the plan's number per credit period, `emailCredits` and the
//  SMS share `maxSmsPerMonth`, read from the organisation's plan
//  (resolveTenantPlan) for every event: never the event's plan, an Event
//  Pass or an EventGrant, so a granted event gets no extra credits (Levy,
//  16 Dec). The balance reads the same plan. A period is
//  credit-period.util.ts's (one month from the anchor, annual plans
//  included); its usage is the sum of its PLAN ledger rows, so a new period
//  starts at zero (no carry-over), and a plan change mid-period changes the
//  allowance at once without moving the period (decision 9).
//    - empty setting: unlimited. Nothing is refused; every use is still
//      recorded, as PLAN.
//    - 0: none. Bought credits can still be used; past them, the refusal is
//      the upgrade one (CREDITS_NOT_IN_PLAN).
//
//  BOUGHT CREDITS: used only once the plan's are gone; they never reset and
//  don't depend on the plan. Balance = bought − every BOUGHT ledger row.
//    - SMS: the existing SMS top-up (Event Pass SMS bundles,
//      EventSmsBundlePurchase, PAID) counts as bought SMS credits: what each
//      event's bundle has left (bought minus its own texts, sent or queued)
//      is the organisation's, EXCEPT while that event's Event Pass is
//      active: then the event's texts keep drawing on its own bundle exactly
//      as before (sms-tier-enforcement.util.ts, never these credits), and the
//      bundle joins the organisation's bought SMS once the pass has ended.
//      So no bought SMS is lost and nothing changes for a pass on release.
//    - EMAIL: none can be bought yet (Round 7 adds them), so 0.
//
//  RESERVING: inside the transaction that writes the send record, under the
//  organisation's credit lock (messageCreditRepository.lockTenantCredits):
//  count, then write one ledger row per message, plan first, then bought.
//  All or nothing: if the whole batch doesn't fit, nothing is written and the
//  send is refused (403 CREDITS_INSUFFICIENT, or CREDITS_NOT_IN_PLAN when a
//  short channel's plan has 0), with needed / available / missing per
//  channel in `details.shortages`, and the caller's transaction rolls back.
//
//  GIVING BACK: a message that never went (the provider refused it outright,
//  it ran out of attempts, or it was dropped before its turn: the guest
//  removed, the event closed) gets a REFUND row for each credit it used, in
//  the same pool and period. A text whose provider call may have gone
//  (unconfirmed) and later bounces or failed delivery reports never do.
//
//  REMINDER ROUNDS AND ANNOUNCEMENTS (Round 6): two more allowances in the
//  same ledger (MessageCreditUse.creditType REMINDER_ROUND, ANNOUNCEMENT;
//  channel EMAIL), with the same lock, period, plan-then-bought order and
//  refusals. The plan's numbers are `reminderRoundsPerPeriod` and
//  `announcementsPerPeriod`. Bought ones are 0 until Round 7.
//    - one reminder round is one sending of reminders for one event that
//      queues at least one email, however many guests it reaches (the
//      email-send queue, enqueueLocked, reason REMINDER). Its texts use SMS
//      credits, one each, and no round; a reminder of texts only uses no
//      round. A round whose emails all end without going (FAILED or
//      SKIPPED, none SENT) is given back (refundRoundIfNoEmailWent).
//    - one announcement is one organiser announcement sent to an event's
//      guests (announcement.service.ts). Announcements are email only. One
//      whose every email fails is given back. The cancellation email never
//      uses one.
//    Neither uses email credits.
// ─────────────────────────────────────────

type Tx = Prisma.TransactionClient;
type Db = Tx | typeof prisma;

type CreditTenant = NonNullable<Awaited<ReturnType<typeof tenantRepository.findById>>> & CreditPeriodTenant;
type CreditEvent = EntitlementDerivableEvent & { id: string };

const TYPE_LABEL: Record<CreditType, string> = {
  EMAIL: 'email credit(s)',
  SMS: 'SMS credit(s)',
  REMINDER_ROUND: 'reminder round(s)',
  ANNOUNCEMENT: 'announcement(s)',
};

// The plan's number of a credit type per period (null: unlimited).
export const planAllowance = (values: PlanValues, type: CreditType): number | null => {
  switch (type) {
    case 'EMAIL':
      return values.emailCredits;
    case 'SMS':
      return values.maxSmsPerMonth;
    case 'REMINDER_ROUND':
      return values.reminderRoundsPerPeriod;
    case 'ANNOUNCEMENT':
      return values.announcementsPerPeriod;
  }
};

const loadTenant = async (tenantId: string): Promise<CreditTenant> => {
  const tenant = await tenantRepository.findById(tenantId, true);
  if (!tenant) throw new HttpError(404, 'Tenant not found');
  return tenant;
};

// The plan whose credit numbers apply to an event's messages: always the
// organisation's own (credits are the organisation's). Not the event's plan:
// an Event Pass's texts use its bundle (see the header), and an EventGrant
// raises the event's features, never the organisation's credits (Levy,
// 16 Dec). The event is only checked to exist.
const planForEvent = (tenant: CreditTenant, _event: { id: string }, now: Date): Promise<ResolvedPlan> =>
  resolveTenantPlan(tenant, now);

// ── Bought credits ─────────────────────────────────────────────────────

interface BundleState {
  // What the organisation's ended-pass (or never-passed) bundles have left.
  pooled: number;
  // Bundles of events whose pass is still active: theirs alone.
  eventBundles: { eventId: string; eventName: string; remaining: number }[];
}

const bundleState = async (db: Db, tenantId: string, now: Date): Promise<BundleState> => {
  const rows = await messageCreditRepository.findBundleBalances(db, tenantId);
  const state: BundleState = { pooled: 0, eventBundles: [] };
  for (const row of rows) {
    // A bundle refunded after some of it was used can read below zero for
    // its event; that event's overdraw is never taken from other bundles.
    const remaining = Math.max(0, row.purchased - row.used);
    const passActive = isEventPassActive({ ...row.event, grantedTier: null, grantedCustomTierId: null, grantedInvitationDesigns: false }, now);
    if (passActive) state.eventBundles.push({ eventId: row.event.id, eventName: row.event.name, remaining });
    else state.pooled += remaining;
  }
  return state;
};

// Bought credits of a type the organisation can use now. Only SMS can be
// bought so far (the bundles); email, rounds and announcements in Round 7.
const boughtBalance = async (db: Db, tenantId: string, type: CreditType, now: Date, bundles?: BundleState): Promise<number> => {
  const purchased = type === 'SMS' ? (bundles ?? (await bundleState(db, tenantId, now))).pooled : 0;
  const used = await messageCreditRepository.sumBoughtUsed(db, tenantId, type);
  return Math.max(0, purchased - used);
};

// ── One type's state ───────────────────────────────────────────────────

const channelBalance = async (
  db: Db,
  tenantId: string,
  type: CreditType,
  allowance: number | null,
  period: CreditPeriod,
  now: Date,
  bundles?: BundleState
): Promise<ChannelBalance> => {
  const [planUsed, bought] = await Promise.all([
    messageCreditRepository.sumPlanUsed(db, tenantId, type, period.start),
    boughtBalance(db, tenantId, type, now, bundles),
  ]);
  if (allowance === null) {
    return { unlimited: true, planAllowance: null, planUsed, planRemaining: null, bought, available: null };
  }
  const planRemaining = Math.max(0, allowance - planUsed);
  return { unlimited: false, planAllowance: allowance, planUsed, planRemaining, bought, available: planRemaining + bought };
};

// How `needed` credits would be taken: plan first, then bought.
export const allocateCredits = (
  needed: number,
  balance: Pick<ChannelBalance, 'unlimited' | 'planRemaining' | 'bought'>
): { plan: number; bought: number; missing: number } => {
  if (balance.unlimited) return { plan: needed, bought: 0, missing: 0 };
  const plan = Math.min(needed, balance.planRemaining ?? 0);
  const bought = Math.min(needed - plan, balance.bought);
  return { plan, bought, missing: needed - plan - bought };
};

// ── The refusal ────────────────────────────────────────────────────────

const describe = (s: CreditShortage): string => `${s.needed} ${TYPE_LABEL[s.type]} (${s.available} left, ${s.missing} missing)`;

// A shortage of one type, as the refusal and the quotes give it.
const shortage = (type: CreditType, needed: number, available: number, missing: number, allowance: number | null): CreditShortage => ({
  type,
  channel: type,
  needed,
  available,
  missing,
  planAllowance: allowance ?? 0,
});

export const creditRefusal = (shortages: CreditShortage[], plan: ResolvedPlan): HttpError => {
  const details = { shortages };
  const needs = shortages.map(describe).join(' and ');
  // A short type the plan has none of: the upgrade message.
  const notInPlan = shortages.filter((s) => s.planAllowance === 0);
  // Fewer guests helps only with per-message credits: a round or an
  // announcement is one however many guests (Round 6).
  const perMessage = shortages.every((s) => s.type === 'EMAIL' || s.type === 'SMS');
  if (notInPlan.length) {
    const what = notInPlan.map((s) => TYPE_LABEL[s.type].replace('(s)', 's')).join(' or ');
    return new HttpError(
      403,
      tierRefusalMessage(
        `The ${plan.name} plan includes no ${what}, and nothing was sent: this needs ${needs}. Upgrade your plan or buy more credits.`,
        launchLimitMessage(`Nothing was sent: this needs ${needs}, and no ${what} are included`),
        plan
      ),
      CREDITS_NOT_IN_PLAN,
      details
    );
  }
  return new HttpError(
    403,
    tierRefusalMessage(
      perMessage
        ? `Not enough credits, so nothing was sent: this needs ${needs}. Buy more credits, or send to fewer guests.`
        : `Not enough credits, so nothing was sent: this needs ${needs}. Buy more credits, or wait for your plan's to refill.`,
      perMessage ? launchLimitMessage(`Nothing was sent: this needs ${needs}`, 'Send to fewer guests') : launchLimitMessage(`Nothing was sent: this needs ${needs}`),
      plan
    ),
    CREDITS_INSUFFICIENT,
    details
  );
};

// ── Reserving ──────────────────────────────────────────────────────────

// One thing to pay for: a message (EMAIL or SMS credit), or a reminder
// round or an announcement (Round 6).
export interface CreditCharge {
  // The delivery channel.
  channel: CreditChannel;
  // Which allowance it uses; left out, the channel's credits.
  type?: CreditType;
  guestId: string | null;
  inviteId: string | null;
  emailSendItemId: string | null;
  // A reminder round's send; an announcement.
  emailSendId?: string | null;
  announcementId?: string | null;
}

const typeOf = (charge: CreditCharge): CreditType => charge.type ?? charge.channel;

export interface ReserveInput {
  tenantId: string;
  eventId: string;
  reason: ChargeReason;
  charges: CreditCharge[];
  now?: Date;
  // The organisation and its plan, read before any lock was taken
  // (prepareCredits). Give it whenever the caller's transaction holds a
  // lock others queue on (an event's row): read inside, they would go
  // through the shared client, and with every pooled connection a
  // transaction waiting on that lock, the holder could never get one.
  prepared?: PreparedCredits | undefined;
}

// What a reservation reads outside its transaction: the organisation
// (its period anchor) and its plan. Only the usage is counted under the
// lock, and that is what decides a refusal.
export interface PreparedCredits {
  tenant: CreditTenant;
  plan: ResolvedPlan;
}

export const prepareCredits = async (tenantId: string, now: Date = new Date()): Promise<PreparedCredits> => {
  const tenant = await loadTenant(tenantId);
  return { tenant, plan: await resolveTenantPlan(tenant, now) };
};

export type CreditNeeds = Partial<Record<CreditType, number>>;

// Needed per type, as shortages (empty: it fits).
const shortagesFor = async (
  db: Db,
  tenant: CreditTenant,
  plan: ResolvedPlan,
  period: CreditPeriod,
  needed: CreditNeeds,
  now: Date
): Promise<{ shortages: CreditShortage[]; balances: Partial<Record<CreditType, ChannelBalance>> }> => {
  const shortages: CreditShortage[] = [];
  const balances: Partial<Record<CreditType, ChannelBalance>> = {};
  for (const type of CREDIT_TYPES) {
    const n = needed[type] ?? 0;
    if (n === 0) continue;
    const allowance = planAllowance(plan.values, type);
    const balance = await channelBalance(db, tenant.id, type, allowance, period, now);
    balances[type] = balance;
    const { missing } = allocateCredits(n, balance);
    if (missing > 0) shortages.push(shortage(type, n, balance.available ?? 0, missing, allowance));
  }
  return { shortages, balances };
};

const countByType = (charges: CreditCharge[]): CreditNeeds => {
  const needs: CreditNeeds = {};
  for (const charge of charges) needs[typeOf(charge)] = (needs[typeOf(charge)] ?? 0) + 1;
  return needs;
};

// THE RESERVATION. Inside the caller's transaction (the one writing the send
// record), which must already hold the organisation's credit lock
// (`reserve` below takes it). Throws the refusal, writing nothing, if the
// whole batch doesn't fit.
export const reserveLocked = async (tx: Tx, input: ReserveInput): Promise<string[]> => {
  if (!input.charges.length) return [];
  const now = input.now ?? new Date();
  const tenant = input.prepared?.tenant ?? (await loadTenant(input.tenantId));
  const event = await messageCreditRepository.findEventForCredits(tx, input.eventId);
  if (!event) throw new HttpError(404, 'Event not found');
  const plan = input.prepared?.plan ?? (await planForEvent(tenant, event, now));
  const period = resolveCreditPeriod(tenant, now);

  const { shortages, balances } = await shortagesFor(tx, tenant, plan, period, countByType(input.charges), now);
  if (shortages.length) throw creditRefusal(shortages, plan);

  // Written in the order given (callers map ids back by position).
  const split = new Map<CreditType, { plan: number; taken: number }>();
  for (const type of CREDIT_TYPES) {
    const balance = balances[type];
    if (balance) split.set(type, { plan: allocateCredits(input.charges.filter((c) => typeOf(c) === type).length, balance).plan, taken: 0 });
  }
  const rows: NewCreditUse[] = input.charges.map((charge) => {
    const type = typeOf(charge);
    const s = split.get(type)!;
    const pool: MessageCreditPool = s.taken < s.plan ? 'PLAN' : 'BOUGHT';
    s.taken += 1;
    return {
      tenantId: tenant.id,
      channel: charge.channel,
      creditType: type,
      pool,
      reason: input.reason,
      quantity: 1,
      eventId: event.id,
      guestId: charge.guestId,
      inviteId: charge.inviteId,
      emailSendItemId: charge.emailSendItemId,
      emailSendId: charge.emailSendId ?? null,
      announcementId: charge.announcementId ?? null,
      periodStart: period.start,
    };
  });
  return messageCreditRepository.createUses(tx, rows);
};

// ── Skipped registration emails (Round 5b) ─────────────────────────────
// An open shortfall row is an email still owed. It is dealt with once: SENT
// (sent after all), or its guest no longer needs it.

type ShortfallRow = { eventId: string | null; guestId: string | null };
type ShortfallGuest = Awaited<ReturnType<typeof messageCreditRepository.findShortfallGuests>>[number];

// Why a row's guest no longer needs the email, or null if they still do.
// Removed: no such guest, archived (removed from the list), moved off the
// event, or no invitation left. Declined: their registration was declined,
// or their RSVP is a no.
export const shortfallNoLongerNeeded = (row: ShortfallRow, guest: ShortfallGuest | undefined): 'GUEST_REMOVED' | 'GUEST_DECLINED' | null => {
  if (guest?.registrationDeclinedAt) return 'GUEST_DECLINED';
  if (!guest || guest.isArchived || guest.eventId !== row.eventId) return 'GUEST_REMOVED';
  const invite = guest.invites[0];
  if (!invite) return 'GUEST_REMOVED';
  if (invite.status === 'DECLINED') return 'GUEST_DECLINED';
  return null;
};

// Resolves the open rows (an organisation's, or one event's) whose guests no
// longer need the email. Run before every count, list and send, so whatever
// removed the guest (archive, delete, a declined registration or RSVP, from
// any path) needs no hook of its own. Harmless to run twice.
const sweepShortfalls = async (where: { tenantId?: string; eventId?: string }, now: Date = new Date()): Promise<void> => {
  const open = await messageCreditRepository.findOpenShortfalls(prisma, { ...where, reason: CREDIT_REASONS.REGISTRATION });
  if (!open.length) return;
  const guestIds = [...new Set(open.map((r) => r.guestId).filter((id): id is string => id !== null))];
  const guests = new Map((await messageCreditRepository.findShortfallGuests(prisma, guestIds)).map((g) => [g.id, g]));
  const removed: string[] = [];
  const declined: string[] = [];
  for (const row of open) {
    const why = shortfallNoLongerNeeded(row, row.guestId ? guests.get(row.guestId) : undefined);
    if (why === 'GUEST_REMOVED') removed.push(row.id);
    if (why === 'GUEST_DECLINED') declined.push(row.id);
  }
  await messageCreditRepository.resolveShortfalls(prisma, removed, 'GUEST_REMOVED', now, null);
  await messageCreditRepository.resolveShortfalls(prisma, declined, 'GUEST_DECLINED', now, null);
};

export const messageCreditService = {
  // The organisation's balance per channel (GET /api/credits).
  getBalance: async (tenantId: string, now: Date = new Date()): Promise<CreditBalance> => {
    const tenant = await loadTenant(tenantId);
    const plan = await resolveTenantPlan(tenant, now);
    const period = resolveCreditPeriod(tenant, now);
    const bundles = await bundleState(prisma, tenant.id, now);
    const balanceOf = (type: CreditType) => channelBalance(prisma, tenant.id, type, planAllowance(plan.values, type), period, now, bundles);
    const [email, sms, reminderRounds, announcements, registrationEmailsSkipped] = await Promise.all([
      balanceOf('EMAIL'),
      balanceOf('SMS'),
      balanceOf('REMINDER_ROUND'),
      balanceOf('ANNOUNCEMENT'),
      sweepShortfalls({ tenantId: tenant.id }, now).then(() =>
        messageCreditRepository.countOpenShortfalls(prisma, tenant.id, CREDIT_REASONS.REGISTRATION)
      ),
    ]);
    return {
      tenantId: tenant.id,
      periodStart: period.start.toISOString(),
      nextRefillAt: period.end.toISOString(),
      email,
      sms: { ...sms, eventBundles: bundles.eventBundles },
      registrationEmailsSkipped,
      reminderRounds,
      announcements,
    };
  },

  // Would `needed` (per type) for this event fit, and what there is (a
  // quote; nothing written, no lock: the send itself decides).
  check: async (
    tenantId: string,
    event: { id: string },
    needed: CreditNeeds,
    now: Date = new Date()
  ): Promise<{ shortages: CreditShortage[]; balances: Record<CreditType, ChannelBalance>; plan: ResolvedPlan }> => {
    const tenant = await loadTenant(tenantId);
    const plan = await planForEvent(tenant, event, now);
    const period = resolveCreditPeriod(tenant, now);
    const { shortages } = await shortagesFor(prisma, tenant, plan, period, needed, now);
    const bundles = await bundleState(prisma, tenant.id, now);
    const balanceOf = (type: CreditType) => channelBalance(prisma, tenant.id, type, planAllowance(plan.values, type), period, now, bundles);
    const [EMAIL, SMS, REMINDER_ROUND, ANNOUNCEMENT] = await Promise.all(CREDIT_TYPES.map(balanceOf));
    return { shortages, balances: { EMAIL: EMAIL!, SMS: SMS!, REMINDER_ROUND: REMINDER_ROUND!, ANNOUNCEMENT: ANNOUNCEMENT! }, plan };
  },

  shortage,

  prepare: prepareCredits,

  // Takes the lock, then reserves (reserveLocked), in the caller's transaction.
  reserve: async (tx: Tx, input: ReserveInput): Promise<string[]> => {
    if (!input.charges.length) return [];
    await messageCreditRepository.lockTenantCredits(tx, input.tenantId);
    return reserveLocked(tx, input);
  },

  // Gives back every credit a queued message used (it never went). In the
  // caller's transaction (the one marking it FAILED or SKIPPED). No lock:
  // giving back only ever adds room. Returns how many were given back.
  refundForItem: async (tx: Tx, emailSendItemId: string): Promise<number> => {
    const uses = await messageCreditRepository.findRefundableForItem(tx, emailSendItemId);
    return messageCreditRepository.createRefunds(tx, uses);
  },

  // Round 6: a reminder send's round comes back when none of its emails
  // went: every one ended FAILED or SKIPPED (none SENT, none still waiting).
  // Called in the transaction that ends one of its emails without sending
  // it. The send's row lock makes these checks run one after another, and
  // each transaction has already written its own email's outcome, so the
  // last one sees every other committed. Returns how many were given back.
  refundRoundIfNoEmailWent: async (tx: Tx, emailSendId: string): Promise<number> => {
    const round = await messageCreditRepository.findRefundableRound(tx, emailSendId);
    if (!round.length) return 0;
    await messageCreditRepository.lockEmailSend(tx, emailSendId);
    const { pending, sent } = await messageCreditRepository.countSendEmails(tx, emailSendId);
    if (pending > 0 || sent > 0) return 0;
    return messageCreditRepository.createRefunds(tx, round);
  },

  // Round 6: an announcement none of whose emails went gives its use back.
  refundAnnouncement: async (announcementId: string): Promise<number> =>
    prisma.$transaction(async (tx) =>
      messageCreditRepository.createRefunds(tx, await messageCreditRepository.findRefundableForAnnouncement(tx, announcementId))
    ),

  // A text the provider billed as more than one part: the extra parts are
  // used too (one credit is one part, decision 10), from the pool its first
  // part came from. It has already gone, so this is never refused. Every
  // text is built to fit one part (invite-message.util.ts), so this is a
  // guard, logged when it happens.
  chargeExtraParts: async (tx: Tx, emailSendItemId: string, parts: number): Promise<void> => {
    if (parts <= 1) return;
    const [first] = await messageCreditRepository.findRefundableForItem(tx, emailSendItemId);
    if (!first) return;
    console.warn(`[credits] text ${emailSendItemId} cost ${parts} parts; ${parts - 1} more credit(s) used`);
    await messageCreditRepository.createUses(tx, [
      {
        tenantId: first.tenantId,
        channel: first.channel,
        creditType: first.creditType ?? first.channel,
        pool: first.pool,
        reason: CREDIT_REASONS.SMS_EXTRA_PARTS,
        quantity: parts - 1,
        eventId: first.eventId,
        guestId: first.guestId,
        inviteId: first.inviteId,
        emailSendItemId,
        periodStart: first.periodStart,
      },
    ]);
  },

  // One registration email (sent in the request, not queued): its credit is
  // reserved in a transaction of its own before the email goes. Out of
  // credits, nothing is reserved: a shortfall is recorded, so the organiser
  // is told (decision 11), and the caller skips the email.
  chargeRegistration: async (input: {
    tenantId: string;
    eventId: string;
    guestId: string | null;
    inviteId: string;
    now?: Date;
  }): Promise<{ charged: true; useId: string } | { charged: false }> => {
    const now = input.now ?? new Date();
    return prisma.$transaction(async (tx) => {
      await messageCreditRepository.lockTenantCredits(tx, input.tenantId);
      try {
        const [useId] = await reserveLocked(tx, {
          tenantId: input.tenantId,
          eventId: input.eventId,
          reason: 'REGISTRATION',
          charges: [{ channel: 'EMAIL', guestId: input.guestId, inviteId: input.inviteId, emailSendItemId: null }],
          now,
        });
        return { charged: true as const, useId: useId! };
      } catch (err) {
        if (!(err instanceof HttpError) || (err.code !== CREDITS_INSUFFICIENT && err.code !== CREDITS_NOT_IN_PLAN)) throw err;
        const shortage = (err.details as { shortages: CreditShortage[] }).shortages[0]!;
        const tenant = await loadTenant(input.tenantId);
        await messageCreditRepository.createShortfall(tx, {
          tenantId: input.tenantId,
          channel: 'EMAIL',
          reason: CREDIT_REASONS.REGISTRATION,
          needed: shortage.needed,
          available: shortage.available,
          eventId: input.eventId,
          guestId: input.guestId,
          inviteId: input.inviteId,
          periodStart: resolveCreditPeriod(tenant, now).start,
        });
        return { charged: false as const };
      }
    });
  },

  sweepShortfalls,

  // A registration email that went (registering again with credits, an
  // approval, or the organiser's send-skipped): the guest's open rows on the
  // event are resolved SENT. `resolvedBy`: the organiser, when it was theirs.
  resolveSentForGuest: async (eventId: string, guestId: string, resolvedBy: string | null = null, now: Date = new Date()): Promise<void> => {
    const open = await messageCreditRepository.findOpenShortfalls(prisma, { eventId, guestIds: [guestId], reason: CREDIT_REASONS.REGISTRATION });
    await messageCreditRepository.resolveShortfalls(prisma, open.map((r) => r.id), 'SENT', now, resolvedBy);
  },

  // Gives back one use (a registration email the provider refused).
  refundUse: async (useId: string): Promise<void> => {
    await prisma.$transaction(async (tx) => {
      const use = await messageCreditRepository.findRefundableById(tx, useId);
      if (use) await messageCreditRepository.createRefunds(tx, [use]);
    });
  },

  // The bundle an event with an active Event Pass texts from: what it has
  // left (bought minus its own texts, sent or queued). null: no active pass.
  eventBundleRemaining: async (event: CreditEvent, now: Date = new Date()): Promise<number | null> => {
    if (!isEventPassActive(event, now)) return null;
    const rows = await messageCreditRepository.findBundleBalances(prisma, event.tenantId);
    const row = rows.find((r) => r.event.id === event.id);
    return row ? Math.max(0, row.purchased - row.used) : 0;
  },
};
