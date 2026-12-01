import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import request from 'supertest';
import app from '../../src/app.js';
import { guestRepository } from '../../src/modules/guest/guest.repository.js';
import { formatGuestDate } from '../../src/shared/utils/guest-date.util.js';
import { SHARE_PREVIEW_FAILURES_PER_IP_PER_15_MIN } from '../../src/shared/middleware/rate-limit.middleware.js';
import { addCanvasDesign, removeDesigns } from '../helpers/design-card.js';
import { createPublicEvent, cleanupPublicEventFixtures, freshIp, prisma, type PublicEventFixture } from '../public-events/helpers.js';

// ─────────────────────────────────────────
//  LINK PREVIEWS — GET /r/:code (a text's short link) and GET
//  /e/:shareToken (a public event's link) answer a small HTML page with the
//  event's preview tags, then send the person on to the frontend.
//    image: the design's card (padded onto 1200 × 630 in its envelope
//           colour), else the cover (cropped to fill, automatic focus), else
//           the e-velope default;
//    title: the event's name; description: "<host> invites you", or a
//           public event's date and venue;
//    never a guest's name, contact details or answers;
//    cancelled, archived and unknown links: the default, same redirect;
//    every value escaped; no code or token in an image URL.
// ─────────────────────────────────────────

const CLOUD = 'democloud';
const FRONTEND = 'https://frontend.example.test';
const SHARE = 'https://go.example.test';
const DEFAULT_IMAGE = `${FRONTEND}/brand/e-velope-og-image.png`;

beforeEach(() => {
  vi.stubEnv('FRONTEND_BASE_URL', FRONTEND);
  vi.stubEnv('SHARE_BASE_URL', SHARE);
  vi.stubEnv('CLOUDINARY_CLOUD_NAME', CLOUD);
  vi.stubEnv('CLOUDINARY_API_KEY', 'test-key');
  vi.stubEnv('CLOUDINARY_API_SECRET', 'test-secret');
});

const eventIds: string[] = [];
afterEach(async () => {
  vi.unstubAllEnvs();
  await removeDesigns(eventIds.splice(0));
  await cleanupPublicEventFixtures();
});

let codeCounter = 0;
const freshCode = () => `Pv${Date.now().toString(36).slice(-4)}${(codeCounter++).toString(36).padStart(4, '0')}`.slice(0, 10).padEnd(10, 'x');

const GUEST = {
  firstName: 'Nomvula',
  surname: 'Khumalo-Previewtest',
  email: 'nomvula.preview@example.test',
  phoneNumber: '+27825550777',
};
const ANSWER = 'Vegetarian, no nuts please';

// An event (public, so both links work), its host, and one guest with a
// short code, an answer and a plus-one.
const setup = async (event: Record<string, unknown> = {}) => {
  const ev = await createPublicEvent({ event: { hostName: 'Thandi & Sipho', ...event } });
  eventIds.push(ev.eventId);
  const { guest, invite } = await guestRepository.createWithInvite(ev.eventId, ev.organiser.id, {
    ...GUEST,
    eventDayIds: ev.dayIds,
    plusOnesAllowed: 1,
  });
  const code = freshCode();
  await prisma.invite.update({ where: { id: invite.id }, data: { shortCode: code } });
  await prisma.guest.create({
    data: { eventId: ev.eventId, hostGuestId: guest.id, firstName: 'Bongani', surname: 'Plusone', plusOnesAllowed: 0, isArchived: false },
  });
  const field = await prisma.rsvpField.create({
    data: { eventId: ev.eventId, label: 'Dietary needs', fieldType: 'TEXT', order: 1, createdBy: ev.organiser.id, updatedBy: ev.organiser.id },
  });
  await prisma.rsvpResponse.create({ data: { inviteId: invite.id, rsvpFieldId: field.id, value: ANSWER } });
  return { ev, guest, invite, code };
};

const get = (path: string, ip = freshIp()) => request(app).get(path).set('X-Forwarded-For', ip);

const tag = (html: string, key: string): string | null => {
  const m = new RegExp(`<meta (?:property|name)="${key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}" content="([^"]*)">`).exec(html);
  // escapeHtml's five entities, decoded (&amp; last).
  return m
    ? m[1]!.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&')
    : null;
};

const addCover = (ev: PublicEventFixture, publicId = `dev/t/${ev.tenantId}/e/${ev.eventId}/cover/abc`) =>
  prisma.event.update({
    where: { id: ev.eventId },
    data: { coverImagePublicId: publicId, coverImageUrl: `https://res.cloudinary.com/${CLOUD}/image/upload/v1700000000/${publicId}.jpg` },
  });

describe('the image, the title and the description', () => {
  it('the card: padded (not cropped) onto 1200 × 630 in the envelope colour, as a JPEG with automatic quality', async () => {
    const { ev, code } = await setup();
    const { card } = await addCanvasDesign(ev.eventId, ev.tenantId, ev.organiser.id, { envelopeColor: '#1f3a5f', altText: 'Navy card' });
    await addCover(ev);
    const res = await get(`/r/${code}`);
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toMatch(/^text\/html/);
    const html = res.text;
    const image = `https://res.cloudinary.com/${CLOUD}/image/upload/c_pad,w_1200,h_630,b_rgb:1F3A5F,f_jpg,q_auto/${card!.publicId}.jpg`;
    expect(tag(html, 'og:image')).toBe(image);
    expect(tag(html, 'twitter:image')).toBe(image);
    expect(tag(html, 'og:image:width')).toBe('1200');
    expect(tag(html, 'og:image:height')).toBe('630');
    expect(tag(html, 'og:image:type')).toBe('image/jpeg');
    expect(tag(html, 'og:image:alt')).toBe('Navy card');
    expect(tag(html, 'twitter:card')).toBe('summary_large_image');
    const event = await prisma.event.findUniqueOrThrow({ where: { id: ev.eventId } });
    expect(tag(html, 'og:title')).toBe(event.name);
    expect(html).toContain(`<title>${event.name}</title>`);
    expect(tag(html, 'og:description')).toBe('Thandi & Sipho invites you');
    expect(tag(html, 'og:url')).toBe(`${SHARE}/r/${code}`);
  }, 60000);

  it('a cover image only: cropped to fill 1200 × 630 with automatic focus', async () => {
    const { ev, code } = await setup();
    const publicId = `dev/t/${ev.tenantId}/e/${ev.eventId}/cover/abc`;
    await addCover(ev, publicId);
    const html = (await get(`/r/${code}`)).text;
    expect(tag(html, 'og:image')).toBe(`https://res.cloudinary.com/${CLOUD}/image/upload/c_fill,g_auto,w_1200,h_630,f_jpg,q_auto/${publicId}.jpg`);
    expect(tag(html, 'og:image:width')).toBe('1200');
    expect(tag(html, 'og:image:height')).toBe('630');
  }, 60000);

  it('neither: the e-velope default', async () => {
    const { ev, code } = await setup();
    // A cover hosted elsewhere can't be resized: left out.
    await prisma.event.update({ where: { id: ev.eventId }, data: { coverImageUrl: 'https://elsewhere.example.test/a.jpg', coverImagePublicId: null } });
    const html = (await get(`/r/${code}`)).text;
    expect(tag(html, 'og:image')).toBe(DEFAULT_IMAGE);
    expect(tag(html, 'og:image:type')).toBe('image/png');
    expect(tag(html, 'og:image:width')).toBe('1200');
    expect(tag(html, 'og:image:height')).toBe('630');
    expect(html).not.toContain('elsewhere.example.test');
  }, 60000);

  it('a card whose file is gone falls back to the cover', async () => {
    const { ev, code } = await setup();
    await addCanvasDesign(ev.eventId, ev.tenantId, ev.organiser.id, { cardStatus: 'DELETE_REQUESTED' });
    await addCover(ev);
    expect(tag((await get(`/r/${code}`)).text, 'og:image')).toContain('/c_fill,g_auto,');
  }, 60000);

  it("a public event's link: its name, its first day's date and venue, the same image order", async () => {
    const { ev } = await setup();
    const { card } = await addCanvasDesign(ev.eventId, ev.tenantId, ev.organiser.id);
    const res = await get(`/e/${ev.shareToken}`);
    expect(res.status).toBe(200);
    const html = res.text;
    const day = await prisma.eventDay.findUniqueOrThrow({ where: { id: ev.dayIds[0]! } });
    expect(tag(html, 'og:description')).toBe(`${formatGuestDate(day.date)} · ${day.location}`);
    expect(tag(html, 'og:image')).toContain(`/c_pad,w_1200,h_630,b_rgb:1F3A5F,f_jpg,q_auto/${card!.publicId}.jpg`);
    expect(tag(html, 'og:url')).toBe(`${SHARE}/e/${ev.shareToken}`);
  }, 60000);

  it('with no host of its own, an invitation says "You\'re invited"', async () => {
    const { code } = await setup({ hostName: null });
    expect(tag((await get(`/r/${code}`)).text, 'og:description')).toBe("You're invited");
  }, 60000);
});

describe('never a guest', () => {
  it("a personal invitation's preview holds no guest name, contact, answer, plus-one or token (the whole HTML)", async () => {
    const { ev, invite, code } = await setup();
    await addCanvasDesign(ev.eventId, ev.tenantId, ev.organiser.id);
    const html = (await get(`/r/${code}`)).text;
    for (const value of [GUEST.firstName, GUEST.surname, GUEST.email, GUEST.phoneNumber, '825550777', ANSWER, 'Bongani', 'Plusone', invite.token, invite.id]) {
      expect(html, value).not.toContain(value);
    }
  }, 60000);
});

describe('escaping', () => {
  it('an event and host named with a script tag stay inert text', async () => {
    const { code, ev } = await setup({ name: '<script>alert("name")</script>', hostName: '"><img src=x onerror=alert(1)>' });
    for (const html of [(await get(`/r/${code}`)).text, (await get(`/e/${ev.shareToken}`)).text]) {
      expect(html).not.toContain('<script>alert');
      expect(html).not.toContain('<img src=x');
      expect(html).toContain('&lt;script&gt;alert(&quot;name&quot;)&lt;/script&gt;');
      // The page's one script is its own, with this response's nonce.
      expect(html.match(/<script/g)).toHaveLength(1);
    }
    const res = await get(`/r/${code}`);
    const nonce = /script-src 'nonce-([^']+)'/.exec(res.headers['content-security-policy'] as string)![1];
    expect(res.text).toContain(`<script nonce="${nonce}">`);
  }, 60000);
});

describe('links that name no live event', () => {
  const expectDefault = (html: string) => {
    expect(tag(html, 'og:title')).toBe('e-velope | Make it Memorable');
    expect(tag(html, 'og:image')).toBe(DEFAULT_IMAGE);
  };

  it('cancelled, archived, draft, removed guest and unknown codes: the default, still sent on to the frontend', async () => {
    const cancelled = await setup();
    await prisma.event.update({ where: { id: cancelled.ev.eventId }, data: { status: 'CANCELLED' } });
    const archived = await setup();
    await prisma.event.update({ where: { id: archived.ev.eventId }, data: { isArchived: true } });
    const removed = await setup();
    await prisma.invite.update({ where: { id: removed.invite.id }, data: { isArchived: true } });
    for (const { ev } of [cancelled, archived]) {
      await addCanvasDesign(ev.eventId, ev.tenantId, ev.organiser.id);
    }
    for (const code of [cancelled.code, archived.code, removed.code, 'Unkn0wnCod', 'not-a-code']) {
      const res = await get(`/r/${code}`);
      expect(res.status, code).toBe(200);
      expectDefault(res.text);
      expect(res.text).toContain(`url=${FRONTEND}/r/${code}`);
      expect(res.text).not.toContain('Thandi');
    }
  }, 60000);

  it("a public event's link: cancelled, archived, no longer public, unknown, or publicEvents off", async () => {
    const cancelled = await setup();
    await prisma.event.update({ where: { id: cancelled.ev.eventId }, data: { status: 'CANCELLED' } });
    const archived = await setup();
    await prisma.event.update({ where: { id: archived.ev.eventId }, data: { isArchived: true } });
    const privateNow = await setup();
    await prisma.event.update({ where: { id: privateNow.ev.eventId }, data: { visibility: 'PRIVATE' } });
    const live = await setup();
    for (const token of [cancelled.ev.shareToken, archived.ev.shareToken, privateNow.ev.shareToken, 'pub-unknown']) {
      const res = await get(`/e/${token}`);
      expectDefault(res.text);
      expect(res.text).toContain(`url=${FRONTEND}/register?token=${token}`);
    }
    vi.stubEnv('FEATURES_DISABLED', 'publicEvents');
    expectDefault((await get(`/e/${live.ev.shareToken}`)).text);
  }, 60000);
});

describe('the redirect', () => {
  it("goes where the frontend link goes today: /r/<code> and /register?token=<token>, by meta refresh, script and link", async () => {
    const { ev, code } = await setup();
    const short = await get(`/r/${code}`);
    const target = `${FRONTEND}/r/${code}`;
    expect(short.text).toContain(`<meta http-equiv="refresh" content="0;url=${target}">`);
    expect(short.text).toContain(`window.location.replace("${target}")`);
    expect(short.text).toContain(`<a href="${target}">`);

    const pub = await get(`/e/${ev.shareToken}`);
    expect(pub.text).toContain(`<meta http-equiv="refresh" content="0;url=${FRONTEND}/register?token=${ev.shareToken}">`);
    expect(pub.text).toContain(`window.location.replace("${FRONTEND}/register?token=${ev.shareToken}")`);
  }, 60000);

  it('cached a few minutes, never indexed', async () => {
    const { code } = await setup();
    const res = await get(`/r/${code}`);
    expect(res.headers['cache-control']).toBe('public, max-age=300');
    expect(res.headers['x-robots-tag']).toBe('noindex');
    expect(res.headers['referrer-policy']).toBe('no-referrer');
  }, 60000);
});

describe('no code or token in an image URL', () => {
  it('card, cover and default, on both links', async () => {
    const withCard = await setup();
    await addCanvasDesign(withCard.ev.eventId, withCard.ev.tenantId, withCard.ev.organiser.id);
    const withCover = await setup();
    await addCover(withCover.ev);
    const neither = await setup();
    for (const { ev, code, invite } of [withCard, withCover, neither]) {
      for (const html of [(await get(`/r/${code}`)).text, (await get(`/e/${ev.shareToken}`)).text]) {
        for (const key of ['og:image', 'og:image:secure_url', 'twitter:image']) {
          const url = tag(html, key)!;
          expect(url).toBeTruthy();
          for (const secret of [code, ev.shareToken, invite.token]) expect(url).not.toContain(secret);
        }
      }
    }
  }, 60000);
});

describe('rate limits', () => {
  it('after too many links that name nothing, one IP gets the default (429) without a lookup, still sent on', async () => {
    const { code } = await setup();
    const ip = freshIp();
    for (let i = 0; i < SHARE_PREVIEW_FAILURES_PER_IP_PER_15_MIN; i++) {
      expect((await get(`/r/Unkn0wn${String(i).padStart(3, '0')}`, ip)).status).toBe(200);
    }
    const limited = await get(`/r/${code}`, ip);
    expect(limited.status).toBe(429);
    expect(limited.headers['cache-control']).toBe('no-store');
    expect(tag(limited.text, 'og:image')).toBe(DEFAULT_IMAGE);
    expect(limited.text).toContain(`url=${FRONTEND}/r/${code}`);
    // Another IP is unaffected.
    expect(tag((await get(`/r/${code}`)).text, 'og:title')).not.toBe('e-velope | Make it Memorable');
  }, 60000);
});
