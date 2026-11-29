import { describe, it, expect, afterEach, beforeAll, afterAll, vi } from 'vitest';
import { readdirSync, readFileSync, statSync } from 'fs';
import { join, relative } from 'path';
import { fileURLToPath } from 'url';
import request from 'supertest';
import { type SubscriptionTierConfig } from '@prisma/client';
import app from '../../src/app.js';
import { assertShareUrlConfigValid, publicEventLinkFor, shortLinkFor } from '../../src/shared/utils/share-url.util.js';
import { buildInviteSmsBody, buildReminderSmsBody } from '../../src/modules/invite/invite-message.util.js';
import { countSmsSegments, gsmLength } from '../../src/shared/messaging/sms-segments.util.js';
import { inviteDispatchService } from '../../src/modules/invite/invite-dispatch.service.js';
import { emailSendWorker } from '../../src/modules/email-send/email-send.worker.js';
import { guestRepository } from '../../src/modules/guest/guest.repository.js';
import { fakeSms } from '../helpers/fake-sms.js';
import { headersFor, installFirebaseMock } from '../helpers/team.js';
import { createPublicEvent, cleanupPublicEventFixtures } from '../public-events/helpers.js';
import {
  createTestTenant,
  deleteTestTenant,
  createTestUserRow,
  deleteTestUserRow,
  createTestEvent,
  deleteTestEvent,
  createTestEventDay,
  deleteTestGuest,
  prisma,
} from '../helpers/fixtures.js';

// ─────────────────────────────────────────
//  SHARE_BASE_URL — with it set, every share link the backend builds (a
//  text's short link, a public event's link from the API) is on the share
//  host, where its link preview shows the event; unset, today's frontend
//  links, unchanged. Anything but an origin stops the app at load.
// ─────────────────────────────────────────

const FRONTEND = 'https://frontend.example.test';
const SHARE = 'https://go.example.test';

afterEach(async () => {
  vi.unstubAllEnvs();
  await cleanupPublicEventFixtures();
});

describe('the links', () => {
  it("unset or blank: today's frontend links", () => {
    vi.stubEnv('FRONTEND_BASE_URL', FRONTEND);
    for (const value of [undefined, '', '   ']) {
      vi.stubEnv('SHARE_BASE_URL', value);
      expect(shortLinkFor('AbC123xYz9')).toBe(`${FRONTEND}/r/AbC123xYz9`);
      expect(publicEventLinkFor('f'.repeat(64))).toBe(`${FRONTEND}/register?token=${'f'.repeat(64)}`);
    }
  });

  it('set: on the share host (a trailing slash dropped)', () => {
    vi.stubEnv('FRONTEND_BASE_URL', FRONTEND);
    vi.stubEnv('SHARE_BASE_URL', `${SHARE}/`);
    expect(shortLinkFor('AbC123xYz9')).toBe(`${SHARE}/r/AbC123xYz9`);
    expect(publicEventLinkFor('f'.repeat(64))).toBe(`${SHARE}/e/${'f'.repeat(64)}`);
  });

  it('anything but an origin throws, naming the variable', () => {
    for (const value of ['go.e-velope.co.za', 'ftp://go.example.test', 'https://go.example.test/r', 'https://go.example.test/?x=1', 'https://u:p@go.example.test']) {
      vi.stubEnv('SHARE_BASE_URL', value);
      expect(() => assertShareUrlConfigValid()).toThrow(/SHARE_BASE_URL must be blank, or the share host's absolute URL/);
      expect(() => shortLinkFor('AbC123xYz9')).toThrow(/SHARE_BASE_URL/);
    }
  });

  it('loading the app with an invalid value throws before it can serve anything', async () => {
    vi.stubEnv('SHARE_BASE_URL', 'https://go.example.test/path');
    vi.resetModules();
    await expect(import('../../src/app.js')).rejects.toThrow(/SHARE_BASE_URL must be blank/);
  }, 30000);

  it('process.env.SHARE_BASE_URL is read only in share-url.util.ts', () => {
    const srcDir = fileURLToPath(new URL('../../src', import.meta.url));
    const files: string[] = [];
    const walk = (dir: string) => {
      for (const name of readdirSync(dir)) {
        const path = join(dir, name);
        if (statSync(path).isDirectory()) walk(path);
        else if (path.endsWith('.ts')) files.push(path);
      }
    };
    walk(srcDir);
    const readers = files
      .filter((f) => /process\.env(\.SHARE_BASE_URL|\[\s*['"`]SHARE_BASE_URL)/.test(readFileSync(f, 'utf8')))
      .map((f) => relative(srcDir, f))
      .filter((f) => f !== join('shared', 'utils', 'share-url.util.ts'));
    expect(readers).toEqual([]);
  });
});

describe("a public event's share link from the API", () => {
  it('on the share host when set, on read and on regenerate; the frontend link when not', async () => {
    installFirebaseMock();
    const ev = await createPublicEvent();
    vi.stubEnv('FRONTEND_BASE_URL', FRONTEND);
    vi.stubEnv('SHARE_BASE_URL', SHARE);

    const read = await request(app).get(`/api/events/${ev.eventId}/share-link`).set(headersFor(ev.organiser));
    expect(read.status).toBe(200);
    expect(read.body.data.url).toBe(`${SHARE}/e/${ev.shareToken}`);

    const regenerated = await request(app).post(`/api/events/${ev.eventId}/share-link/regenerate`).set(headersFor(ev.organiser));
    expect(regenerated.body.data.url).toMatch(/^https:\/\/go\.example\.test\/e\/[0-9a-f]{64}$/);

    vi.stubEnv('SHARE_BASE_URL', '');
    const today = await request(app).get(`/api/events/${ev.eventId}/share-link`).set(headersFor(ev.organiser));
    expect(today.body.data.url).toMatch(/^https:\/\/frontend\.example\.test\/register\?token=[0-9a-f]{64}$/);
  }, 60000);
});

describe('a text message from the queue', () => {
  let savedSpark: SubscriptionTierConfig | null = null;
  beforeAll(async () => {
    savedSpark = await prisma.subscriptionTierConfig.findUnique({ where: { tier: 'SPARK' } });
    await prisma.subscriptionTierConfig.upsert({
      where: { tier: 'SPARK' },
      create: { tier: 'SPARK', maxEvents: null, maxGuestsPerEvent: null, maxSmsPerMonth: null, maxVendorSpaces: null, smsEnabled: true },
      update: { smsEnabled: true, maxSmsPerMonth: null },
    });
  });
  afterAll(async () => {
    if (savedSpark) {
      await prisma.subscriptionTierConfig.update({ where: { tier: 'SPARK' }, data: { smsEnabled: savedSpark.smsEnabled, maxSmsPerMonth: savedSpark.maxSmsPerMonth } });
    } else {
      await prisma.subscriptionTierConfig.deleteMany({ where: { tier: 'SPARK' } });
    }
  });

  const textOne = async (shareBase: string | undefined) => {
    vi.stubEnv('FRONTEND_BASE_URL', FRONTEND);
    vi.stubEnv('SHARE_BASE_URL', shareBase ?? '');
    const tenant = await createTestTenant();
    const organiser = await createTestUserRow({ role: 'TENANT_ADMIN', tenantId: tenant.id });
    const event = await createTestEvent(tenant.id, organiser.id);
    const day = await createTestEventDay(event.id, organiser.id);
    const { guest, invite } = await guestRepository.createWithInvite(event.id, organiser.id, {
      firstName: 'Phone', surname: 'Guest', email: null, phoneNumber: '+27825550401', eventDayIds: [day.id], plusOnesAllowed: 0,
    });
    try {
      await inviteDispatchService.sendBulk(event.id, [guest.id], organiser.id, 'TENANT_ADMIN', tenant.id);
      expect(await emailSendWorker.runOnce({ eventId: event.id })).toMatchObject({ sent: 1 });
      const { shortCode } = await prisma.invite.findUniqueOrThrow({ where: { id: invite.id } });
      return { body: fakeSms.sent()[0]!.body, shortCode: shortCode! };
    } finally {
      await prisma.smsSendLog.deleteMany({ where: { eventId: event.id } });
      await deleteTestGuest(guest.id);
      await prisma.eventDay.deleteMany({ where: { eventId: event.id } });
      await deleteTestEvent(event.id);
      await deleteTestUserRow(organiser.id);
      await deleteTestTenant(tenant.id);
    }
  };

  it('carries the share host short link when set', async () => {
    const { body, shortCode } = await textOne(SHARE);
    expect(body.endsWith(` ${SHARE}/r/${shortCode}`)).toBe(true);
  }, 60000);

  it("carries today's frontend short link when not", async () => {
    const { body, shortCode } = await textOne(undefined);
    expect(body.endsWith(` ${FRONTEND}/r/${shortCode}`)).toBe(true);
  }, 60000);
});

describe('one SMS (160 GSM-7) with every host the share link may use', () => {
  const LONG_HOST = 'Thandiwe & Sipho Mokoena-Dlamini';
  const LONG_EVENT = 'The Mokoena-Dlamini Family’s Twenty-Fifth Wedding Anniversary Celebration Weekend';
  const DEADLINE = new Date('2026-12-05T00:00:00Z');
  const HOSTS = [
    'https://www.e-velope.co.za',
    'https://go.e-velope.co.za',
    'https://dev.go.e-velope.co.za',
    'https://staging.go.e-velope.co.za',
  ];

  for (const host of HOSTS) {
    it(`${host}: the longest invitation and reminder still fit one part`, () => {
      const link = `${host}/r/AbC123xYz9`;
      const invite = buildInviteSmsBody(LONG_HOST, LONG_EVENT, link);
      const reminder = buildReminderSmsBody(LONG_HOST, LONG_EVENT, link, DEADLINE);
      for (const text of [invite, reminder]) {
        const count = countSmsSegments(text);
        expect(count).toMatchObject({ encoding: 'GSM-7', segments: 1 });
        expect(count.units).toBeLessThanOrEqual(160);
        expect(text.endsWith(link)).toBe(true);
      }
      console.log(`[sms report] ${host} link ${link.length}: invitation (${gsmLength(invite)}): ${invite}`);
      console.log(`[sms report] ${host} link ${link.length}: reminder (${gsmLength(reminder)}): ${reminder}`);
    });
  }
});
