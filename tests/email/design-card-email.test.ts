import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import {
  buildInviteEmail,
  buildReminderEmail,
  buildRegistrationEmail,
  buildRegistrationResendEmail,
  type InviteEmailInput,
} from '../../src/modules/invite/invite-message.util.js';
import { inviteDispatchService, inviteEmailRendering } from '../../src/modules/invite/invite-dispatch.service.js';
import { emailSendWorker } from '../../src/modules/email-send/email-send.worker.js';
import { mockResendSend } from '../setup.js';
import { STAND_IN_QR } from '../helpers/qr.js';
import {
  createTestTenant,
  deleteTestTenant,
  createTestUserRow,
  deleteTestUserRow,
  createTestEvent,
  deleteTestEvent,
  createTestEventDay,
  createTestGuestWithInvite,
  deleteTestGuest,
  prisma,
} from '../helpers/fixtures.js';
import { addCanvasDesign, addLeftoverTemplateDesign, addUploadDesign, removeDesigns } from '../helpers/design-card.js';
import { createPublicEvent, cleanupPublicEventFixtures, register, freshEmail } from '../public-events/helpers.js';

// ─────────────────────────────────────────
//  THE DESIGN CARD IN EMAILS — a CANVAS design's rendered card appears in
//  exactly the emails an UPLOAD design's image does (invitation, reminder,
//  registration, its re-send), in the same place: a JPEG through a
//  Cloudinary transformation at its real width, at most 1080px and never
//  enlarged (c_limit), shown at 600px, automatic quality, with the design's
//  alt text, linking to the guest's own invitation. Never SVG. A missing
//  card (no file, or one no longer ATTACHED) means no card, logged by event
//  id only. A leftover row of the retired template engine is no design.
// ─────────────────────────────────────────

const CLOUD = 'democloud';
const RSVP_LINK = 'https://frontend.example.test/rsvp?token=abc123';
const CARD_ID = 'dev/t/tenant1/e/event1/design-render/0b6c';
const CARD_SRC = `https://res.cloudinary.com/${CLOUD}/image/upload/f_jpg,q_auto,w_1080,c_limit/${CARD_ID}.jpg`;

beforeEach(() => {
  vi.stubEnv('FRONTEND_BASE_URL', 'https://frontend.example.test');
  vi.stubEnv('CLOUDINARY_CLOUD_NAME', CLOUD);
  vi.stubEnv('CLOUDINARY_API_KEY', 'test-key');
  vi.stubEnv('CLOUDINARY_API_SECRET', 'test-secret');
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

const input = (design: InviteEmailInput['design']): InviteEmailInput => ({
  eventName: 'Garden Party',
  hostName: 'Thandi & Sipho',
  days: [{ label: 'Day 1', date: new Date('2027-06-05'), location: 'The Venue', address: '1 Road' }],
  fallbackDateLabel: null,
  rsvpDeadline: null,
  rsvpLink: RSVP_LINK,
  rsvpQr: STAND_IN_QR,
  design,
  organiserEmail: null,
});

const canvas = (over: Partial<NonNullable<InviteEmailInput['design']>> = {}): InviteEmailInput['design'] => ({
  kind: 'CANVAS',
  imageUrl: null,
  width: null,
  height: null,
  altText: 'Navy card with gold lettering',
  cardPublicId: CARD_ID,
  format: '4:5',
  ...over,
});

const upload: InviteEmailInput['design'] = {
  kind: 'UPLOAD',
  imageUrl: `https://res.cloudinary.com/${CLOUD}/image/upload/v1700000000/dev/upload-design.png`,
  width: 1200,
  height: 1500,
  altText: 'Ivory card with gold lettering',
};

const BUILDERS = {
  invitation: buildInviteEmail,
  reminder: buildReminderEmail,
  registration: buildRegistrationEmail,
  registrationResend: buildRegistrationResendEmail,
};

const linkedImage = (href: string, src: string) =>
  `<a href="${href.replace(/&/g, '&amp;')}" target="_blank" style="display:block;text-decoration:none;"><img src="${src}"`;

describe('the CANVAS card, in every email that carries an UPLOAD image', () => {
  for (const [name, build] of Object.entries(BUILDERS)) {
    it(`${name}: the card as a JPEG at its real 1080px, never enlarged (auto quality), shown at 600px, its alt, linking to the invitation, as the UPLOAD image is`, () => {
      const withUpload = build(input(upload)).html;
      expect(withUpload).toContain(linkedImage(RSVP_LINK, `https://res.cloudinary.com/${CLOUD}/image/upload/f_jpg,w_1200,c_limit/v1700000000/dev/upload-design.png`));

      const html = build(input(canvas())).html;
      expect(html).toContain(linkedImage(RSVP_LINK, CARD_SRC));
      expect(html).toContain('width="600" height="750" alt="Navy card with gold lettering"');
      // Placed where the UPLOAD image is: after the title and host line, before the days.
      expect(html.indexOf(CARD_SRC)).toBeGreaterThan(html.indexOf('From Thandi &amp; Sipho'));
      expect(html.indexOf(CARD_SRC)).toBeLessThan(html.indexOf('>The Venue</p>'));
      expect(html).not.toContain('f_auto');
      expect(html).not.toMatch(/<svg|\.svg/i);
      expect(build(input(canvas())).text).toContain('[Navy card with gold lettering]');
    });
  }

  it('a 9:16 card keeps its proportions', () => {
    expect(buildInviteEmail(input(canvas({ format: '9:16' }))).html).toContain('width="600" height="1067"');
  });

  it("the alt is escaped, and falls back to the event's name", () => {
    expect(buildInviteEmail(input(canvas({ altText: '<b>"x"</b>' }))).html).toContain('alt="&lt;b&gt;&quot;x&quot;&lt;/b&gt;"');
    expect(buildInviteEmail(input(canvas({ altText: null }))).html).toContain('alt="Invitation to Garden Party"');
  });

  it('no card when the card is missing', () => {
    for (const build of Object.values(BUILDERS)) {
      const html = build(input(canvas({ cardPublicId: null }))).html;
      expect(html).not.toContain('res.cloudinary.com');
      expect(html).not.toContain('<img src="https://res');
    }
  });
});

// ─────────────────────────────────────────
//  Through the real paths: the queued invitation (the worker), a reminder
//  (the worker's own rendering), and self-registration (in the request).
// ─────────────────────────────────────────

const cleanup: (() => Promise<void>)[] = [];
afterEach(async () => {
  while (cleanup.length) await cleanup.pop()!();
  await cleanupPublicEventFixtures();
});

const privateEvent = async () => {
  const tenant = await createTestTenant();
  const organiser = await createTestUserRow({ role: 'TENANT_ADMIN', tenantId: tenant.id });
  const event = await createTestEvent(tenant.id, organiser.id);
  await prisma.event.update({ where: { id: event.id }, data: { hostName: 'Thandi' } });
  const day = await createTestEventDay(event.id, organiser.id);
  const { guest, invite } = await createTestGuestWithInvite(event.id, organiser.id, [day.id]);
  cleanup.push(
    () => deleteTestTenant(tenant.id),
    () => deleteTestUserRow(organiser.id),
    () => deleteTestEvent(event.id),
    async () => { await prisma.eventDay.deleteMany({ where: { eventId: event.id } }); },
    () => removeDesigns([event.id]),
    () => deleteTestGuest(guest.id),
  );
  return { tenant, organiser, event, guest, invite };
};

const sentHtml = (): string[] => mockResendSend.mock.calls.map((c) => (c[0] as { html: string }).html);

const reminderHtmlFor = async (eventId: string, inviteId: string): Promise<string> => {
  const event = await prisma.event.findUniqueOrThrow({ where: { id: eventId }, include: { eventDays: true } });
  const invite = await prisma.invite.findUniqueOrThrow({
    where: { id: inviteId },
    include: { guest: true, inviteEventDay: { include: { eventDay: true } } },
  });
  const ctx = await inviteEmailRendering.buildDispatchContext(event);
  return (await inviteEmailRendering.buildEmailFor('REMINDER', ctx, invite)).html;
};

describe('the card through dispatch', () => {
  it("the queued invitation and a reminder carry the event's own card, linking to the guest's own invitation", async () => {
    const o = await privateEvent();
    const { card } = await addCanvasDesign(o.event.id, o.tenant.id, o.organiser.id, { altText: 'Our navy card' });
    const src = `https://res.cloudinary.com/${CLOUD}/image/upload/f_jpg,q_auto,w_1080,c_limit/${card!.publicId}.jpg`;

    await inviteDispatchService.sendBulk(o.event.id, [o.guest.id], o.organiser.id, 'TENANT_ADMIN', o.tenant.id);
    expect(await emailSendWorker.runOnce({ eventId: o.event.id })).toMatchObject({ sent: 1 });
    const [invitation] = sentHtml();
    expect(invitation).toContain(linkedImage(`https://frontend.example.test/rsvp?token=${o.invite.token}`, src));
    expect(invitation).toContain('alt="Our navy card"');

    const reminder = await reminderHtmlFor(o.event.id, o.invite.id);
    expect(reminder).toContain(linkedImage(`https://frontend.example.test/rsvp?token=${o.invite.token}`, src));
  }, 60000);

  it('an UPLOAD design still shows its image through the same path', async () => {
    const o = await privateEvent();
    await addUploadDesign(o.event.id, o.organiser.id, CLOUD);
    expect(await reminderHtmlFor(o.event.id, o.invite.id)).toContain(
      `https://res.cloudinary.com/${CLOUD}/image/upload/f_jpg,w_1200,c_limit/v1700000000/dev/upload-design.png`
    );
  }, 60000);

  it('the registration email carries the card', async () => {
    const ev = await createPublicEvent();
    cleanup.push(() => removeDesigns([ev.eventId]));
    const { card } = await addCanvasDesign(ev.eventId, ev.tenantId, ev.organiser.id);
    const res = await register(ev.shareToken, { email: freshEmail(), dayIds: [ev.dayIds[0]] });
    expect(res.status).toBe(201);
    const [html] = sentHtml();
    expect(html).toContain(`/image/upload/f_jpg,q_auto,w_1080,c_limit/${card!.publicId}.jpg`);
  }, 60000);

  for (const [label, cardStatus] of [['no card file', null], ['a card requested for deletion', 'DELETE_REQUESTED'], ['a deleted card', 'DELETED']] as const) {
    it(`${label}: the email goes without a card, logged by event id with no personal data`, async () => {
      const o = await privateEvent();
      await addCanvasDesign(o.event.id, o.tenant.id, o.organiser.id, { cardStatus });
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});

      await inviteDispatchService.sendBulk(o.event.id, [o.guest.id], o.organiser.id, 'TENANT_ADMIN', o.tenant.id);
      expect(await emailSendWorker.runOnce({ eventId: o.event.id })).toMatchObject({ sent: 1 });
      const [html] = sentHtml();
      expect(html).not.toContain('res.cloudinary.com');
      expect(html).toContain('Open your e-velope');

      const lines = warn.mock.calls.map((c) => c.join(' ')).filter((l) => l.includes('rendered card'));
      expect(lines.length).toBeGreaterThan(0);
      for (const line of lines) {
        expect(line).toContain(o.event.id);
        expect(line).not.toContain(o.guest.email!);
        expect(line).not.toContain(o.invite.token);
        expect(line).not.toContain(o.guest.firstName!);
      }
    }, 60000);
  }

  // Until the clean-up migration: a leftover row of the retired template
  // engine is no design (design-kinds.ts), so the email goes without one.
  it('a leftover TEMPLATE row is no design: the email goes without an image', async () => {
    const o = await privateEvent();
    await addLeftoverTemplateDesign(o.event.id, o.organiser.id);
    const ctx = await inviteEmailRendering.buildDispatchContext(
      await prisma.event.findUniqueOrThrow({ where: { id: o.event.id }, include: { eventDays: true } })
    );
    expect(ctx.design).toBeNull();
    const html = await reminderHtmlFor(o.event.id, o.invite.id);
    expect(html).not.toContain('res.cloudinary.com');
    expect(html).toContain('Open your e-velope');
  }, 60000);
});
