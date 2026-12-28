import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
import { assign, createActor, installFirebaseMock, type Actor } from '../helpers/team.js';
import { createCalendarEvent, createOrganisation } from '../event-calendar/helpers.js';
import { activityBudgetRepository } from '../../src/modules/activity/activity-budget.repository.js';
import { cleanUp, createVendor, del, get, makeActivity, post, prisma, put, usePlans } from './helpers.js';

// ─────────────────────────────────────────
//  EG-84, Round 4b: GET /api/tenants/me's money flags, for every role, from
//  the rules the money routes themselves ask.
// ─────────────────────────────────────────

const tenantIds: string[] = [];
let restoreTiers: () => Promise<void>;
let tenantId: string;
let admin: Actor;

beforeAll(async () => {
  installFirebaseMock();
  restoreTiers = await usePlans();
  ({ tenantId, admin } = await createOrganisation(tenantIds));
}, 60_000);

afterAll(async () => {
  await cleanUp(tenantIds);
  await restoreTiers();
}, 60_000);

beforeEach(() => {
  vi.restoreAllMocks();
  installFirebaseMock();
});

const flags = async (actor: Actor) => {
  const res = await get(actor, '/api/tenants/me');
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return res.body.data.money;
};
const NONE = { canSeeAny: false, canManageCategories: false };
const SEES = { canSeeAny: true, canManageCategories: false };
const ALL = { canSeeAny: true, canManageCategories: true };

describe('the money flags', () => {
  it('a tenant admin has both', async () => {
    expect(await flags(admin)).toEqual(ALL);
  });

  it('a vendor admin sees money while they have a vendor, and never manages categories', async () => {
    const { space, vendorAdmin } = await createVendor(tenantId, admin.id);
    expect(await flags(vendorAdmin)).toEqual(SEES);
    await prisma.vendorSpace.update({ where: { id: space.id }, data: { isArchived: true } });
    expect(await flags(vendorAdmin)).toEqual(NONE);
    expect(await flags(await createActor('EVENT_VENDOR', tenantId))).toEqual(NONE);
  });

  it('an event admin sees money with a grant that counts, from the next read until it is taken back', async () => {
    const eventAdmin = await createActor('EVENT_ADMIN', tenantId);
    // Making and managing activities isn't enough.
    const id = await makeActivity(eventAdmin);
    expect(await flags(eventAdmin)).toEqual(NONE);
    const grant = `/api/activities/${id}/money-access/${eventAdmin.id}`;
    expect((await put(admin, grant)).status).toBe(200);
    expect(await flags(eventAdmin)).toEqual(SEES);
    expect(await flags(await createActor('EVENT_ADMIN', tenantId))).toEqual(NONE);
    expect((await del(admin, grant)).status).toBe(200);
    expect(await flags(eventAdmin)).toEqual(NONE);
  });

  it("a grant counts only on a live activity they still reach", async () => {
    const eventAdmin = await createActor('EVENT_ADMIN', tenantId);
    const [linked, other] = [await createCalendarEvent(tenantId, admin.id, [{ date: '2027-03-10' }]), await createCalendarEvent(tenantId, admin.id, [{ date: '2027-03-11' }])];
    const id = await makeActivity(admin, { linkedEventId: linked.id });
    expect((await put(admin, `/api/activities/${id}/money-access/${eventAdmin.id}`)).status).toBe(200);
    expect(await flags(eventAdmin)).toEqual(SEES);
    await del(admin, `/api/activities/${id}`);
    expect(await flags(eventAdmin)).toEqual(NONE);
    await post(admin, `/api/activities/${id}/restore`);
    expect(await flags(eventAdmin)).toEqual(SEES);
    // Held to another event, the grant still stored.
    await assign(tenantId, eventAdmin.id, other.id, admin.id);
    expect(await flags(eventAdmin)).toEqual(NONE);
    expect(await prisma.activityMoneyAccess.count({ where: { activityId: id } })).toBe(1);
  });

  it('a super admin has neither', async () => {
    expect(await flags(await createActor('SUPER_ADMIN', tenantId))).toEqual(NONE);
  });

  it('asks one query however many activities there are, and none but for an event admin', async () => {
    const eventAdmin = await createActor('EVENT_ADMIN', tenantId);
    for (let i = 0; i < 3; i++) await put(admin, `/api/activities/${await makeActivity(eventAdmin)}/money-access/${eventAdmin.id}`);
    const asked = vi.spyOn(activityBudgetRepository, 'hasMoneyActivity');
    expect(await flags(eventAdmin)).toEqual(SEES);
    expect(asked).toHaveBeenCalledTimes(1);
    expect(await flags(admin)).toEqual(ALL);
    expect(asked).toHaveBeenCalledTimes(1);
  });

  it('are false, never a refusal, without the plan or with the calendar switched off', async () => {
    const org = await createOrganisation(tenantIds, 'FREE');
    const { vendorAdmin } = await createVendor(org.tenantId, org.admin.id);
    const eventAdmin = await createActor('EVENT_ADMIN', org.tenantId);
    for (const actor of [org.admin, vendorAdmin, eventAdmin]) expect(await flags(actor)).toEqual(NONE);
    vi.stubEnv('FEATURES_DISABLED', 'eventCalendar');
    try {
      expect(await flags(admin)).toEqual(NONE);
    } finally {
      vi.unstubAllEnvs();
    }
  });
});
