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
  CREDITS_INSUFFICIENT,
  CREDITS_NOT_IN_PLAN,
  type ChannelBalance,
  type ChargeReason,
  type CreditBalance,
  type CreditChannel,
  type CreditShortage,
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
//  Reminders and announcements (Round 6) will call `reserveLocked` with
//  their own reason; nothing here is specific to invitations but the
//  reasons.
// ─────────────────────────────────────────

type Tx = Prisma.TransactionClient;
type Db = Tx | typeof prisma;

type CreditTenant = NonNullable<Awaited<ReturnType<typeof tenantRepository.findById>>> & CreditPeriodTenant;
type CreditEvent = EntitlementDerivableEvent & { id: string };

const CHANNEL_LABEL: Record<CreditChannel, string> = { EMAIL: 'email credit(s)', SMS: 'SMS credit(s)' };

// The plan's credits for a channel per period (null: unlimited).
export const planAllowance = (values: PlanValues, channel: CreditChannel): number | null =>
  channel === 'EMAIL' ? values.emailCredits : values.maxSmsPerMonth;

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
const planForEvent = (tenant: CreditTenant, _event: CreditEvent, now: Date): Promise<ResolvedPlan> =>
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

// Bought credits of a channel the organisation can use now.
const boughtBalance = async (db: Db, tenantId: string, channel: CreditChannel, now: Date, bundles?: BundleState): Promise<number> => {
  const purchased = channel === 'SMS' ? (bundles ?? (await bundleState(db, tenantId, now))).pooled : 0;
  const used = await messageCreditRepository.sumBoughtUsed(db, tenantId, channel);
  return Math.max(0, purchased - used);
};

// ── One channel's state ────────────────────────────────────────────────

const channelBalance = async (
  db: Db,
  tenantId: string,
  channel: CreditChannel,
  allowance: number | null,
  period: CreditPeriod,
  now: Date,
  bundles?: BundleState
): Promise<ChannelBalance> => {
  const [planUsed, bought] = await Promise.all([
    messageCreditRepository.sumPlanUsed(db, tenantId, channel, period.start),
    boughtBalance(db, tenantId, channel, now, bundles),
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

const describe = (s: CreditShortage): string => `${s.needed} ${CHANNEL_LABEL[s.channel]} (${s.available} left, ${s.missing} missing)`;

export const creditRefusal = (shortages: CreditShortage[], plan: ResolvedPlan): HttpError => {
  const details = { shortages };
  const needs = shortages.map(describe).join(' and ');
  // A short channel the plan has none of: the upgrade message.
  const notInPlan = shortages.filter((s) => s.planAllowance === 0);
  if (notInPlan.length) {
    const what = notInPlan.map((s) => CHANNEL_LABEL[s.channel].replace('(s)', 's')).join(' or ');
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
      `Not enough credits, so nothing was sent: this needs ${needs}. Buy more credits, or send to fewer guests.`,
      launchLimitMessage(`Nothing was sent: this needs ${needs}`, 'Send to fewer guests'),
      plan
    ),
    CREDITS_INSUFFICIENT,
    details
  );
};

// ── Reserving ──────────────────────────────────────────────────────────

// One message to pay for.
export interface CreditCharge {
  channel: CreditChannel;
  guestId: string | null;
  inviteId: string | null;
  emailSendItemId: string | null;
}

export interface ReserveInput {
  tenantId: string;
  eventId: string;
  reason: ChargeReason;
  charges: CreditCharge[];
  now?: Date;
}

// Needed per channel, as shortages (empty: it fits).
const shortagesFor = async (
  db: Db,
  tenant: CreditTenant,
  plan: ResolvedPlan,
  period: CreditPeriod,
  needed: Record<CreditChannel, number>,
  now: Date
): Promise<{ shortages: CreditShortage[]; balances: Partial<Record<CreditChannel, ChannelBalance>> }> => {
  const shortages: CreditShortage[] = [];
  const balances: Partial<Record<CreditChannel, ChannelBalance>> = {};
  for (const channel of ['EMAIL', 'SMS'] as const) {
    if (needed[channel] === 0) continue;
    const allowance = planAllowance(plan.values, channel);
    const balance = await channelBalance(db, tenant.id, channel, allowance, period, now);
    balances[channel] = balance;
    const { missing } = allocateCredits(needed[channel], balance);
    if (missing > 0) {
      shortages.push({ channel, needed: needed[channel], available: balance.available ?? 0, missing, planAllowance: allowance ?? 0 });
    }
  }
  return { shortages, balances };
};

const countByChannel = (charges: { channel: CreditChannel }[]): Record<CreditChannel, number> => ({
  EMAIL: charges.filter((c) => c.channel === 'EMAIL').length,
  SMS: charges.filter((c) => c.channel === 'SMS').length,
});

// THE RESERVATION. Inside the caller's transaction (the one writing the send
// record), which must already hold the organisation's credit lock
// (`reserve` below takes it). Throws the refusal, writing nothing, if the
// whole batch doesn't fit.
export const reserveLocked = async (tx: Tx, input: ReserveInput): Promise<string[]> => {
  if (!input.charges.length) return [];
  const now = input.now ?? new Date();
  const tenant = await loadTenant(input.tenantId);
  const event = await messageCreditRepository.findEventForCredits(tx, input.eventId);
  if (!event) throw new HttpError(404, 'Event not found');
  const plan = await planForEvent(tenant, event, now);
  const period = resolveCreditPeriod(tenant, now);

  const { shortages, balances } = await shortagesFor(tx, tenant, plan, period, countByChannel(input.charges), now);
  if (shortages.length) throw creditRefusal(shortages, plan);

  const rows: NewCreditUse[] = [];
  for (const channel of ['EMAIL', 'SMS'] as const) {
    const charges = input.charges.filter((c) => c.channel === channel);
    if (!charges.length) continue;
    const split = allocateCredits(charges.length, balances[channel]!);
    charges.forEach((charge, i) => {
      const pool: MessageCreditPool = i < split.plan ? 'PLAN' : 'BOUGHT';
      rows.push({
        tenantId: tenant.id,
        channel,
        pool,
        reason: input.reason,
        quantity: 1,
        eventId: event.id,
        guestId: charge.guestId,
        inviteId: charge.inviteId,
        emailSendItemId: charge.emailSendItemId,
        periodStart: period.start,
      });
    });
  }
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
    const [email, sms, registrationEmailsSkipped] = await Promise.all([
      channelBalance(prisma, tenant.id, 'EMAIL', planAllowance(plan.values, 'EMAIL'), period, now, bundles),
      channelBalance(prisma, tenant.id, 'SMS', planAllowance(plan.values, 'SMS'), period, now, bundles),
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
    };
  },

  // Would `needed` messages for this event fit, and what there is (a quote;
  // nothing written, no lock: the send itself decides).
  check: async (
    tenantId: string,
    event: CreditEvent,
    needed: Record<CreditChannel, number>,
    now: Date = new Date()
  ): Promise<{ shortages: CreditShortage[]; balances: Record<CreditChannel, ChannelBalance>; plan: ResolvedPlan }> => {
    const tenant = await loadTenant(tenantId);
    const plan = await planForEvent(tenant, event, now);
    const period = resolveCreditPeriod(tenant, now);
    const { shortages } = await shortagesFor(prisma, tenant, plan, period, needed, now);
    const bundles = await bundleState(prisma, tenant.id, now);
    const [email, sms] = await Promise.all([
      channelBalance(prisma, tenant.id, 'EMAIL', planAllowance(plan.values, 'EMAIL'), period, now, bundles),
      channelBalance(prisma, tenant.id, 'SMS', planAllowance(plan.values, 'SMS'), period, now, bundles),
    ]);
    return { shortages, balances: { EMAIL: email, SMS: sms }, plan };
  },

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
