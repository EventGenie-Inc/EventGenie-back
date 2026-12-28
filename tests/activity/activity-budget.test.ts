import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import { createActor, installFirebaseMock, type Actor } from '../helpers/team.js';
import { createOrganisation } from '../event-calendar/helpers.js';
import { addEntry, cleanUp, createVendor, del, get, history, makeActivity, post, prisma, put, usePlans, whileHolding } from './helpers.js';

// ─────────────────────────────────────────
//  EG-84, Round 4: A BUDGET, its entries, how they add up, and the
//  organisation's categories.
// ─────────────────────────────────────────

const tenantIds: string[] = [];
let restoreTiers: () => Promise<void>;
let admin: Actor;
let outsider: Actor;
let vendorAdmin: Actor;
let spaceId: string;
let otherSpaceId: string;
let foreignSpaceId: string;

beforeAll(async () => {
  installFirebaseMock();
  restoreTiers = await usePlans();
  const org = await createOrganisation(tenantIds);
  const other = await createOrganisation(tenantIds);
  [admin, outsider] = [org.admin, other.admin];
  const vendor = await createVendor(org.tenantId, admin.id, 'Sound Co');
  [spaceId, vendorAdmin] = [vendor.space.id, vendor.vendorAdmin];
  otherSpaceId = (await createVendor(org.tenantId, admin.id, 'Light Co')).space.id;
  foreignSpaceId = (await createVendor(other.tenantId, outsider.id, 'Foreign Co')).space.id;
}, 120_000);

afterAll(async () => {
  await cleanUp(tenantIds);
  await restoreTiers();
}, 120_000);

beforeEach(() => installFirebaseMock());

const budgetPath = (id: string) => `/api/activities/${id}/budget`;
const budgetOf = async (id: string, actor = admin) => {
  const res = await get(actor, budgetPath(id));
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return res.body.data;
};
const amounts = (planned: number, paid: number) => ({ planned, paid, total: planned + paid });

describe('the planned total', () => {
  it('is none, then set, changed and taken away, each recorded once', async () => {
    const id = await makeActivity(admin);
    expect(await budgetOf(id)).toMatchObject({ activityId: id, currency: 'ZAR', plannedTotal: null, againstPlannedTotal: null, entries: [], byCategory: [] });
    for (const plannedTotal of [500_000, 500_000, 0, null]) {
      const res = await put(admin, budgetPath(id), { plannedTotal });
      expect(res.status).toBe(200);
      expect(res.body.data.plannedTotal).toBe(plannedTotal);
    }
    const entries = (await history(id)).filter((h) => h.action === 'BUDGET_SET');
    expect(entries.map((h) => [h.before, h.after, h.money, h.actorUserId])).toEqual([
      [{ plannedTotal: null }, { plannedTotal: 500_000 }, true, admin.id],
      [{ plannedTotal: 500_000 }, { plannedTotal: 0 }, true, admin.id],
      [{ plannedTotal: 0 }, { plannedTotal: null }, true, admin.id],
    ]);
  });

  it('refuses anything but whole cents, zero or more', async () => {
    const id = await makeActivity(admin);
    for (const plannedTotal of [-1, 10.5, '100', 2_000_000_001, undefined, true]) {
      const res = await put(admin, budgetPath(id), { plannedTotal });
      expect([res.status, res.body.code], String(plannedTotal)).toEqual([422, 'ACTIVITY_INVALID']);
    }
    expect((await budgetOf(id)).plannedTotal).toBeNull();
  });
});

describe('entries', () => {
  it('are added, read, changed, deleted and restored, and the history says so', async () => {
    const id = await makeActivity(admin);
    const added = await post(admin, `${budgetPath(id)}/entries`, {
      direction: 'OUT', status: 'PLANNED', categoryId: 'money-decor', description: '  Flowers ', amount: 115_000, vat: 15_000, date: '2027-03-01', counterparty: { vendorSpaceId: spaceId },
    });
    expect(added.status, JSON.stringify(added.body)).toBe(201);
    const { entry } = added.body.data;
    expect(entry).toMatchObject({
      direction: 'OUT', status: 'PLANNED', category: { id: 'money-decor', name: 'Décor' }, description: 'Flowers', amount: 115_000, vat: 15_000, date: '2027-03-01',
      counterparty: { vendorSpaceId: spaceId, name: 'Sound Co' }, createdBy: { userId: admin.id, name: admin.username }, proofs: [],
    });
    expect((await budgetOf(id)).entries).toEqual([entry]);

    const path = `${budgetPath(id)}/entries/${entry.id}`;
    const changed = await put(admin, path, { status: 'PAID', counterparty: { name: 'Thandi' }, vat: null });
    expect(changed.status).toBe(200);
    // What wasn't sent stays.
    expect(changed.body.data.entry).toMatchObject({ status: 'PAID', vat: null, counterparty: { vendorSpaceId: null, name: 'Thandi' }, amount: 115_000, description: 'Flowers', date: '2027-03-01' });
    // The same again changes and records nothing.
    expect((await put(admin, path, { status: 'PAID' })).body.data.entry.updatedAt).toBe(changed.body.data.entry.updatedAt);

    const deleted = await del(admin, path);
    expect(deleted.body.data).toMatchObject({ entry: null, budget: { entries: [], totals: { out: amounts(0, 0) } } });
    expect((await prisma.activityBudgetEntry.findUniqueOrThrow({ where: { id: entry.id } })).isArchived).toBe(true);
    for (const res of [await put(admin, path, { amount: 5 }), await del(admin, path)]) expect(res.status).toBe(404);
    expect((await post(admin, `${path}/restore`)).body.data.budget.totals.out).toEqual(amounts(0, 115_000));

    const recorded = (await history(id)).slice(1);
    expect(recorded.map((h) => h.action)).toEqual(['BUDGET_ENTRY_ADDED', 'BUDGET_ENTRY_UPDATED', 'BUDGET_ENTRY_DELETED', 'BUDGET_ENTRY_RESTORED']);
    // Every one is marked as holding money; the activity's own aren't.
    expect(recorded.every((h) => h.money)).toBe(true);
    expect((await history(id))[0]).toMatchObject({ action: 'CREATED', money: false });
    expect(recorded[1]).toMatchObject({ before: { entryId: entry.id, status: 'PLANNED', vatCents: 15_000 }, after: { status: 'PAID', vatCents: null } });
  });

  it('refuses what is missing or wrong, and stores nothing', async () => {
    const id = await makeActivity(admin);
    const good = { direction: 'OUT', status: 'PAID', categoryId: 'money-venue', description: 'Hall', amount: 1000, date: '2027-03-10' };
    const bad: object[] = [
      ...Object.keys(good).map((key) => ({ ...good, [key]: undefined })),
      { ...good, direction: 'SIDEWAYS' }, { ...good, status: 'DONE' }, { ...good, description: '  ' }, { ...good, description: 'x'.repeat(301) },
      { ...good, amount: 0 }, { ...good, amount: -5 }, { ...good, amount: 10.5 }, { ...good, amount: '1000' }, { ...good, amount: 2_000_000_001 },
      { ...good, vat: 1001 }, { ...good, vat: -1 }, { ...good, date: '2027-02-30' }, { ...good, date: '10/03/2027' }, { ...good, counterparty: 'Thandi' },
    ];
    for (const body of bad) {
      const res = await post(admin, `${budgetPath(id)}/entries`, body);
      expect([res.status, res.body.code], JSON.stringify(body)).toEqual([422, 'ACTIVITY_INVALID']);
    }
    expect(await prisma.activityBudgetEntry.count({ where: { activityId: id } })).toBe(0);
    // On a change too, against what the entry already has.
    const entryId = await addEntry(admin, id, { amount: 1000, vat: 900 });
    expect((await put(admin, `${budgetPath(id)}/entries/${entryId}`, { amount: 899 })).status).toBe(422);
  });

  it("names only the organisation's vendors, and a vendor admin only their own", async () => {
    const id = await makeActivity(vendorAdmin, { vendorSpaceId: spaceId });
    const entry = { direction: 'OUT', status: 'PAID', categoryId: 'money-venue', description: 'Hall', amount: 1000, date: '2027-03-10' };
    const status = async (actor: Actor, vendorSpaceId: string) => (await post(actor, `${budgetPath(id)}/entries`, { ...entry, counterparty: { vendorSpaceId } })).status;
    expect([await status(admin, foreignSpaceId), await status(admin, otherSpaceId), await status(vendorAdmin, spaceId), await status(vendorAdmin, otherSpaceId)]).toEqual([404, 201, 201, 404]);
    // The options are exactly those.
    const offered = async (actor: Actor) => ((await budgetOf(id, actor)).options.vendors as { name: string }[]).map((v) => v.name);
    expect([await offered(admin), await offered(vendorAdmin)]).toEqual([['Light Co', 'Sound Co'], ['Sound Co']]);
    // One the admin chose stays when the vendor admin changes something else.
    const byAdmin = (await budgetOf(id)).entries.find((e: { counterparty: { name: string } }) => e.counterparty.name === 'Light Co');
    const kept = await put(vendorAdmin, `${budgetPath(id)}/entries/${byAdmin.id}`, { amount: 2000 });
    expect(kept.body.data.entry).toMatchObject({ amount: 2000, counterparty: { vendorSpaceId: otherSpaceId, name: 'Light Co' } });
  });

  it('are for a to-do of the same activity, when they name one', async () => {
    const [id, elsewhere] = [await makeActivity(admin), await makeActivity(admin)];
    const addTodo = async (activityId: string, title: string) => {
      const res = await post(admin, `/api/activities/${activityId}/todos`, { title });
      return (res.body.data.todos as { id: string; title: string }[]).find((t) => t.title === title)!.id;
    };
    const [book, pay, theirs] = [await addTodo(id, 'Book the hall'), await addTodo(id, 'Pay the band'), await addTodo(elsewhere, 'Elsewhere')];
    const body = { direction: 'OUT', status: 'PAID', categoryId: 'money-venue', description: 'Hall', amount: 1000, date: '2027-03-10' };
    const added = await post(admin, `${budgetPath(id)}/entries`, { ...body, todoId: book });
    expect(added.status, JSON.stringify(added.body)).toBe(201);
    expect(added.body.data.entry.todo).toEqual({ id: book, title: 'Book the hall' });
    expect(added.body.data.budget.options.todos).toEqual([{ id: book, title: 'Book the hall' }, { id: pay, title: 'Pay the band' }]);
    const path = `${budgetPath(id)}/entries/${added.body.data.entry.id}`;

    // Another activity's, or none at all: refused, and nothing changes.
    for (const todoId of [theirs, 'none']) {
      for (const res of [await post(admin, `${budgetPath(id)}/entries`, { ...body, todoId }), await put(admin, path, { todoId })]) {
        expect([res.status, res.body.code]).toEqual([404, 'ACTIVITY_TODO_NOT_FOUND']);
      }
    }
    expect((await put(admin, path, { todoId: 5 })).status).toBe(422);
    expect((await budgetOf(id)).entries.map((e: { todo: unknown }) => e.todo)).toEqual([{ id: book, title: 'Book the hall' }]);

    // Deleted: shown as none and not offered, but kept through a change, so
    // it is back with the to-do.
    await del(admin, `/api/activities/${id}/todos/${book}`);
    const changed = await put(admin, path, { amount: 2000 });
    expect(changed.body.data.entry).toMatchObject({ amount: 2000, todo: null });
    expect(changed.body.data.budget.options.todos).toEqual([{ id: pay, title: 'Pay the band' }]);
    expect((await post(admin, `${budgetPath(id)}/entries`, { ...body, todoId: book })).status).toBe(404);
    await post(admin, `/api/activities/${id}/todos/${book}/restore`);
    expect((await budgetOf(id)).entries[0].todo).toEqual({ id: book, title: 'Book the hall' });

    expect((await put(admin, path, { todoId: pay })).body.data.entry.todo).toEqual({ id: pay, title: 'Pay the band' });
    expect((await put(admin, path, { todoId: null })).body.data.entry.todo).toBeNull();
    const recorded = (await history(id)).filter((h) => h.action === 'BUDGET_ENTRY_UPDATED');
    expect(recorded.map((h) => (h.after as { todoId: string | null }).todoId)).toEqual([book, pay, null]);
  });

  it("isn't reached through another activity", async () => {
    const [id, elsewhere] = [await makeActivity(admin), await makeActivity(admin)];
    const entryId = await addEntry(admin, id);
    const path = `${budgetPath(elsewhere)}/entries/${entryId}`;
    for (const res of [await put(admin, path, { amount: 5 }), await del(admin, path), await post(admin, `${path}/restore`), await post(admin, `${path}/proofs/signature`)]) {
      expect(res.status).toBe(404);
    }
    expect((await budgetOf(id)).entries[0].amount).toBe(1000);
  });

  it("wait for the activity's row, and leave the activity itself untouched", async () => {
    const id = await makeActivity(admin);
    const before = await prisma.activity.findUniqueOrThrow({ where: { id } });
    const { early, result } = await whileHolding(
      'Activity', id,
      () => post(admin, `${budgetPath(id)}/entries`, { direction: 'IN', status: 'PAID', categoryId: 'money-deposits', description: 'Deposit', amount: 5, date: '2027-03-10' }),
      async () => (await prisma.activityBudgetEntry.count({ where: { activityId: id } })) > 0
    );
    expect([early, result.status]).toEqual([false, 201]);
    await put(admin, budgetPath(id), { plannedTotal: 9 });
    // updatedAt is shown to members, who must not learn of it.
    expect(await prisma.activity.findUniqueOrThrow({ where: { id } })).toEqual(before);
  });
});

describe('how it adds up', () => {
  it('planned and paid, in and out, the balance, against the planned total, and per category', async () => {
    const id = await makeActivity(admin);
    await put(admin, budgetPath(id), { plannedTotal: 100_000 });
    const entries: [string, string, string, number][] = [
      ['OUT', 'PAID', 'money-venue', 30_000],
      ['OUT', 'PLANNED', 'money-venue', 20_000],
      ['OUT', 'PAID', 'money-catering', 7_000],
      // A refund: money in, under a category for money out.
      ['IN', 'PAID', 'money-catering', 2_000],
      ['IN', 'PAID', 'money-deposits', 50_000],
      ['IN', 'PLANNED', 'money-payments-received', 60_000],
      ['OUT', 'PLANNED', 'money-other', 55_000],
    ];
    for (const [direction, status, categoryId, amount] of entries) await addEntry(admin, id, { direction, status, categoryId, amount });
    const gone = await addEntry(admin, id, { amount: 999_999 });
    await del(admin, `${budgetPath(id)}/entries/${gone}`);

    const budget = await budgetOf(id);
    expect(budget.totals).toEqual({ in: amounts(60_000, 52_000), out: amounts(75_000, 37_000), balance: 15_000, expectedBalance: 0 });
    // More planned and paid than the total allows shows as below zero.
    expect(budget.againstPlannedTotal).toEqual({ paid: 37_000, committed: 112_000, remaining: -12_000 });
    const none = amounts(0, 0);
    expect(budget.byCategory).toEqual([
      { category: { id: 'money-venue', name: 'Venue' }, totals: { in: none, out: amounts(20_000, 30_000), balance: -30_000, expectedBalance: -50_000 } },
      { category: { id: 'money-catering', name: 'Catering' }, totals: { in: amounts(0, 2_000), out: amounts(0, 7_000), balance: -5_000, expectedBalance: -5_000 } },
      { category: { id: 'money-deposits', name: 'Deposits' }, totals: { in: amounts(0, 50_000), out: none, balance: 50_000, expectedBalance: 50_000 } },
      { category: { id: 'money-payments-received', name: 'Payments received' }, totals: { in: amounts(60_000, 0), out: none, balance: 0, expectedBalance: 60_000 } },
      { category: { id: 'money-other', name: 'Other' }, totals: { in: none, out: amounts(55_000, 0), balance: 0, expectedBalance: -55_000 } },
    ]);
    expect((await get(admin, `/api/activities/${id}`)).body.data.budgetSummary).toEqual({ plannedTotal: 100_000, paidOut: 37_000, paidIn: 52_000, balance: 15_000 });
  });
});

describe('categories', () => {
  const list = async (actor = admin) => (await get(actor, '/api/money/categories')).body.data as { canManage: boolean; categories: { id: string; name: string; isBuiltIn: boolean; isArchived: boolean }[] };

  it('start as the built-in ones, which nobody changes', async () => {
    expect((await list(outsider)).categories.map((c) => c.name)).toEqual([
      'Venue', 'Catering', 'Décor', 'Photography', 'Entertainment', 'Staff', 'Transport', 'Equipment', 'Marketing', 'Deposits', 'Payments received', 'Other',
    ]);
    for (const res of [await put(admin, '/api/money/categories/money-venue', { name: 'Hall' }), await del(admin, '/api/money/categories/money-venue')]) {
      expect([res.status, res.body.code]).toEqual([403, 'MONEY_CATEGORY_BUILT_IN']);
    }
  });

  it('are created, renamed, archived and restored, for that organisation only', async () => {
    const created = await post(admin, '/api/money/categories', { name: ' Drone hire ', direction: 'OUT' });
    expect(created.status).toBe(201);
    expect(created.body.data).toMatchObject({ name: 'Drone hire', direction: 'OUT', isBuiltIn: false, isArchived: false });
    const { id } = created.body.data;
    const path = `/api/money/categories/${id}`;
    const activity = await makeActivity(admin);
    const entryId = await addEntry(admin, activity, { categoryId: id });

    // Another organisation neither sees, uses nor changes it.
    expect((await list(outsider)).categories.some((c) => c.id === id)).toBe(false);
    const theirs = await makeActivity(outsider);
    expect((await post(outsider, `${budgetPath(theirs)}/entries`, { direction: 'OUT', status: 'PAID', categoryId: id, description: 'x', amount: 1, date: '2027-03-10' })).status).toBe(404);
    for (const res of [await put(outsider, path, { name: 'Mine' }), await del(outsider, path), await post(outsider, `${path}/restore`)]) expect(res.status).toBe(404);

    // A rename is seen on its entries.
    expect((await put(admin, path, { name: 'Aerial' })).body.data.name).toBe('Aerial');
    expect((await budgetOf(activity)).entries[0].category).toEqual({ id, name: 'Aerial' });

    // Archived: kept by its entry, even through a change, and offered to none.
    expect((await del(admin, path)).body.data.isArchived).toBe(true);
    const kept = await put(admin, `${budgetPath(activity)}/entries/${entryId}`, { amount: 7 });
    expect(kept.body.data.entry).toMatchObject({ amount: 7, category: { name: 'Aerial' } });
    expect(kept.body.data.budget.options.categories.some((c: { id: string }) => c.id === id)).toBe(false);
    expect((await post(admin, `${budgetPath(activity)}/entries`, { direction: 'OUT', status: 'PAID', categoryId: id, description: 'x', amount: 1, date: '2027-03-10' })).status).toBe(404);
    expect((await list()).categories.find((c) => c.id === id)).toMatchObject({ isArchived: true });

    expect((await post(admin, `${path}/restore`)).body.data.isArchived).toBe(false);
    const recorded = await prisma.activityAuditEntry.findMany({ where: { tenantId: admin.tenantId!, activityId: null }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] });
    expect(recorded.map((h) => [h.action, h.money])).toEqual(['CREATED', 'UPDATED', 'ARCHIVED', 'RESTORED'].map((a) => [`MONEY_CATEGORY_${a}`, true]));
  });

  it('have one name each, whatever its case, built-in ones included, and two at once', async () => {
    const make = (name: string) => post(admin, '/api/money/categories', { name });
    expect((await make('VENUE')).body.code).toBe('MONEY_CATEGORY_EXISTS');
    const both = await Promise.all([make('Insurance'), make('insurance')]);
    expect(both.map((r) => r.status).sort()).toEqual([201, 409]);
    expect((await make(' ')).status).toBe(422);
    // An archived one's name is free, and it can't come back over the new one.
    const old = both.find((r) => r.status === 201)!.body.data.id;
    await del(admin, `/api/money/categories/${old}`);
    expect((await make('Insurance')).status).toBe(201);
    expect((await post(admin, `/api/money/categories/${old}/restore`)).body.code).toBe('MONEY_CATEGORY_EXISTS');
    // Another organisation has names of its own.
    expect((await post(outsider, '/api/money/categories', { name: 'Insurance' })).status).toBe(201);
  });

  it('are read by whoever sees some money, and changed by tenant admins alone', async () => {
    const eventAdmin = await createActor('EVENT_ADMIN', admin.tenantId);
    expect((await get(eventAdmin, '/api/money/categories')).status).toBe(403);
    const activity = await makeActivity(eventAdmin);
    await put(admin, `/api/activities/${activity}/money-access/${eventAdmin.id}`);
    await makeActivity(vendorAdmin, { vendorSpaceId: spaceId });
    for (const actor of [eventAdmin, vendorAdmin]) {
      const seen = await list(actor);
      expect(seen.canManage).toBe(false);
      expect(seen.categories.some((c) => c.isArchived)).toBe(false);
      expect((await post(actor, '/api/money/categories', { name: 'Mine' })).status).toBe(403);
    }
  });
});
