import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
import { parse } from 'csv-parse/sync';
import { assign, createActor, installFirebaseMock, type Actor } from '../helpers/team.js';
import { createCalendarEvent, createOrganisation } from '../event-calendar/helpers.js';
import { syncEventActivity } from '../../src/modules/activity/event-activity.sync.js';
import { activityOfEvent, addEntry, cleanUp, createVendor, del, feed, get, makeActivity, post, prisma, put, usePlans } from './helpers.js';

// ─────────────────────────────────────────
//  EG-84, Round 4: WHO SEES MONEY. One organisation with money on an
//  activity of every sort, read by every sort of person: the budget, the
//  detail, the feed, the summary and the export give each exactly theirs,
//  and give nobody else a sign there is any.
// ─────────────────────────────────────────

const tenantIds: string[] = [];
let restoreTiers: () => Promise<void>;
type Name = 'eventMine' | 'eventNotMine' | 'org' | 'vendor' | 'vendorLinked' | 'otherVendor' | 'byGranted' | 'byUngranted';
const NAMES: Name[] = ['eventMine', 'eventNotMine', 'org', 'vendor', 'vendorLinked', 'otherVendor', 'byGranted', 'byUngranted'];
const ids = {} as Record<Name, string>;
// Each activity's one paid entry: a sum of these says exactly which counted.
const amountOf = Object.fromEntries(NAMES.map((n, i) => [n, 2 ** i * 100])) as Record<Name, number>;
const people = {} as Record<'admin' | 'superAdmin' | 'granted' | 'ungranted' | 'vendorAdmin' | 'otherVendorAdmin' | 'member' | 'nobody' | 'outsider' | 'foreignVendorAdmin', Actor>;
let spaceId: string;

beforeAll(async () => {
  installFirebaseMock();
  restoreTiers = await usePlans();
  const org = await createOrganisation(tenantIds);
  const other = await createOrganisation(tenantIds);
  people.admin = org.admin;
  people.outsider = other.admin;
  people.superAdmin = await createActor('SUPER_ADMIN', org.tenantId);
  people.granted = await createActor('EVENT_ADMIN', org.tenantId);
  people.ungranted = await createActor('EVENT_ADMIN', org.tenantId);
  people.member = await createActor('EVENT_VENDOR', org.tenantId);
  people.nobody = await createActor('EVENT_VENDOR', org.tenantId);
  const [vendor, second, foreign] = [await createVendor(org.tenantId, org.admin.id, 'Sound Co'), await createVendor(org.tenantId, org.admin.id, 'Light Co'), await createVendor(other.tenantId, other.admin.id, 'Foreign Co')];
  [people.vendorAdmin, people.otherVendorAdmin, people.foreignVendorAdmin, spaceId] = [vendor.vendorAdmin, second.vendorAdmin, foreign.vendorAdmin, vendor.space.id];

  // Both event admins are held to one event; the granted one made the other.
  const mine = await createCalendarEvent(org.tenantId, people.granted.id, [{ date: '2027-03-10' }], { name: 'Mine' });
  const notMine = await createCalendarEvent(org.tenantId, people.granted.id, [{ date: '2027-03-11' }], { name: 'Not mine' });
  for (const { id } of [mine, notMine]) await prisma.$transaction((tx) => syncEventActivity(tx, id, org.admin.id));
  for (const actor of [people.granted, people.ungranted]) await assign(org.tenantId, actor.id, mine.id, org.admin.id);

  ids.eventMine = (await activityOfEvent(mine.id)).id;
  ids.eventNotMine = (await activityOfEvent(notMine.id)).id;
  ids.org = await makeActivity(people.admin, { title: 'Office party' });
  ids.vendor = await makeActivity(people.vendorAdmin, { title: 'Sound check', vendorSpaceId: spaceId });
  ids.vendorLinked = await makeActivity(people.admin, { title: 'Sound for Mine', vendorSpaceId: spaceId, linkedEventId: mine.id });
  ids.otherVendor = await makeActivity(people.otherVendorAdmin, { title: 'Lights', vendorSpaceId: second.space.id });
  ids.byGranted = await makeActivity(people.granted, { title: 'Site visit' });
  ids.byUngranted = await makeActivity(people.ungranted, { title: 'Tasting' });
  // Each entry is for a to-do, so a to-do that said anything of it would show.
  for (const name of NAMES) {
    const todos = (await post(people.admin, `/api/activities/${ids[name]}/todos`, { title: `Do ${name}` })).body.data.todos;
    await addEntry(people.admin, ids[name], { amount: amountOf[name], description: `Secret ${name}`, todoId: todos[0].id });
  }
  await put(people.admin, `/api/activities/${ids.eventMine}/budget`, { plannedTotal: 777_777 });
  // Members of what they have no other claim to.
  for (const name of ['org', 'eventMine'] as const) await post(people.admin, `/api/activities/${ids[name]}/members`, { userId: people.member.id });
  const orgTodo = await prisma.activityTodo.findFirstOrThrow({ where: { activityId: ids.org } });
  expect((await put(people.admin, `/api/activities/${ids.org}/todos/${orgTodo.id}`, { assigneeUserId: people.member.id })).status).toBe(200);
  await post(people.admin, `/api/activities/${ids.org}/members`, { userId: people.granted.id });

  for (const name of ['eventMine', 'byGranted'] as const) expect((await put(people.admin, `/api/activities/${ids[name]}/money-access/${people.granted.id}`)).status).toBe(200);
  // Grants that count for nothing: not their event, and an activity they only see.
  for (const name of ['eventNotMine', 'org'] as const) await prisma.activityMoneyAccess.create({ data: { activityId: ids[name], userId: people.granted.id, grantedByUserId: people.admin.id } });
}, 120_000);

afterAll(async () => {
  await cleanUp(tenantIds);
  await restoreTiers();
}, 120_000);

beforeEach(() => installFirebaseMock());

const RANGE = 'from=2027-01-01&to=2027-12-31';
const summary = (actor: Actor, query = RANGE) => get(actor, `/api/money/summary?${query}`);
const exported = async (actor: Actor, query = RANGE) => {
  const res = await get(actor, `/api/money/export?${query}`);
  expect(res.status, res.text).toBe(200);
  return { res, rows: parse(res.text, { bom: true, columns: true }) as Record<string, string>[] };
};
const sum = (names: Name[]) => names.reduce((total, n) => total + amountOf[n], 0);

// Everything money could show as (a row id may well end in "vat").
const MONEY = /budget|plannedTotal|paidOut|paidIn|balance|amount|Secret|777777|"vat/i;

const matrix: [string, keyof typeof people, Name[], Name[]][] = [
  // [who, whose money they see, what else they see without its money]
  ['a tenant admin', 'admin', NAMES, []],
  ['a super admin of the organisation', 'superAdmin', NAMES, []],
  ['an event admin given access', 'granted', ['eventMine', 'byGranted'], ['vendorLinked', 'org']],
  ['an event admin without it (and creator)', 'ungranted', [], ['eventMine', 'vendorLinked', 'byUngranted']],
  ['a vendor admin', 'vendorAdmin', ['vendor', 'vendorLinked'], []],
  ["another vendor's admin", 'otherVendorAdmin', ['otherVendor'], []],
  ['a member', 'member', [], ['org', 'eventMine']],
  ['a colleague', 'nobody', [], []],
  ["another organisation's admin", 'outsider', [], []],
  ["another organisation's vendor admin", 'foreignVendorAdmin', [], []],
];

describe.each(matrix)('%s', (_who, key, sees, seesWithout) => {
  it('opens and changes exactly the budgets that are theirs to see', async () => {
    const actor = people[key];
    for (const name of NAMES) {
      const expected = sees.includes(name) ? 200 : seesWithout.includes(name) ? 403 : 404;
      const path = `/api/activities/${ids[name]}/budget`;
      const read = await get(actor, path);
      expect(read.status, name).toBe(expected);
      if (expected === 200) {
        expect(read.body.data.totals.out.paid, name).toBe(amountOf[name]);
        expect((await put(actor, path, { plannedTotal: read.body.data.plannedTotal })).status).toBe(200);
        continue;
      }
      const entry = await prisma.activityBudgetEntry.findFirstOrThrow({ where: { activityId: ids[name] } });
      const refusals = [
        read,
        await put(actor, path, { plannedTotal: 1 }),
        await post(actor, `${path}/entries`, { direction: 'OUT', status: 'PAID', categoryId: 'money-venue', description: 'x', amount: 1, date: '2027-03-10' }),
        await put(actor, `${path}/entries/${entry.id}`, { amount: 1 }),
        await del(actor, `${path}/entries/${entry.id}`),
        await post(actor, `${path}/entries/${entry.id}/restore`),
        // One that isn't there answers the same, so nothing can be learned by asking.
        await put(actor, `${path}/entries/none`, { amount: 1 }),
      ];
      for (const res of refusals) expect([res.status, res.body], name).toEqual([expected, read.body]);
      if (expected === 403) expect(read.body.code).toBe('ACTIVITY_MONEY_NOT_ALLOWED');
    }
    expect(await prisma.activityBudgetEntry.count({ where: { activityId: { in: Object.values(ids) }, isArchived: false } })).toBe(NAMES.length);
  }, 60_000);

  it('the detail has its summary for those alone, and the feed and the to-dos never have money', async () => {
    const actor = people[key];
    for (const name of [...sees, ...seesWithout]) {
      const { data } = (await get(actor, `/api/activities/${ids[name]}`)).body;
      expect(data.permissions.canSeeMoney, name).toBe(sees.includes(name));
      if (sees.includes(name)) {
        expect(data.budgetSummary, name).toEqual({ plannedTotal: name === 'eventMine' ? 777_777 : null, paidOut: amountOf[name], paidIn: 0, balance: -amountOf[name] });
      } else {
        expect(JSON.stringify(data), name).not.toMatch(MONEY);
      }
    }
    const lists = [await feed(actor), await get(actor, '/api/todos/mine'), await get(actor, '/api/todos?scope=managed')];
    expect(lists[1]!.body.data.total).toBe(key === 'member' ? 1 : 0);
    for (const name of [...sees, ...seesWithout]) {
      const todos = await get(actor, `/api/activities/${ids[name]}/todos`);
      expect(todos.body.data, name).toMatchObject({ todos: [{ title: `Do ${name}` }], todoSummary: { open: 1 } });
      lists.push(todos);
    }
    for (const res of lists) {
      expect(res.status).toBe(200);
      expect(JSON.stringify(res.body)).not.toMatch(MONEY);
    }
  });

  it('the summary and the export count exactly those', async () => {
    const actor = people[key];
    const { status, body } = await summary(actor);
    expect(status).toBe(200);
    expect(body.data.totals.out).toEqual({ planned: 0, paid: sum(sees), total: sum(sees) });
    expect((body.data.byActivity as { activityId: string }[]).map((a) => a.activityId).sort()).toEqual(sees.map((n) => ids[n]).sort());
    const { rows } = await exported(actor);
    expect(rows.map((r) => r['Description']).sort()).toEqual(sees.map((n) => `Secret ${n}`).sort());
  });
});

describe('losing access', () => {
  const reads = async (actor: Actor, id: string) => ({
    budget: (await get(actor, `/api/activities/${id}/budget`)).status,
    detail: 'budgetSummary' in ((await get(actor, `/api/activities/${id}`)).body.data ?? {}),
    summary: ((await summary(actor)).body.data.byActivity as { activityId: string }[]).some((a) => a.activityId === id),
    export: (await exported(actor)).rows.length,
  });

  it('a grant taken back hides the money at once, everywhere', async () => {
    const actor = await createActor('EVENT_ADMIN', people.admin.tenantId);
    const path = `/api/activities/${ids.vendorLinked}/money-access/${actor.id}`;
    await put(people.admin, path);
    expect(await reads(actor, ids.vendorLinked)).toEqual({ budget: 200, detail: true, summary: true, export: 1 });
    await del(people.admin, path);
    expect(await reads(actor, ids.vendorLinked)).toEqual({ budget: 403, detail: false, summary: false, export: 0 });
    // The same for one who no longer manages it, their grant still stored.
    await put(people.admin, path);
    const elsewhere = await prisma.event.findFirstOrThrow({ where: { tenantId: people.admin.tenantId!, name: 'Not mine' } });
    await assign(people.admin.tenantId!, actor.id, elsewhere.id, people.admin.id);
    expect(await reads(actor, ids.vendorLinked)).toEqual({ budget: 404, detail: false, summary: false, export: 0 });
  });

  it('a vendor admin taken off the vendor sees none of its money, though they made the activity', async () => {
    const { space, vendorAdmin } = await createVendor(people.admin.tenantId!, people.admin.id, 'Short lived');
    const id = await makeActivity(vendorAdmin, { vendorSpaceId: space.id });
    await addEntry(vendorAdmin, id);
    expect(await reads(vendorAdmin, id)).toEqual({ budget: 200, detail: true, summary: true, export: 1 });
    await prisma.vendorSpaceUser.deleteMany({ where: { vendorSpaceId: space.id } });
    expect(await reads(vendorAdmin, id)).toEqual({ budget: 403, detail: false, summary: false, export: 0 });
    // A deleted activity's money isn't counted; restored, it is again.
    await del(people.admin, `/api/activities/${id}`);
    expect((await reads(people.admin, id)).summary).toBe(false);
    await post(people.admin, `/api/activities/${id}/restore`);
    expect((await reads(people.admin, id)).summary).toBe(true);
    await del(people.admin, `/api/activities/${id}`);
  });
});

describe('the summary and the export', () => {
  let books: Actor;
  let party: string;
  let show: string;
  let vendorId: string;
  beforeAll(async () => {
    installFirebaseMock();
    const org = await createOrganisation(tenantIds);
    books = org.admin;
    vendorId = (await createVendor(org.tenantId, books.id, 'Platinum')).space.id;
    party = await makeActivity(books, { title: '=Party, "big"' });
    show = await makeActivity(books, { title: 'Show', vendorSpaceId: vendorId });
    await addEntry(books, party, { amount: 150_050, vat: 19_572, date: '2027-01-31', categoryId: 'money-decor', description: '@Flowers', counterparty: { name: '+Thandi' } });
    await addEntry(books, party, { amount: 200, status: 'PLANNED', date: '2027-02-01' });
    await addEntry(books, show, { amount: 5, direction: 'IN', date: '2027-02-28', categoryId: 'money-deposits', description: 'Deposit', counterparty: { vendorSpaceId: vendorId } });
    await addEntry(books, show, { amount: 90_000, direction: 'IN', status: 'PLANNED', date: '2027-03-01', categoryId: 'money-deposits', description: 'Rest' });
  }, 60_000);

  const amounts = (planned: number, paid: number) => ({ planned, paid, total: planned + paid });
  const none = amounts(0, 0);
  const organisationOnly = { in: none, out: amounts(200, 150_050), balance: -150_050, expectedBalance: -150_250 };
  const vendorOnly = { in: amounts(90_000, 5), out: none, balance: 5, expectedBalance: 90_005 };

  it('add up overall, by month, by category and by activity', async () => {
    const { data } = (await summary(books)).body;
    expect(data).toMatchObject({ from: '2027-01-01', to: '2027-12-31', currency: 'ZAR' });
    expect(data.totals).toEqual({ in: amounts(90_000, 5), out: amounts(200, 150_050), balance: -150_045, expectedBalance: -60_245 });
    expect(data.byMonth).toEqual([
      { month: '2027-01', totals: { in: none, out: amounts(0, 150_050), balance: -150_050, expectedBalance: -150_050 } },
      { month: '2027-02', totals: { in: amounts(0, 5), out: amounts(200, 0), balance: 5, expectedBalance: -195 } },
      { month: '2027-03', totals: { in: amounts(90_000, 0), out: none, balance: 0, expectedBalance: 90_000 } },
    ]);
    expect(data.byCategory.map((c: { category: { name: string } }) => c.category.name)).toEqual(['Venue', 'Décor', 'Deposits']);
    expect(data.byActivity).toEqual([
      { activityId: party, title: '=Party, "big"', owner: expect.objectContaining({ type: 'ORGANISATION', vendorSpaceId: null }), totals: organisationOnly },
      { activityId: show, title: 'Show', owner: { type: 'VENDOR', vendorSpaceId: vendorId, name: 'Platinum' }, totals: vendorOnly },
    ]);
    expect(data.owners.map((o: { vendorSpaceId: string | null }) => o.vendorSpaceId)).toEqual([null, vendorId]);
  });

  it('are held to the dates, both ends counted, and to one owner', async () => {
    const totals = async (query: string) => (await summary(books, query)).body.data.totals;
    expect((await totals('from=2027-01-31&to=2027-02-01')).out).toEqual(amounts(200, 150_050));
    expect((await totals('from=2027-02-01&to=2027-02-27'))).toMatchObject({ in: none, out: amounts(200, 0) });
    expect((await exported(books, 'from=2027-02-28&to=2027-02-28')).rows.map((r) => r['Description'])).toEqual(['Deposit']);
    expect(await totals(`${RANGE}&owner=ORGANISATION`)).toEqual(organisationOnly);
    expect(await totals(`${RANGE}&owner=${vendorId}`)).toEqual(vendorOnly);
    expect((await exported(books, `${RANGE}&owner=${vendorId}`)).rows).toHaveLength(2);
    // An owner whose money isn't theirs to see adds nothing.
    for (const [actor, owner] of [[books, spaceId], [people.vendorAdmin, 'ORGANISATION'], [people.outsider, vendorId]] as const) {
      const { data } = (await summary(actor, `${RANGE}&owner=${owner}`)).body;
      expect([data.totals.out, data.byActivity]).toEqual([none, []]);
    }
    for (const query of ['', 'from=2027-01-01', 'from=2027-02-01&to=2027-01-01', 'from=2027-02-30&to=2027-03-01', 'from=2010-01-01&to=2027-01-01']) {
      expect((await summary(books, query)).status, query).toBe(422);
      expect((await get(books, `/api/money/export?${query}`)).status, query).toBe(422);
    }
  });

  it('the export is a row an entry, in rands, safe to open in a spreadsheet', async () => {
    const { res, rows } = await exported(books);
    expect(res.headers['content-type']).toContain('text/csv');
    expect(res.headers['content-disposition']).toBe('attachment; filename="e-velope-finances-2027-01-01-to-2027-12-31.csv"');
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.text.startsWith('\uFEFF')).toBe(true);
    expect(rows).toHaveLength(4);
    expect(rows[0]).toEqual({
      Date: '2027-01-31', Activity: `'=Party, "big"`, Category: 'Décor', Description: "'@Flowers", 'Paid to or by': "'+Thandi", Direction: 'Out',
      'Amount (ZAR)': '1500.50', 'VAT (ZAR)': '195.72', Status: 'Paid', Proofs: '0',
    });
    expect(rows[2]).toMatchObject({ 'Paid to or by': 'Platinum', Direction: 'In', 'Amount (ZAR)': '0.05', 'VAT (ZAR)': '', Status: 'Paid' });
    expect(rows[3]).toMatchObject({ 'Amount (ZAR)': '900.00', Status: 'Planned' });
    // The proofs are counted.
    const entry = await prisma.activityBudgetEntry.findFirstOrThrow({ where: { activityId: show, description: 'Deposit' } });
    const file = await prisma.storedFile.create({ data: { publicId: `test/${entry.id}`, resourceType: 'IMAGE', deliveryType: 'AUTHENTICATED', kind: 'ACTIVITY_PROOF', tenantId: books.tenantId!, status: 'ATTACHED' } });
    await prisma.activityBudgetProof.create({ data: { entryId: entry.id, storedFileId: file.id, fileName: 'a.pdf', uploadedByUserId: books.id } });
    expect((await exported(books)).rows.map((r) => r['Proofs'])).toEqual(['0', '0', '1', '0']);
  });
});

describe('the plan and the switch', () => {
  it('without eventCalendarEnabled every money route is 403; with the feature off, 404', async () => {
    const free = await createOrganisation(tenantIds, 'FREE');
    const calls = (actor: Actor) => [
      get(actor, `/api/activities/${ids.org}/budget`),
      put(actor, `/api/activities/${ids.org}/budget`, { plannedTotal: 1 }),
      post(actor, `/api/activities/${ids.org}/budget/entries`, {}),
      post(actor, `/api/activities/${ids.org}/budget/entries/x/proofs/signature`),
      summary(actor),
      get(actor, `/api/money/export?${RANGE}`),
      get(actor, '/api/money/categories'),
      post(actor, '/api/money/categories', { name: 'X' }),
    ];
    for (const res of await Promise.all(calls(free.admin))) expect([res.status, res.body.code]).toEqual([403, 'EVENT_CALENDAR_NOT_ON_PLAN']);
    vi.stubEnv('FEATURES_DISABLED', 'eventCalendar');
    try {
      for (const res of await Promise.all(calls(people.admin))) expect(res.status).toBe(404);
    } finally {
      vi.unstubAllEnvs();
    }
  });
});
