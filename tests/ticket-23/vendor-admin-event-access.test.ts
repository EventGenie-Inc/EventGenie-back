import { randomUUID } from 'crypto';
import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import request from 'supertest';
import app from '../../src/app.js';
import { createActor, createEventWithDay, assign, headersFor, installFirebaseMock, prisma, type Actor } from '../helpers/team.js';
import { saveTierConfigs, writeTierConfig } from '../helpers/tier-config.js';
import { createVendor, createVendorOrg, deleteVendorOrgs, type VendorOrg } from '../vendor/helpers.js';
import { resolveEventScope } from '../../src/modules/event/event.service.js';
import { EVENT_ACCESS_ROLES, canAccessEvents } from '../../src/shared/utils/event-access.util.js';

// ─────────────────────────────────────────
//  Ticket 23, Round 1 (addition): A VENDOR ADMIN REACHES NO EVENT (Levy, 24 Dec)
//
//  GET /api/events is an empty list for an EVENT_VENDOR; GET /api/events/:id
//  and every event route and sub-route refuse them with the standard 403
//  (the guest documents' routes keep their hidden 404, the global body),
//  before the event is looked up. Nearby vendors by an event: 403 too.
//  Tenant admins and event admins pass every guard as before.
// ─────────────────────────────────────────

const STANDARD_403 = { status: 'error', message: 'You do not have permission to access this resource' };
const tenantIds: string[] = [];
let org: VendorOrg;
let vendorAdmin: Actor;
let eventAdmin: Actor;
let eventId: string;
let dayId: string;
let restoreTiers: (() => Promise<void>) | null = null;

beforeAll(async () => {
  restoreTiers = await saveTierConfigs(['ELEVATE']);
  await writeTierConfig('ELEVATE', { vendorMarketplace: true });
  org = await createVendorOrg(tenantIds);
  vendorAdmin = await createVendor(org.tenantId, [], org.admin.id);
  eventAdmin = await createActor('EVENT_ADMIN', org.tenantId);
  const { event, day } = await createEventWithDay(org.tenantId, org.admin.id, 'T23 Organisation Event');
  eventId = event.id;
  dayId = day.id;
}, 60_000);
beforeEach(() => installFirebaseMock({}));
afterAll(async () => {
  await prisma.eventAssignment.deleteMany({ where: { tenantId: { in: tenantIds } } });
  await prisma.eventDraft.deleteMany({ where: { tenantId: { in: tenantIds } } });
  await deleteVendorOrgs(tenantIds);
  if (restoreTiers) await restoreTiers();
}, 180_000);

type Method = 'get' | 'post' | 'put' | 'patch' | 'delete';
interface RouteCase {
  method: Method;
  path: (e: string) => string;
  body?: (e: string) => Record<string, unknown>;
  // Roles the route's own guard refuses anyway (not a change).
  refuses?: ('TENANT_ADMIN' | 'EVENT_ADMIN')[];
  // The guest documents' routes answer any other role the global 404.
  hidden?: boolean;
}

const X = () => randomUUID();
const r = (method: Method, path: (e: string) => string, extra: Partial<RouteCase> = {}): RouteCase => ({ method, path, ...extra });

// Every signed-in event route and sub-route (app.ts), and the routes outside
// /api/events that reach an event, its guests or invites.
const EVENT_ROUTES: RouteCase[] = [
  r('get', (e) => `/api/events/${e}`),
  r('get', (e) => `/api/events/${e}/share-link`),
  r('post', (e) => `/api/events/${e}/share-link/regenerate`),
  r('post', () => '/api/events', { body: () => ({}) }),
  r('post', (e) => `/api/events/${e}/duplicate`),
  r('put', (e) => `/api/events/${e}`, { body: () => ({}) }),
  r('put', (e) => `/api/events/${e}/visibility`, { body: () => ({}) }),
  r('put', (e) => `/api/events/${e}/website`, { body: () => ({}) }),
  r('post', (e) => `/api/events/${e}/publish`),
  r('post', (e) => `/api/events/${e}/cancel`),
  r('post', (e) => `/api/events/${e}/reactivate`, { refuses: ['TENANT_ADMIN', 'EVENT_ADMIN'] }),
  r('put', (e) => `/api/events/${e}/full`, { body: () => ({}) }),
  r('get', (e) => `/api/events/${e}/days`),
  r('get', (e) => `/api/events/${e}/days/${X()}`),
  r('post', (e) => `/api/events/${e}/days`, { body: () => ({}) }),
  r('put', (e) => `/api/events/${e}/days/${X()}`, { body: () => ({}) }),
  r('delete', (e) => `/api/events/${e}/days/${X()}`),
  r('get', (e) => `/api/events/${e}/guests`),
  r('post', (e) => `/api/events/${e}/guests`, { body: () => ({}) }),
  r('get', (e) => `/api/events/${e}/guests/import-template`),
  r('get', (e) => `/api/events/${e}/guests/export`),
  r('post', (e) => `/api/events/${e}/guests/import`),
  r('get', (e) => `/api/events/${e}/invites`),
  r('get', (e) => `/api/events/${e}/invites/${X()}`),
  r('post', (e) => `/api/events/${e}/invites`, { body: () => ({}) }),
  r('put', (e) => `/api/events/${e}/invites/${X()}`, { body: () => ({}) }),
  r('delete', (e) => `/api/events/${e}/invites/${X()}`),
  r('post', (e) => `/api/events/${e}/invites/${X()}/reactivate`),
  r('get', (e) => `/api/events/${e}/invites/sends/${X()}`),
  r('post', (e) => `/api/events/${e}/invites/send`, { body: () => ({}) }),
  r('post', (e) => `/api/events/${e}/invites/credit-quote`, { body: () => ({}) }),
  r('post', (e) => `/api/events/${e}/invites/remind`, { body: () => ({}) }),
  r('post', (e) => `/api/events/${e}/invites/${X()}/resend`),
  r('get', (e) => `/api/events/${e}/reminder-schedules`),
  r('post', (e) => `/api/events/${e}/reminder-schedules`, { body: () => ({}) }),
  r('post', (e) => `/api/events/${e}/reminder-schedules/${X()}/cancel`),
  r('get', (e) => `/api/events/${e}/check-in/days/${dayId}`),
  r('get', (e) => `/api/events/${e}/check-in/days/${dayId}/counts`),
  r('post', (e) => `/api/events/${e}/check-in/days/${dayId}`, { body: () => ({}) }),
  r('post', (e) => `/api/events/${e}/check-in/scan`, { body: () => ({}) }),
  r('delete', (e) => `/api/events/${e}/check-in/days/${dayId}/guests/${X()}`),
  r('delete', (e) => `/api/events/${e}/check-in/days/${dayId}/tickets/${X()}`),
  r('get', (e) => `/api/events/${e}/rsvp-fields`),
  r('get', (e) => `/api/events/${e}/rsvp-fields/${X()}`),
  r('post', (e) => `/api/events/${e}/rsvp-fields`, { body: () => ({}) }),
  r('put', (e) => `/api/events/${e}/rsvp-fields/${X()}`, { body: () => ({}) }),
  r('delete', (e) => `/api/events/${e}/rsvp-fields/${X()}`),
  r('get', (e) => `/api/events/${e}/program`),
  r('get', (e) => `/api/events/${e}/program/${X()}`),
  r('post', (e) => `/api/events/${e}/program`, { body: () => ({}) }),
  r('put', (e) => `/api/events/${e}/program/${X()}`, { body: () => ({}) }),
  r('delete', (e) => `/api/events/${e}/program/${X()}`),
  r('get', (e) => `/api/events/${e}/program/${X()}/items`),
  r('get', (e) => `/api/events/${e}/program/${X()}/items/${X()}`),
  r('post', (e) => `/api/events/${e}/program/${X()}/items`, { body: () => ({}) }),
  r('put', (e) => `/api/events/${e}/program/${X()}/items/${X()}`, { body: () => ({}) }),
  r('delete', (e) => `/api/events/${e}/program/${X()}/items/${X()}`),
  r('get', (e) => `/api/events/${e}/tickets`),
  r('get', (e) => `/api/events/${e}/tickets/${X()}`),
  r('post', (e) => `/api/events/${e}/tickets`, { body: () => ({}) }),
  r('put', (e) => `/api/events/${e}/tickets/${X()}`, { body: () => ({}) }),
  r('delete', (e) => `/api/events/${e}/tickets/${X()}`),
  r('get', (e) => `/api/events/${e}/ticket-sales`),
  r('put', (e) => `/api/events/${e}/ticket-sales`, { body: () => ({}) }),
  r('post', (e) => `/api/events/${e}/ticket-sales/hosting-confirmation`, { body: () => ({}) }),
  r('put', (e) => `/api/events/${e}/ticket-sales/refund-policy`, { body: () => ({}) }),
  r('get', (e) => `/api/events/${e}/ticket-sales/refunds`),
  r('get', (e) => `/api/events/${e}/ticket-sales/refunds/export`),
  r('get', (e) => `/api/events/${e}/ticket-sales/summary`),
  r('get', (e) => `/api/events/${e}/ticket-sales/orders`),
  r('post', (e) => `/api/events/${e}/ticket-sales/orders/${X()}/cancel`),
  r('get', (e) => `/api/events/${e}/pass`),
  r('get', (e) => `/api/events/${e}/pass/purchases`),
  r('get', (e) => `/api/events/${e}/pass/sms-bundle`),
  r('post', (e) => `/api/events/${e}/pass/purchase`, { body: () => ({}), refuses: ['EVENT_ADMIN'] }),
  r('post', (e) => `/api/events/${e}/pass/purchases/${X()}/reconcile`, { refuses: ['EVENT_ADMIN'] }),
  r('post', (e) => `/api/events/${e}/pass/sms-bundle/purchase`, { body: () => ({}), refuses: ['EVENT_ADMIN'] }),
  r('post', (e) => `/api/events/${e}/pass/sms-bundle/purchases/${X()}/reconcile`, { refuses: ['EVENT_ADMIN'] }),
  r('get', (e) => `/api/events/${e}/invitation-design`),
  r('put', (e) => `/api/events/${e}/invitation-design`, { body: () => ({}) }),
  r('delete', (e) => `/api/events/${e}/invitation-design`),
  r('post', (e) => `/api/events/${e}/invitation-design/upload-signature`, { body: () => ({}) }),
  r('post', (e) => `/api/events/${e}/invitation-design/canvas-upload-signature`, { body: () => ({}) }),
  r('post', (e) => `/api/events/${e}/invitation-design/from-starter`, { body: () => ({}) }),
  r('get', (e) => `/api/events/${e}/registration-settings`),
  r('put', (e) => `/api/events/${e}/registration-settings`, { body: () => ({}) }),
  r('get', (e) => `/api/events/${e}/registrations/pending`),
  r('post', (e) => `/api/events/${e}/registrations/${X()}/approve`),
  r('post', (e) => `/api/events/${e}/registrations/${X()}/decline`),
  r('get', (e) => `/api/events/${e}/registration-emails/skipped`),
  r('post', (e) => `/api/events/${e}/registration-emails/send-skipped/quote`, { body: () => ({}) }),
  r('post', (e) => `/api/events/${e}/registration-emails/send-skipped`, { body: () => ({}) }),
  r('get', (e) => `/api/events/${e}/announcements`),
  r('post', (e) => `/api/events/${e}/announcements/preview`, { body: () => ({}) }),
  r('post', (e) => `/api/events/${e}/announcements/credit-quote`, { body: () => ({}) }),
  r('post', (e) => `/api/events/${e}/announcements`, { body: () => ({}) }),
  r('get', (e) => `/api/events/${e}/feedback`),
  r('put', (e) => `/api/events/${e}/feedback`, { body: () => ({}) }),
  r('post', (e) => `/api/events/${e}/feedback/logo-signature`, { body: () => ({}) }),
  r('get', (e) => `/api/events/${e}/documents`, { hidden: true }),
  r('get', (e) => `/api/events/${e}/documents/${X()}/link`, { hidden: true }),
  r('post', (e) => `/api/events/${e}/memory-hub/download`, { body: () => ({}) }),
  r('get', (e) => `/api/events/${e}/memory-hub`),
  r('post', (e) => `/api/events/${e}/memory-hub`, { body: () => ({}) }),
  r('put', (e) => `/api/events/${e}/memory-hub/${X()}`, { body: () => ({}) }),
  r('post', (e) => `/api/events/${e}/memory-hub/${X()}/share-link`),
  r('delete', (e) => `/api/events/${e}/memory-hub/${X()}/share-link`),
  r('delete', (e) => `/api/events/${e}/memory-hub/${X()}`),
  r('post', (e) => `/api/events/${e}/memory-hub/${X()}/reactivate`),
  r('get', (e) => `/api/events/${e}/memory-hub/${X()}/items`),
  r('get', (e) => `/api/events/${e}/memory-hub/${X()}/items/${X()}`),
  r('post', (e) => `/api/events/${e}/memory-hub/${X()}/items`, { body: () => ({}) }),
  r('put', (e) => `/api/events/${e}/memory-hub/${X()}/items/${X()}`, { body: () => ({}) }),
  r('post', (e) => `/api/events/${e}/memory-hub/${X()}/items/${X()}/approve`),
  r('post', (e) => `/api/events/${e}/memory-hub/${X()}/items/${X()}/reject`),
  r('delete', (e) => `/api/events/${e}/memory-hub/${X()}/items/${X()}`),
  r('post', (e) => `/api/events/${e}/memory-hub/${X()}/items/${X()}/reactivate`),
  // Outside /api/events, reaching an event, its guests or invites.
  r('get', () => '/api/guests'),
  r('get', () => `/api/guests/${X()}`),
  r('put', () => `/api/guests/${X()}`, { body: () => ({}) }),
  r('delete', () => `/api/guests/${X()}`),
  r('post', () => `/api/guests/${X()}/reactivate`),
  r('get', () => `/api/attendance/invite/${X()}`),
  r('get', () => `/api/attendance/${X()}`),
  r('post', () => '/api/attendance', { body: () => ({}) }),
  r('delete', () => `/api/attendance/${X()}`),
  r('get', () => `/api/invites/${X()}/rsvp-responses`),
  r('get', () => `/api/invites/${X()}/rsvp-responses/${X()}`),
  r('get', (e) => `/api/ticket-purchases/event/${e}`),
  r('get', () => `/api/ticket-purchases/invite/${X()}`),
  r('get', () => `/api/ticket-purchases/${X()}`),
  r('get', () => '/api/event-drafts/current'),
  r('put', () => '/api/event-drafts/current', { body: () => ({}) }),
  r('delete', () => '/api/event-drafts/current'),
  r('post', () => '/api/event-drafts/current/materialize'),
  r('get', () => '/api/invitation-starters'),
  r('post', () => '/api/uploads/signature', { body: (e) => ({ purpose: 'EVENT_COVER', eventId: e }) }),
  r('post', () => '/api/uploads/signature', { body: (e) => ({ purpose: 'MEMORY_ITEM', eventId: e }) }),
  r('get', (e) => `/api/vendors/nearby?eventId=${e}`),
];

// The routes that change nothing on a nonexistent event: tenant admins and
// event admins are sent to these with an id that doesn't exist, so every
// handler stops at its lookup (or its validation) after the guard.
const SAFE_FOR_ADMINS = EVENT_ROUTES.filter((route) => !route.path('E').startsWith('/api/event-drafts') || route.method === 'get');

const send = (actor: Actor, route: RouteCase, e: string) => {
  const req = request(app)[route.method](route.path(e)).set(headersFor(actor));
  return route.body ? req.send(route.body(e)) : req;
};
const label = (route: RouteCase) => `${route.method.toUpperCase()} ${route.path(':eventId')}`;

describe('a vendor admin reaches no event', () => {
  it('GET /api/events: an empty list, whatever the state', async () => {
    for (const query of ['', '?state=ALL', '?state=ARCHIVED', '?archived=true']) {
      const res = await request(app).get(`/api/events${query}`).set(headersFor(vendorAdmin));
      expect(res.status, query).toBe(200);
      expect(res.body, query).toEqual({ status: 'ok', data: [] });
    }
    // The organisation has an event its admin sees.
    const admin = await request(app).get('/api/events').set(headersFor(org.admin));
    expect(admin.body.data.map((e: { id: string }) => e.id)).toContain(eventId);
  }, 60_000);

  it('every event route and sub-route: the standard 403 (the documents: their hidden 404)', async () => {
    const eventBefore = await prisma.event.findUniqueOrThrow({ where: { id: eventId } });
    for (const route of EVENT_ROUTES) {
      const res = await send(vendorAdmin, route, eventId);
      if (route.hidden) {
        expect(res.status, label(route)).toBe(404);
        expect(res.body.message, label(route)).not.toMatch(/document/i);
      } else {
        expect(res.status, `${label(route)}: ${JSON.stringify(res.body)}`).toBe(403);
        expect(res.body, label(route)).toEqual(STANDARD_403);
      }
    }
    expect(await prisma.event.findUniqueOrThrow({ where: { id: eventId } })).toEqual(eventBefore);
    expect(await prisma.eventDraft.count({ where: { createdByUserId: vendorAdmin.id } })).toBe(0);
    expect(await prisma.storedFile.count({ where: { uploadedByUserId: vendorAdmin.id } })).toBe(0);
  }, 180_000);

  it('the same answer for an event that does not exist: nothing is looked up', async () => {
    for (const path of [`/api/events/${X()}`, `/api/events/${X()}/guests`, `/api/events/${X()}/days`, `/api/vendors/nearby?eventId=${X()}`]) {
      const res = await request(app).get(path).set(headersFor(vendorAdmin));
      expect(res.status, path).toBe(403);
      expect(res.body).toEqual(STANDARD_403);
    }
  }, 60_000);

  it('even with an assignment row written straight to the table', async () => {
    const assigned = await createVendor(org.tenantId, [], org.admin.id);
    await assign(org.tenantId, assigned.id, eventId, org.admin.id);
    expect((await request(app).get('/api/events').set(headersFor(assigned))).body.data).toEqual([]);
    expect((await request(app).get(`/api/events/${eventId}`).set(headersFor(assigned))).status).toBe(403);
  }, 60_000);

  it('the event scope itself gives a vendor admin none (every lookup behind it fails closed)', async () => {
    expect(await resolveEventScope('EVENT_VENDOR', org.tenantId)).toEqual({ tenantId: org.tenantId, eventIds: [] });
    expect([...EVENT_ACCESS_ROLES].sort()).toEqual(['EVENT_ADMIN', 'SUPER_ADMIN', 'TENANT_ADMIN']);
    expect(canAccessEvents('EVENT_VENDOR')).toBe(false);
  }, 30_000);

  it('vendor discovery without an event still works for them', async () => {
    const res = await request(app).get('/api/vendors/nearby?latitude=-33.9&longitude=18.4').set(headersFor(vendorAdmin));
    expect(res.status, JSON.stringify(res.body)).toBe(200);
  }, 30_000);
});

describe('tenant admins and event admins are unchanged', () => {
  it('they list and open the event and its sub-resources', async () => {
    for (const actor of [org.admin, eventAdmin]) {
      const list = await request(app).get('/api/events').set(headersFor(actor));
      expect(list.status).toBe(200);
      expect(list.body.data.map((e: { id: string }) => e.id)).toContain(eventId);
      for (const path of [`/api/events/${eventId}`, `/api/events/${eventId}/days`, `/api/events/${eventId}/guests`, `/api/events/${eventId}/invites`, `/api/events/${eventId}/rsvp-fields`]) {
        const res = await request(app).get(path).set(headersFor(actor));
        expect(res.status, `${path}: ${JSON.stringify(res.body)}`).toBe(200);
      }
    }
  }, 60_000);

  it('a locked event admin still sees only their own event; an unassigned one is the 404', async () => {
    const locked = await createActor('EVENT_ADMIN', org.tenantId);
    const { event: mine } = await createEventWithDay(org.tenantId, org.admin.id, 'T23 Mine');
    await assign(org.tenantId, locked.id, mine.id, org.admin.id);
    const list = await request(app).get('/api/events').set(headersFor(locked));
    expect(list.body.data.map((e: { id: string }) => e.id)).toEqual([mine.id]);
    expect((await request(app).get(`/api/events/${eventId}`).set(headersFor(locked))).status).toBe(404);
  }, 60_000);

  it('every event route lets them past its guard as before (an event that does not exist: never the role 403)', async () => {
    const missing = X();
    for (const [role, actor] of [['TENANT_ADMIN', org.admin], ['EVENT_ADMIN', eventAdmin]] as const) {
      for (const route of SAFE_FOR_ADMINS) {
        const res = await send(actor, route, missing);
        const roleRefused = res.status === 403 && res.body.message === STANDARD_403.message;
        expect(roleRefused, `${role} ${label(route)}: ${res.status} ${JSON.stringify(res.body)}`).toBe(route.refuses?.includes(role) ?? false);
      }
    }
  }, 180_000);
});
