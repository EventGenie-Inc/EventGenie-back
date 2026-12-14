import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, vi } from 'vitest';
import request from 'supertest';

// ─────────────────────────────────────────
//  VENDOR FIX ROUND, STEPS 4, 6 AND 7: restoring an archived space, and
//  the plan's refusals.
//
//  A tenant admin, an event admin or a member vendor asks (one pending
//  request per space; the admin address emailed); a super admin approves
//  or rejects (the asker emailed), or restores directly. Every restore is
//  held to the plan exactly as creating a space is (assertVendorSpace*:
//  marketplace, then maxVendorSpaces, 403 VENDOR_SPACE_LIMIT_REACHED in the
//  shared wording) under the organisation's vendor-space lock. Only the
//  super admin's decisions are audit-logged, once each. No vendor refusal
//  names a plan other than the organisation's own (Levy, 2026-12-13).
// ─────────────────────────────────────────

import app from '../../src/app.js';
import { createActor, headersFor, installFirebaseMock, prisma, type Actor } from '../helpers/team.js';
import { saveTierConfigs, writeTierConfig } from '../helpers/tier-config.js';
import { clearSentEmails, sentEmails } from '../helpers/sent-emails.js';
import { vendorRepository } from '../../src/modules/vendor/vendor.repository.js';
import { LAUNCH_CONTACT_EMAIL } from '../../src/modules/subscription-tier-config/tier-refusal-wording.util.js';
import { VENDOR_RESTORE_REQUESTS_PER_HOUR } from '../../src/shared/middleware/rate-limit.middleware.js';
import { createSpace, createVendor, createVendorOrg, deleteVendorOrgs, OTHER_PLAN_NAMES, type VendorOrg } from './helpers.js';

vi.setConfig({ testTimeout: 60_000 });

const tenantIds: string[] = [];
const extraUserIds: string[] = [];
let superAdmin: Actor;
let restoreTiers: () => Promise<void> = async () => undefined;

const LIMIT = 2;
const plan = (values: { vendorMarketplace?: boolean; maxVendorSpaces?: number | null } = {}) =>
  writeTierConfig('ELEVATE', { vendorMarketplace: true, maxVendorSpaces: LIMIT, ...values });

beforeAll(async () => {
  restoreTiers = await saveTierConfigs(['ELEVATE']);
  superAdmin = await createActor('SUPER_ADMIN', null);
  extraUserIds.push(superAdmin.id);
}, 60_000);

beforeEach(async () => {
  installFirebaseMock();
  clearSentEmails();
  await plan();
});

afterEach(() => vi.unstubAllEnvs());

afterAll(async () => {
  await deleteVendorOrgs(tenantIds.splice(0), extraUserIds);
  await restoreTiers();
}, 120_000);

// The exact words, as the shared wording builds them (payments on).
const TENANT_LIMIT_MESSAGE = `The Elevate plan allows a maximum of ${LIMIT} active vendor space(s). Archive another space or upgrade your plan to restore this one.`;
const ADMIN_LIMIT_MESSAGE = `This organisation's Elevate plan allows a maximum of ${LIMIT} active vendor space(s). Archive another of its spaces, then restore this one.`;
const CREATE_LIMIT_MESSAGE = `The Elevate plan allows a maximum of ${LIMIT} active vendor space(s). Archive an existing space or upgrade your plan to add another.`;

const expectNoOtherPlan = (message: string) => expect(message.replace(/\bElevate plan\b/, '')).not.toMatch(OTHER_PLAN_NAMES);

// An organisation with `active` active spaces and one archived space.
const orgWith = async (active: number) => {
  const org = await createVendorOrg(tenantIds);
  for (let i = 0; i < active; i++) await createSpace(org.tenantId, org.admin.id);
  const archived = await createSpace(org.tenantId, org.admin.id, { isArchived: true });
  return { org, archived };
};

const askToRestore = (actor: Actor, spaceId: string, body: Record<string, unknown> = {}) =>
  request(app).post(`/api/vendors/${spaceId}/restore-request`).set(headersFor(actor)).send(body);

const auditFor = (tenantId: string) => prisma.adminAuditEntry.findMany({ where: { tenantId } });

// ─────────────────────────────────────────
//  Asking
// ─────────────────────────────────────────

describe('asking to restore', () => {
  it('creates one pending request, emails the admin address once, and returns the pending one when asked again', async () => {
    const { org, archived } = await orgWith(0);

    const first = await askToRestore(org.admin, archived.id, { message: 'We are back in business.' });
    expect(first.status).toBe(201);
    expect(first.body.data).toMatchObject({ status: 'PENDING', vendorSpaceId: archived.id, requestMessage: 'We are back in business.', adminNotified: true });
    const emails = sentEmails();
    expect(emails).toHaveLength(1);
    expect(emails[0]).toMatchObject({ to: LAUNCH_CONTACT_EMAIL, replyTo: org.admin.email });
    expect(emails[0]!.html).toContain('/admin/vendor-restore-requests');

    const again = await askToRestore(org.admin, archived.id);
    expect(again.status).toBe(200);
    expect(again.body.data.id).toBe(first.body.data.id);
    expect(sentEmails()).toHaveLength(1);
    expect(await prisma.vendorRestoreRequest.count({ where: { vendorSpaceId: archived.id } })).toBe(1);
  });

  it('refuses a space that is not archived (409 VENDOR_SPACE_NOT_ARCHIVED)', async () => {
    const { org } = await orgWith(0);
    const active = await createSpace(org.tenantId, org.admin.id);
    const res = await askToRestore(org.admin, active.id);
    expect(res.status).toBe(409);
    expect(res.body.code).toBe('VENDOR_SPACE_NOT_ARCHIVED');
  });

  it("lets a member vendor ask, and 404s a vendor of the organisation who isn't a member", async () => {
    const { org, archived } = await orgWith(0);
    const member = await createVendor(org.tenantId, [archived.id], org.admin.id);
    const outsider = await createVendor(org.tenantId, [], org.admin.id);

    expect((await askToRestore(outsider, archived.id)).status).toBe(404);
    expect((await request(app).get(`/api/vendors/${archived.id}/restore-eligibility`).set(headersFor(outsider))).status).toBe(404);
    expect(await prisma.vendorRestoreRequest.count({ where: { vendorSpaceId: archived.id } })).toBe(0);

    expect((await askToRestore(member, archived.id)).status).toBe(201);
  });

  it("404s another organisation's space", async () => {
    const { archived } = await orgWith(0);
    const { org: other } = await orgWith(0);
    expect((await askToRestore(other.admin, archived.id)).status).toBe(404);
    expect((await request(app).get(`/api/vendors/${archived.id}/restore-eligibility`).set(headersFor(other.admin))).status).toBe(404);
  });

  it('refuses at the limit: eligibility says why (200), the request is 403 VENDOR_SPACE_LIMIT_REACHED with the same words', async () => {
    const { org, archived } = await orgWith(LIMIT);

    const eligibility = await request(app).get(`/api/vendors/${archived.id}/restore-eligibility`).set(headersFor(org.admin));
    expect(eligibility.status).toBe(200);
    expect(eligibility.body.data).toMatchObject({ canRestore: false, activeVendorSpaces: LIMIT, maximumVendorSpaces: LIMIT, message: TENANT_LIMIT_MESSAGE });

    const res = await askToRestore(org.admin, archived.id);
    expect(res.status).toBe(403);
    expect(res.body).toMatchObject({ code: 'VENDOR_SPACE_LIMIT_REACHED', message: TENANT_LIMIT_MESSAGE });
    expectNoOtherPlan(res.body.message);
    expect(await prisma.vendorRestoreRequest.count({ where: { vendorSpaceId: archived.id } })).toBe(0);
    expect(sentEmails()).toHaveLength(0);
  });

  it("cancels: a vendor can't cancel someone else's request; the tenant admin can", async () => {
    const { org, archived } = await orgWith(0);
    const vendor = await createVendor(org.tenantId, [archived.id], org.admin.id);
    const asked = await askToRestore(org.admin, archived.id);

    expect((await request(app).post(`/api/vendors/${archived.id}/cancel-restore-request`).set(headersFor(vendor))).status).toBe(404);
    const cancelled = await request(app).post(`/api/vendors/${archived.id}/cancel-restore-request`).set(headersFor(org.admin));
    expect(cancelled.status).toBe(200);
    expect((await prisma.vendorRestoreRequest.findUniqueOrThrow({ where: { id: asked.body.data.id } })).status).toBe('CANCELLED');
  });

  it("keeps the tenant's requests, cancellations and refusals out of the audit log", async () => {
    const { org, archived } = await orgWith(0);
    await askToRestore(org.admin, archived.id);
    await request(app).post(`/api/vendors/${archived.id}/cancel-restore-request`).set(headersFor(org.admin));
    await plan({ maxVendorSpaces: 0 });
    expect((await askToRestore(org.admin, archived.id)).status).toBe(403);
    expect(await auditFor(org.tenantId)).toEqual([]);
  });

  it(`allows ${VENDOR_RESTORE_REQUESTS_PER_HOUR} requests an hour per person, then 429`, async () => {
    const { org } = await orgWith(0);
    const active = await createSpace(org.tenantId, org.admin.id);
    for (let i = 0; i < VENDOR_RESTORE_REQUESTS_PER_HOUR; i++) expect((await askToRestore(org.admin, active.id)).status).toBe(409);
    expect((await askToRestore(org.admin, active.id)).status).toBe(429);
  });
});

// ─────────────────────────────────────────
//  Deciding (super admin)
// ─────────────────────────────────────────

describe("the super admin's decision", () => {
  const approve = (requestId: string, body: Record<string, unknown> = {}) =>
    request(app).post(`/api/admin/vendor-restore-requests/${requestId}/approve`).set(headersFor(superAdmin)).send(body);

  it('approves: the space restored with archivedAt cleared and isActive left as it was, one audit entry, the asker emailed', async () => {
    const { org, archived } = await orgWith(0);
    await prisma.vendorSpace.update({ where: { id: archived.id }, data: { isActive: false } });
    const vendor = await createVendor(org.tenantId, [archived.id], org.admin.id);
    const asked = await askToRestore(vendor, archived.id);
    clearSentEmails();

    const res = await approve(asked.body.data.id, { note: 'Welcome back.' });
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ status: 'APPROVED', requesterNotified: true });
    expect(await prisma.vendorSpace.findUniqueOrThrow({ where: { id: archived.id } })).toMatchObject({ isArchived: false, archivedAt: null, isActive: false });
    const audit = await auditFor(org.tenantId);
    expect(audit.map((a) => a.action)).toEqual(['VENDOR_RESTORE_REQUEST_APPROVED']);
    expect(sentEmails().map((e) => e.to)).toEqual([vendor.email]);
  });

  it("refuses to approve at the organisation's limit, worded for the organisation; nothing changes", async () => {
    const { org, archived } = await orgWith(LIMIT - 1);
    const asked = await askToRestore(org.admin, archived.id);
    await createSpace(org.tenantId, org.admin.id); // the organisation filled its last place meanwhile

    const res = await approve(asked.body.data.id);
    expect(res.status).toBe(403);
    expect(res.body).toMatchObject({ code: 'VENDOR_SPACE_LIMIT_REACHED', message: ADMIN_LIMIT_MESSAGE });
    expectNoOtherPlan(res.body.message);
    expect((await prisma.vendorSpace.findUniqueOrThrow({ where: { id: archived.id } })).isArchived).toBe(true);
    expect((await prisma.vendorRestoreRequest.findUniqueOrThrow({ where: { id: asked.body.data.id } })).status).toBe('PENDING');
    expect(await auditFor(org.tenantId)).toEqual([]);
  });

  it('waits for the vendor-space lock, then counts the space created under it', async () => {
    const { org, archived } = await orgWith(LIMIT - 1);
    const asked = await askToRestore(org.admin, archived.id);

    let release!: () => void;
    const released = new Promise<void>((resolve) => (release = resolve));
    let locked!: () => void;
    const isLocked = new Promise<void>((resolve) => (locked = resolve));
    // Holds the organisation's lock, creating its last space inside it.
    const holder = vendorRepository.withTransaction(async (tx) => {
      await vendorRepository.lockVendorSpaces(tx, org.tenantId);
      await tx.vendorSpace.create({
        data: { tenantId: org.tenantId, name: 'Held', email: 'held@test.invalid', latitude: 0, longitude: 0, createdBy: org.admin.id, updatedBy: org.admin.id },
      });
      locked();
      await released;
    });
    await isLocked;

    let settled = false;
    const approval = approve(asked.body.data.id).then((res) => ((settled = true), res));
    await new Promise((resolve) => setTimeout(resolve, 1500));
    expect(settled).toBe(false);
    release();
    await holder;

    const res = await approval;
    expect(res.status).toBe(403);
    expect(res.body.code).toBe('VENDOR_SPACE_LIMIT_REACHED');
    expect((await prisma.vendorSpace.findUniqueOrThrow({ where: { id: archived.id } })).isArchived).toBe(true);
  });

  it('rejects with a reason only: one audit entry, the asker emailed the reason', async () => {
    const { org, archived } = await orgWith(0);
    const asked = await askToRestore(org.admin, archived.id);
    clearSentEmails();
    const path = `/api/admin/vendor-restore-requests/${asked.body.data.id}/reject`;

    const noReason = await request(app).post(path).set(headersFor(superAdmin)).send({});
    expect(noReason.status).toBe(422);
    expect(noReason.body.code).toBe('VENDOR_RESTORE_REQUEST_INVALID');

    const res = await request(app).post(path).set(headersFor(superAdmin)).send({ reason: 'Duplicate listing.' });
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ status: 'REJECTED', rejectionReason: 'Duplicate listing.', requesterNotified: true });
    expect((await auditFor(org.tenantId)).map((a) => a.action)).toEqual(['VENDOR_RESTORE_REQUEST_REJECTED']);
    expect(sentEmails()).toHaveLength(1);
    expect(sentEmails()[0]).toMatchObject({ to: org.admin.email });
    expect(sentEmails()[0]!.text).toContain('Duplicate listing.');

    expect((await approve(asked.body.data.id)).status).toBe(409);
  });

  it('restores directly, held to the same limit; a pending request is approved with it', async () => {
    const { org, archived } = await orgWith(LIMIT);
    const path = `/api/admin/vendors/${archived.id}/reactivate`;

    const refused = await request(app).post(path).set(headersFor(superAdmin));
    expect(refused.status).toBe(403);
    expect(refused.body).toMatchObject({ code: 'VENDOR_SPACE_LIMIT_REACHED', message: ADMIN_LIMIT_MESSAGE });
    expect((await prisma.vendorSpace.findUniqueOrThrow({ where: { id: archived.id } })).isArchived).toBe(true);

    await plan({ maxVendorSpaces: null });
    const asked = await askToRestore(org.admin, archived.id);
    const res = await request(app).post(path).set(headersFor(superAdmin));
    expect(res.status).toBe(200);
    expect((await prisma.vendorSpace.findUniqueOrThrow({ where: { id: archived.id } })).isArchived).toBe(false);
    expect((await prisma.vendorRestoreRequest.findUniqueOrThrow({ where: { id: asked.body.data.id } })).status).toBe('APPROVED');
    expect((await auditFor(org.tenantId)).map((a) => a.action)).toEqual(['VENDOR_SPACE_RESTORED']);
  });
});

// ─────────────────────────────────────────
//  No vendor refusal names a plan to buy
// ─────────────────────────────────────────

describe("the plan's refusals name no plan but the organisation's own", () => {
  it('creating a space at the limit: 403 VENDOR_SPACE_LIMIT_REACHED, the shared wording', async () => {
    const { org } = await orgWith(LIMIT);
    const res = await request(app)
      .post('/api/vendors')
      .set(headersFor(org.admin))
      .send({ name: 'One more', email: 'more@test.invalid', latitude: -33.9, longitude: 18.4 });
    expect(res.status).toBe(403);
    expect(res.body).toMatchObject({ code: 'VENDOR_SPACE_LIMIT_REACHED', message: CREATE_LIMIT_MESSAGE });
    expectNoOtherPlan(res.body.message);
  });

  it('a plan without the marketplace: creating, restoring and searching each say so without naming another plan', async () => {
    const { org, archived } = await orgWith(0);
    await plan({ vendorMarketplace: false });

    const create = await request(app).post('/api/vendors').set(headersFor(org.admin)).send({ name: 'X', email: 'x@test.invalid', latitude: 0, longitude: 0 });
    const restore = await askToRestore(org.admin, archived.id);
    const browse = await request(app).get('/api/vendors/browse').set(headersFor(org.admin));
    for (const [res, toDoWhat] of [[create, 'add a vendor space'], [restore, 'restore a vendor space'], [browse, 'search for vendors']] as const) {
      expect(res.status).toBe(403);
      expect(res.body.message).toBe(`The Elevate plan doesn't include the vendor marketplace. Upgrade your plan to ${toDoWhat}.`);
      expectNoOtherPlan(res.body.message);
    }
  });

  it('with payments off: the free-trial wording, naming no plan at all', async () => {
    const { org, archived } = await orgWith(LIMIT);
    vi.stubEnv('FEATURES_DISABLED', 'payments');
    const res = await askToRestore(org.admin, archived.id);
    expect(res.status).toBe(403);
    expect(res.body.code).toBe('VENDOR_SPACE_LIMIT_REACHED');
    expect(res.body.message).toContain('during your free trial');
    expect(res.body.message).not.toMatch(OTHER_PLAN_NAMES);
    expect(res.body.message).not.toMatch(/\bElevate\b/);
  });
});
