import prisma from '../../shared/prisma/prisma.client.js';
import { HttpError } from '../../shared/errors/http-error.js';
import { type PlatformRole } from '@prisma/client';
import { eventService } from '../event/event.service.js';
import { eventPublicRepository } from '../event-public/event-public.repository.js';
import { inviteDispatchService } from '../invite/invite-dispatch.service.js';
import { messageCreditRepository } from '../message-credit/message-credit.repository.js';
import { messageCreditService, creditRefusal, reserveLocked } from '../message-credit/message-credit.service.js';
import { CREDIT_REASONS, type ChannelQuote, type CreditShortage } from '../message-credit/message-credit.types.js';

// ─────────────────────────────────────────
//  SKIPPED REGISTRATION EMAILS (Ticket 14, Round 5b)
//
//  A public registration out of email credits is saved and the email is
//  skipped (Round 5, decision 11), leaving an open MessageCreditShortfall
//  row: an email still owed. Here the organiser sees an event's owed
//  emails and sends them once they have credits.
//
//  - One email per guest, whatever how many rows they have (registering
//    twice while out of credits is two rows, one email owed). Sending it
//    resolves all of that guest's open rows (SENT, with who sent it).
//  - Rows whose guest no longer needs the email (removed, or declined: the
//    registration, or the RSVP) are resolved before every list, quote and
//    send (messageCreditService.sweepShortfalls), so they drop out.
//  - Sending is all or nothing, like an invitation send: in one
//    transaction, under the organisation's credit lock, the rows are
//    claimed (resolved SENT, only if still open, so two sends can't both
//    take them) and one email credit per guest reserved; if the batch
//    doesn't fit, the refusal (CREDITS_INSUFFICIENT or CREDITS_NOT_IN_PLAN)
//    undoes both and nothing is sent. Then each email goes, in the request
//    like every registration email; one the provider refuses gives its
//    credit back and its rows open again.
//  - A guest with no email address now (the organiser removed it) can't be
//    sent to: listed, never charged, reported as NO_EMAIL.
//
//  Access: as the event's guest management (tenant, event and super admins;
//  an event admin's assignments; another organisation's event is a 404).
// ─────────────────────────────────────────

// The most guests one send takes (each email goes in the request).
export const MAX_SKIPPED_PER_SEND = 500;

export const SKIPPED_EMAILS_INVALID = 'SKIPPED_EMAILS_INVALID';
export const SKIPPED_EMAILS_TOO_MANY = 'SKIPPED_EMAILS_TOO_MANY';
export const EVENT_CANCELLED = 'EVENT_CANCELLED';
export const EVENT_FINISHED = 'EVENT_FINISHED';

export interface SkippedRegistrationGuest {
  guestId: string;
  firstName: string | null;
  surname: string | null;
  email: string | null;
  // Open rows for this guest (each a registration email skipped).
  skippedCount: number;
  firstSkippedAt: string;
  lastSkippedAt: string;
}

export interface SkippedRegistrationList {
  eventId: string;
  // Open rows on the event (the same count GET /api/credits sums).
  open: number;
  guests: SkippedRegistrationGuest[];
}

export type NotSendableReason = 'NO_EMAIL' | 'NOT_SKIPPED';

export interface NotSendable {
  guestId: string;
  reason: NotSendableReason;
}

export interface SkippedEmailQuote {
  eventId: string;
  // Guests who would be emailed (one credit each).
  guests: number;
  email: ChannelQuote;
  fits: boolean;
  refusal: { code: string; message: string; shortages: CreditShortage[] } | null;
  notSendable: NotSendable[];
}

export interface SendSkippedResult {
  eventId: string;
  sent: number;
  // Refused by the email provider: credit given back, still owed.
  failed: string[];
  notSendable: NotSendable[];
}

type ScopedEvent = Awaited<ReturnType<typeof eventService.getById>>;
type ShortfallGuest = Awaited<ReturnType<typeof messageCreditRepository.findShortfallGuests>>[number];
type OpenRow = Awaited<ReturnType<typeof messageCreditRepository.findOpenShortfalls>>[number];

interface OwedEmail {
  guest: ShortfallGuest;
  email: string | null;
  rows: OpenRow[];
}

// `guestIds`: absent means every open row; otherwise a non-empty list.
const parseGuestIds = (body: unknown): string[] | undefined => {
  const guestIds = (body as { guestIds?: unknown } | undefined)?.guestIds;
  if (guestIds === undefined) return undefined;
  if (!Array.isArray(guestIds) || !guestIds.length || guestIds.some((id) => typeof id !== 'string' || !id)) {
    throw new HttpError(422, 'guestIds must be a non-empty list of guest ids, or left out to send every skipped email.', SKIPPED_EMAILS_INVALID);
  }
  return [...new Set(guestIds as string[])];
};

const assertEventSendable = (event: ScopedEvent): void => {
  if (event.status === 'CANCELLED') {
    throw new HttpError(409, "This event has been cancelled, so its registration emails can't be sent.", EVENT_CANCELLED);
  }
  if (event.status === 'COMPLETED') {
    throw new HttpError(409, "This event has already taken place, so its registration emails can't be sent.", EVENT_FINISHED);
  }
};

// The event's owed emails (after the sweep), one per guest, oldest first;
// with guestIds, only those guests', and the ids with nothing owed.
const owedEmails = async (event: ScopedEvent, guestIds?: string[]): Promise<{ owed: OwedEmail[]; rowCount: number; notSkipped: string[] }> => {
  await messageCreditService.sweepShortfalls({ eventId: event.id });
  const rows = await messageCreditRepository.findOpenShortfalls(prisma, {
    eventId: event.id,
    reason: CREDIT_REASONS.REGISTRATION,
    ...(guestIds ? { guestIds } : {}),
  });
  const ids = [...new Set(rows.map((r) => r.guestId).filter((id): id is string => id !== null))];
  const guests = new Map((await messageCreditRepository.findShortfallGuests(prisma, ids)).map((g) => [g.id, g]));
  const owed = new Map<string, OwedEmail>();
  for (const row of rows) {
    const guest = row.guestId ? guests.get(row.guestId) : undefined;
    if (!guest) continue; // the sweep resolved it (no such guest)
    const entry = owed.get(guest.id) ?? { guest, email: guest.email?.trim() || null, rows: [] };
    entry.rows.push(row);
    owed.set(guest.id, entry);
  }
  const notSkipped = (guestIds ?? []).filter((id) => !owed.has(id));
  return { owed: [...owed.values()], rowCount: rows.length, notSkipped };
};

const notSendableOf = (owed: OwedEmail[], notSkipped: string[]): NotSendable[] => [
  ...owed.filter((o) => !o.email).map((o) => ({ guestId: o.guest.id, reason: 'NO_EMAIL' as const })),
  ...notSkipped.map((guestId) => ({ guestId, reason: 'NOT_SKIPPED' as const })),
];

export const registrationEmailService = {
  // GET /skipped: the event's owed registration emails, one per guest.
  listSkipped: async (eventId: string, requestingRole: PlatformRole, tenantId: string | null): Promise<SkippedRegistrationList> => {
    const event = await eventService.getById(eventId, requestingRole, tenantId);
    const { owed, rowCount } = await owedEmails(event);
    return {
      eventId: event.id,
      open: rowCount,
      guests: owed.map((o) => ({
        guestId: o.guest.id,
        firstName: o.guest.firstName,
        surname: o.guest.surname,
        email: o.email,
        skippedCount: o.rows.length,
        firstSkippedAt: o.rows[0]!.createdAt.toISOString(),
        lastSkippedAt: o.rows[o.rows.length - 1]!.createdAt.toISOString(),
      })),
    };
  },

  // POST /send-skipped/quote: what the send would need against what there
  // is, and the send's own refusal. Nothing written.
  quoteSkipped: async (eventId: string, body: unknown, requestingRole: PlatformRole, tenantId: string | null): Promise<SkippedEmailQuote> => {
    const guestIds = parseGuestIds(body);
    const event = await eventService.getById(eventId, requestingRole, tenantId);
    assertEventSendable(event);
    const { owed, notSkipped } = await owedEmails(event, guestIds);
    const needed = owed.filter((o) => o.email).length;
    const { shortages, balances, plan } = await messageCreditService.check(event.tenantId, event, { EMAIL: needed, SMS: 0 });
    const balance = balances.EMAIL;
    const refusal = shortages.length ? creditRefusal(shortages, plan) : null;
    return {
      eventId: event.id,
      guests: needed,
      email: {
        needed,
        available: balance.available,
        unlimited: balance.unlimited,
        missing: shortages.find((s) => s.channel === 'EMAIL')?.missing ?? 0,
        source: 'CREDITS',
      },
      fits: shortages.length === 0,
      refusal: refusal ? { code: refusal.code!, message: refusal.message, shortages } : null,
      notSendable: notSendableOf(owed, notSkipped),
    };
  },

  // POST /send-skipped: sends the owed emails, all or nothing on credits.
  sendSkipped: async (
    eventId: string,
    body: unknown,
    userId: string,
    requestingRole: PlatformRole,
    tenantId: string | null
  ): Promise<SendSkippedResult> => {
    const guestIds = parseGuestIds(body);
    const event = await eventService.getById(eventId, requestingRole, tenantId);
    assertEventSendable(event);
    const { owed, notSkipped } = await owedEmails(event, guestIds);
    const notSendable = notSendableOf(owed, notSkipped);
    const sendable = owed.filter((o) => o.email);
    if (sendable.length > MAX_SKIPPED_PER_SEND) {
      throw new HttpError(
        422,
        `There are ${sendable.length} emails to send. Send at most ${MAX_SKIPPED_PER_SEND} at a time: choose guests with guestIds.`,
        SKIPPED_EMAILS_TOO_MANY
      );
    }
    if (!sendable.length) return { eventId: event.id, sent: 0, failed: [], notSendable };

    // Claim the rows and reserve every credit together (see the header).
    const now = new Date();
    const claimed = await prisma.$transaction(async (tx) => {
      await messageCreditRepository.lockTenantCredits(tx, event.tenantId);
      const rows = await messageCreditRepository.resolveShortfalls(
        tx,
        sendable.flatMap((o) => o.rows.map((r) => r.id)),
        'SENT',
        now,
        userId
      );
      const rowIdsByGuest = new Map<string, string[]>();
      for (const row of rows) rowIdsByGuest.set(row.guestId!, [...(rowIdsByGuest.get(row.guestId!) ?? []), row.id]);
      // A guest whose rows another send just took is theirs to send.
      const mine = sendable.filter((o) => rowIdsByGuest.has(o.guest.id));
      const useIds = await reserveLocked(tx, {
        tenantId: event.tenantId,
        eventId: event.id,
        reason: 'REGISTRATION',
        charges: mine.map((o) => ({ channel: 'EMAIL' as const, guestId: o.guest.id, inviteId: o.guest.invites[0]?.id ?? null, emailSendItemId: null })),
        now,
      });
      const useByGuest = new Map((await messageCreditRepository.findUseGuests(tx, useIds)).map((u) => [u.guestId, u.id]));
      return mine.map((o) => ({ ...o, rowIds: rowIdsByGuest.get(o.guest.id)!, useId: useByGuest.get(o.guest.id)! }));
    });

    let sent = 0;
    const failed: string[] = [];
    for (const item of claimed) {
      let ok = false;
      try {
        const invite = await eventPublicRepository.findLatestInviteForGuest(item.guest.id);
        if (!invite) {
          // Removed since the list was read: nothing to send. Its credit
          // back; the next sweep resolves the rows.
          await messageCreditService.refundUse(item.useId);
        } else {
          const attending = invite.attendances.map((a) => a.eventDay);
          const days = attending.length > 0 ? attending : invite.inviteEventDay.map((d) => d.eventDay);
          const kind = item.guest.selfRegisteredAt ? 'REGISTRATION' : 'INVITE';
          ok = (await inviteDispatchService.deliverRegistrationEmail(event, invite, item.email!, days, kind, item.useId, userId)).ok;
        }
      } catch (err) {
        // deliverRegistrationEmail gave the credit back before throwing.
        console.error(`[registration] skipped email for guest ${item.guest.id} failed: ${(err as Error).message}`);
      }
      if (ok) {
        sent += 1;
      } else {
        await messageCreditRepository.reopenShortfalls(prisma, item.rowIds);
        failed.push(item.guest.id);
      }
    }
    return { eventId: event.id, sent, failed, notSendable };
  },
};
