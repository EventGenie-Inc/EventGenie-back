import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
import { createActor, installFirebaseMock, assign, type Actor } from '../helpers/team.js';
import { createOrganisation, createCalendarEvent } from '../event-calendar/helpers.js';
import { syncEventActivity } from '../../src/modules/activity/event-activity.sync.js';
import { isOverdue } from '../../src/modules/activity/activity-todo.repository.js';
import { type ActivityTodoList, type ActivityTodoView, type TodoListAcross } from '../../src/modules/activity/activity-todo.types.js';
import { sastDay, sastWallClock } from '../../src/shared/utils/sast-date.util.js';
import { activityOfEvent, cleanUp, createVendor, del, feed, get, history, makeActivity, post, prisma, put, usePlans, whileHolding } from './helpers.js';

// ─────────────────────────────────────────
//  EG-84, ROUND 3: TO-DOS
//
//  One organisation with activities of every sort: who sees, changes and
//  ticks their to-dos; the lists across activities; whom a to-do may be
//  given to, and what happens when they stop seeing it; the counts.
// ─────────────────────────────────────────

const tenantIds: string[] = [];
let tenantId: string;
let restoreTiers: () => Promise<void>;

let admin: Actor;
let locked: Actor;
let unlocked: Actor;
let vendorAdmin: Actor;
let otherVendorAdmin: Actor;
let member: Actor;
let otherMember: Actor;
let nobody: Actor;
let outsider: Actor;
let ownSuperAdmin: Actor;
let spaceId: string;
let mineId: string;
let notMineId: string;

type Name = 'eventMine' | 'eventNotMine' | 'org' | 'vendorLinked' | 'byUnlocked';
const NAMES: Name[] = ['eventMine', 'eventNotMine', 'org', 'vendorLinked', 'byUnlocked'];
const ids = {} as Record<Name, string>;

const todosPath = (activityId: string) => `/api/activities/${activityId}/todos`;
const list = async (actor: Actor, activityId: string): Promise<ActivityTodoList> => {
  const res = await get(actor, todosPath(activityId));
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return res.body.data as ActivityTodoList;
};
// The new to-do is the last on the list a create answers with.
const addTodo = async (actor: Actor, activityId: string, body: object = {}): Promise<ActivityTodoView> => {
  const res = await post(actor, todosPath(activityId), { title: 'A thing to do', ...body });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return (res.body.data as ActivityTodoList).todos.at(-1)!;
};
const across = async (actor: Actor, path: string): Promise<TodoListAcross> => {
  const res = await get(actor, path);
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return res.body.data as TodoListAcross;
};
const mine = async (actor: Actor, query = '') => (await across(actor, `/api/todos/mine${query}`)).todos;
const managed = async (actor: Actor, query = '') => (await across(actor, `/api/todos?scope=managed${query}`)).todos;
const idsOf = (todos: { id: string }[]) => todos.map((t) => t.id);
const stored = (id: string) => prisma.activityTodo.findUniqueOrThrow({ where: { id } });
const daysFromNow = (n: number) => sastDay(new Date(Date.now() + n * 24 * 60 * 60 * 1000));

beforeAll(async () => {
  installFirebaseMock();
  restoreTiers = await usePlans();
  const org = await createOrganisation(tenantIds);
  tenantId = org.tenantId;
  admin = org.admin;
  outsider = (await createOrganisation(tenantIds)).admin;
  locked = await createActor('EVENT_ADMIN', tenantId);
  unlocked = await createActor('EVENT_ADMIN', tenantId);
  member = await createActor('EVENT_VENDOR', tenantId);
  otherMember = await createActor('EVENT_VENDOR', tenantId);
  nobody = await createActor('EVENT_VENDOR', tenantId);
  ownSuperAdmin = await createActor('SUPER_ADMIN', tenantId);
  const vendor = await createVendor(tenantId, admin.id, 'Sound Co');
  [spaceId, vendorAdmin] = [vendor.space.id, vendor.vendorAdmin];
  otherVendorAdmin = (await createVendor(tenantId, admin.id, 'Light Co')).vendorAdmin;

  mineId = (await createCalendarEvent(tenantId, admin.id, [{ date: '2027-03-10' }], { name: 'Mine' })).id;
  notMineId = (await createCalendarEvent(tenantId, admin.id, [{ date: '2027-03-11' }], { name: 'Not mine' })).id;
  for (const id of [mineId, notMineId]) await prisma.$transaction((tx) => syncEventActivity(tx, id, admin.id));
  await assign(tenantId, locked.id, mineId, admin.id);

  ids.eventMine = (await activityOfEvent(mineId)).id;
  ids.eventNotMine = (await activityOfEvent(notMineId)).id;
  ids.org = await makeActivity(admin, { title: 'Office day' });
  ids.vendorLinked = await makeActivity(admin, { vendorSpaceId: spaceId, linkedEventId: mineId });
  ids.byUnlocked = await makeActivity(unlocked);
  for (const name of ['org', 'eventMine'] as const) {
    for (const who of [member, otherMember]) {
      expect((await post(admin, `/api/activities/${ids[name]}/members`, { userId: who.id })).status).toBe(201);
    }
  }
}, 120_000);

afterAll(async () => {
  await cleanUp(tenantIds);
  await restoreTiers();
}, 120_000);

beforeEach(async () => {
  installFirebaseMock();
  await prisma.activityTodo.deleteMany({ where: { activity: { tenantId: { in: tenantIds } } } });
});

describe('a manager', () => {
  it('adds, edits, ticks, unticks and deletes, and the list, the row and the history agree', async () => {
    const path = todosPath(ids.org);
    const before = (await history(ids.org)).length;
    const made = await addTodo(admin, ids.org, { title: '  Book the hall ', notes: ' Ask for the big one ', assigneeUserId: member.id, dueDate: '2027-03-05', dueTime: '22:30' });
    expect(made).toMatchObject({
      title: 'Book the hall',
      notes: 'Ask for the big one',
      status: 'OPEN',
      assignee: { userId: member.id, name: member.username },
      dueDate: '2027-03-05',
      dueTime: '22:30',
      overdue: false,
      doneBy: null,
      doneAt: null,
      createdBy: { userId: admin.id, name: admin.username },
      canTick: true,
    });
    // The wall clock as entered, never converted.
    expect((await stored(made.id)).dueTime?.toISOString()).toBe('2027-03-05T22:30:00.000Z');

    // Only what is sent changes; the time moves with its date.
    let res = await put(admin, `${path}/${made.id}`, { dueDate: '2027-03-06' });
    expect(res.status).toBe(200);
    expect(res.body.data.todos[0]).toMatchObject({ title: 'Book the hall', notes: 'Ask for the big one', dueDate: '2027-03-06', dueTime: '22:30', assignee: { userId: member.id } });
    expect((await stored(made.id)).dueTime?.toISOString()).toBe('2027-03-06T22:30:00.000Z');
    res = await put(admin, `${path}/${made.id}`, { title: 'Book it', notes: '', assigneeUserId: null, dueDate: null });
    expect(res.body.data.todos[0]).toMatchObject({ title: 'Book it', notes: null, assignee: null, dueDate: null, dueTime: null });
    // Nothing new: nothing recorded.
    await put(admin, `${path}/${made.id}`, { title: 'Book it' });

    res = await put(admin, `${path}/${made.id}/status`, { status: 'DONE' });
    expect(res.body.data.todos[0]).toMatchObject({ status: 'DONE', doneBy: { userId: admin.id, name: admin.username }, doneAt: expect.any(String) });
    expect(res.body.data.todoSummary).toEqual({ open: 0, done: 1, overdue: 0 });
    const doneAt = res.body.data.todos[0].doneAt;
    // Ticking it again keeps who did it, and when.
    res = await put(ownSuperAdmin, `${path}/${made.id}/status`, { status: 'DONE' });
    expect(res.body.data.todos[0]).toMatchObject({ doneBy: { userId: admin.id }, doneAt });
    res = await put(admin, `${path}/${made.id}/status`, { status: 'OPEN' });
    expect(res.body.data.todos[0]).toMatchObject({ status: 'OPEN', doneBy: null, doneAt: null });

    res = await del(admin, `${path}/${made.id}`);
    expect(res.body.data).toMatchObject({ todos: [], todoSummary: { open: 0, done: 0, overdue: 0 } });
    expect(await stored(made.id)).toMatchObject({ isArchived: true, updatedBy: admin.id });
    expect((await put(admin, `${path}/${made.id}`, { title: 'X' })).body.code).toBe('ACTIVITY_TODO_NOT_FOUND');
    res = await post(admin, `${path}/${made.id}/restore`);
    expect(idsOf(res.body.data.todos)).toEqual([made.id]);

    const entries = (await history(ids.org)).slice(before);
    expect(entries.map((e) => e.action)).toEqual(['TODO_CREATED', 'TODO_UPDATED', 'TODO_UPDATED', 'TODO_DONE', 'TODO_REOPENED', 'TODO_DELETED', 'TODO_RESTORED']);
    expect(entries.every((e) => e.actorUserId === admin.id && e.tenantId === tenantId)).toBe(true);
    expect(entries[0]!.before).toBeNull();
    expect(entries[0]!.after).toEqual({ todoId: made.id, title: 'Book the hall', notes: 'Ask for the big one', assigneeUserId: member.id, dueDate: '2027-03-05', dueTime: '22:30' });
    expect(entries[1]).toMatchObject({ before: { dueDate: '2027-03-05' }, after: { dueDate: '2027-03-06', dueTime: '22:30' } });
    expect(entries[3]).toMatchObject({ before: { status: 'OPEN', doneByUserId: null }, after: { status: 'DONE', doneByUserId: admin.id } });
    expect(entries[5]).toMatchObject({ before: { todoId: made.id, title: 'Book it' }, after: null });
  });

  it('puts them in order; an order that is not of every to-do there is, is refused', async () => {
    const path = `${todosPath(ids.org)}/order`;
    const [a, b, c] = [(await addTodo(admin, ids.org)).id, (await addTodo(admin, ids.org)).id, (await addTodo(admin, ids.org)).id];
    const elsewhere = (await addTodo(admin, ids.byUnlocked)).id;
    const before = (await history(ids.org)).length;
    const res = await put(admin, path, { todoIds: [c, a, b] });
    expect(res.status).toBe(200);
    expect(idsOf(res.body.data.todos)).toEqual([c, a, b]);
    expect(idsOf((await list(member, ids.org)).todos)).toEqual([c, a, b]);
    for (const todoIds of [[c, a], [c, a, a], [c, a, b, b], [c, a, elsewhere], []]) {
      const refused = await put(admin, path, { todoIds });
      expect(refused.status, JSON.stringify(todoIds)).toBe(409);
      expect(refused.body.code).toBe('ACTIVITY_TODO_ORDER_STALE');
    }
    expect((await put(admin, path, { todoIds: 'abc' })).status).toBe(422);
    await put(admin, path, { todoIds: [c, a, b] });
    const entries = (await history(ids.org)).slice(before);
    expect(entries.map((e) => [e.action, e.before, e.after])).toEqual([['TODOS_REORDERED', { todoIds: [a, b, c] }, { todoIds: [c, a, b] }]]);

    // A new one goes last, after a deleted one's place too.
    await del(admin, `${todosPath(ids.org)}/${b}`);
    const d = (await addTodo(admin, ids.org)).id;
    await post(admin, `${todosPath(ids.org)}/${b}/restore`);
    expect(idsOf((await list(admin, ids.org)).todos)).toEqual([c, a, b, d]);
  });

  it('is told what is wrong with a to-do', async () => {
    const path = todosPath(ids.org);
    for (const body of [
      {},
      { title: '   ' },
      { title: 7 },
      { title: 'x'.repeat(201) },
      { title: 'X', notes: 'x'.repeat(2001) },
      { title: 'X', dueDate: '2027-02-30' },
      { title: 'X', dueDate: '2027-03-01T10:00:00Z' },
      { title: 'X', dueTime: '10:00' },
      { title: 'X', dueDate: '2027-03-01', dueTime: '25:00' },
      { title: 'X', dueDate: '2027-03-01', dueTime: '10:00+02:00' },
      { title: 'X', assigneeUserId: 5 },
    ]) {
      const res = await post(admin, path, body);
      expect(res.status, JSON.stringify(body)).toBe(422);
      expect(res.body.code, JSON.stringify(body)).toBe('ACTIVITY_INVALID');
    }
    const { id } = await addTodo(admin, ids.org, { dueDate: '2027-03-01', dueTime: '10:00' });
    expect((await put(admin, `${path}/${id}`, { dueDate: null, dueTime: '11:00' })).status).toBe(422);
    expect((await put(admin, `${path}/${id}/status`, { status: 'LATER' })).status).toBe(422);
    // A to-do is only its own activity's.
    expect((await put(admin, `${todosPath(ids.byUnlocked)}/${id}`, { title: 'X' })).status).toBe(404);
    expect((await put(admin, `${todosPath(ids.byUnlocked)}/${id}/status`, { status: 'DONE' })).status).toBe(404);
    expect(await stored(id)).toMatchObject({ title: 'A thing to do', status: 'OPEN' });
  });

  it('can have 200 on one activity', async () => {
    const first = await addTodo(admin, ids.org);
    await prisma.activityTodo.createMany({
      data: Array.from({ length: 199 }, (_, i) => ({ activityId: ids.org, title: `T${i}`, sortOrder: i + 1, createdByUserId: admin.id, updatedBy: admin.id })),
    });
    const full = await post(admin, todosPath(ids.org), { title: 'One more' });
    expect([full.status, full.body.code]).toEqual([422, 'ACTIVITY_TODO_LIMIT']);
    await del(admin, `${todosPath(ids.org)}/${first.id}`);
    await addTodo(admin, ids.org);
    expect((await post(admin, `${todosPath(ids.org)}/${first.id}/restore`)).body.code).toBe('ACTIVITY_TODO_LIMIT');
  });

  it("changes wait their turn on the activity", async () => {
    const { id } = await addTodo(admin, ids.org);
    const { early, result } = await whileHolding(
      'Activity',
      ids.org,
      () => put(admin, `${todosPath(ids.org)}/${id}/status`, { status: 'DONE' }),
      async () => (await stored(id)).status === 'DONE'
    );
    expect(early).toBe(false);
    expect(result.status).toBe(200);
  });
});

describe('a member', () => {
  it('ticks and unticks a to-do that is theirs, and nothing else', async () => {
    const path = todosPath(ids.org);
    const theirs = await addTodo(admin, ids.org, { assigneeUserId: member.id });
    const others = await addTodo(admin, ids.org, { assigneeUserId: otherMember.id });
    const free = await addTodo(admin, ids.org);
    const seen = await list(member, ids.org);
    expect(seen.canManageTodos).toBe(false);
    expect(seen.todos.map((t) => [t.id, t.canTick])).toEqual([[theirs.id, true], [others.id, false], [free.id, false]]);

    const before = (await history(ids.org)).length;
    const ticked = await put(member, `${path}/${theirs.id}/status`, { status: 'DONE' });
    expect(ticked.status).toBe(200);
    expect(ticked.body.data.todos[0]).toMatchObject({ status: 'DONE', doneBy: { userId: member.id, name: member.username } });
    expect((await put(member, `${path}/${theirs.id}/status`, { status: 'OPEN' })).status).toBe(200);
    expect((await history(ids.org)).slice(before).map((e) => [e.action, e.actorUserId])).toEqual([['TODO_DONE', member.id], ['TODO_REOPENED', member.id]]);

    const rows = () => prisma.activityTodo.findMany({ where: { activityId: ids.org }, orderBy: { id: 'asc' } });
    const untouched = await rows();
    for (const [what, res] of [
      ["tick another's", await put(member, `${path}/${others.id}/status`, { status: 'DONE' })],
      ["tick nobody's", await put(member, `${path}/${free.id}/status`, { status: 'DONE' })],
      ['add', await post(member, path, { title: 'X' })],
      ['edit their own', await put(member, `${path}/${theirs.id}`, { title: 'X' })],
      ['take a free one', await put(member, `${path}/${free.id}`, { assigneeUserId: member.id })],
      ['hand theirs on', await put(member, `${path}/${theirs.id}`, { assigneeUserId: otherMember.id })],
      ['reorder', await put(member, `${path}/order`, { todoIds: [free.id, theirs.id, others.id] })],
      ['delete', await del(member, `${path}/${theirs.id}`)],
      ['restore', await post(member, `${path}/${theirs.id}/restore`)],
      ['read who can be given one', await get(member, `${path}/assignee-options`)],
    ] as const) {
      expect(res.status, what).toBe(403);
      expect(res.body.code, what).toBe('ACTIVITY_NOT_ALLOWED');
    }
    expect(await rows()).toEqual(untouched);
  });
});

// [who, whose to-dos they see, of those which they manage]
const matrix: [string, () => Actor, Name[], Name[]][] = [
  ['a tenant admin', () => admin, NAMES, NAMES],
  ['a super admin of the organisation', () => ownSuperAdmin, NAMES, NAMES],
  ['a locked event admin', () => locked, ['eventMine', 'vendorLinked'], ['eventMine', 'vendorLinked']],
  ['an unlocked event admin (and creator)', () => unlocked, ['eventMine', 'eventNotMine', 'vendorLinked', 'byUnlocked'], ['eventMine', 'eventNotMine', 'vendorLinked', 'byUnlocked']],
  ['a vendor admin', () => vendorAdmin, ['vendorLinked'], ['vendorLinked']],
  ["another vendor's admin", () => otherVendorAdmin, [], []],
  ['a member', () => member, ['eventMine', 'org'], []],
  ['a colleague with nothing to do with any', () => nobody, [], []],
  ["another organisation's admin", () => outsider, [], []],
];

describe.each(matrix)('%s', (_who, actorOf, sees, manages) => {
  it("sees and changes to-dos as they do the activity, an event's own included; the managed list is what they manage", async () => {
    const todos = {} as Record<Name, string>;
    for (const name of NAMES) todos[name] = (await addTodo(admin, ids[name], { title: name })).id;
    const actor = actorOf();

    expect(idsOf(await managed(actor)).sort()).toEqual(manages.map((n) => todos[n]).sort());
    expect(await mine(actor)).toEqual([]);

    for (const name of NAMES) {
      const path = todosPath(ids[name]);
      const read = await get(actor, path);
      expect(read.status, name).toBe(sees.includes(name) ? 200 : 404);
      const detail = await get(actor, `/api/activities/${ids[name]}`);
      expect(detail.status, name).toBe(read.status);
      if (read.status === 200) {
        expect(idsOf(read.body.data.todos)).toEqual([todos[name]]);
        expect(read.body.data.canManageTodos, name).toBe(manages.includes(name));
        expect(detail.body.data.permissions.canManageTodos, name).toBe(manages.includes(name));
        expect(detail.body.data.todoSummary).toEqual({ open: 1, done: 0, overdue: 0 });
      }
      const expected = !sees.includes(name) ? 404 : manages.includes(name) ? 200 : 403;
      expect((await put(actor, `${path}/${todos[name]}`, { notes: 'Seen' })).status, `edit ${name}`).toBe(expected);
      expect((await put(actor, `${path}/${todos[name]}/status`, { status: 'DONE' })).status, `tick ${name}`).toBe(expected);
      expect((await put(actor, `${path}/order`, { todoIds: [todos[name]] })).status, `order ${name}`).toBe(expected);
      expect((await get(actor, `${path}/assignee-options`)).status, `options ${name}`).toBe(expected);
      expect((await del(actor, `${path}/${todos[name]}`)).status, `delete ${name}`).toBe(expected);
      expect((await post(actor, path, { title: 'Another' })).status, `add ${name}`).toBe(expected === 200 ? 201 : expected);
    }
  }, 60_000);
});

describe('whom a to-do may be given to: the options, and the same rule on the save', () => {
  const people = () => ({ admin, ownSuperAdmin, locked, unlocked, vendorAdmin, otherVendorAdmin, member, otherMember, nobody, outsider });
  type Person = keyof ReturnType<typeof people>;

  it.each<[string, () => Actor, Name, Person[]]>([
    ['a tenant admin, on an event: whoever sees it', () => admin, 'eventMine', ['admin', 'ownSuperAdmin', 'locked', 'unlocked', 'member', 'otherMember']],
    // Not the event admin assigned to another event.
    ['a tenant admin, on the other event', () => admin, 'eventNotMine', ['admin', 'ownSuperAdmin', 'unlocked']],
    ["a tenant admin, on a vendor's", () => admin, 'vendorLinked', ['admin', 'ownSuperAdmin', 'locked', 'unlocked', 'vendorAdmin']],
    // No super admin: not theirs to add. The members are there already.
    ['an event admin, on their event', () => locked, 'eventMine', ['admin', 'locked', 'unlocked', 'member', 'otherMember']],
    // Event admins manage it, but aren't a vendor admin's to choose.
    ['a vendor admin', () => vendorAdmin, 'vendorLinked', ['admin', 'vendorAdmin']],
  ])('%s', async (_who, actorOf, name, allowed) => {
    const actor = actorOf();
    const path = todosPath(ids[name]);
    const { id } = await addTodo(admin, ids[name]);
    const res = await get(actor, `${path}/assignee-options`);
    expect(res.status).toBe(200);
    const everyone = people();
    expect((res.body.data as { userId: string }[]).map((o) => o.userId).sort()).toEqual(allowed.map((p) => everyone[p].id).sort());
    for (const option of res.body.data as object[]) expect(Object.keys(option).sort()).toEqual(['name', 'role', 'userId']);
    expect(JSON.stringify(res.body)).not.toContain('@');

    for (const [who, target] of Object.entries(everyone) as [Person, Actor][]) {
      const given = await put(actor, `${path}/${id}`, { assigneeUserId: target.id });
      const made = await post(actor, path, { title: 'New', assigneeUserId: target.id });
      if (allowed.includes(who)) {
        expect([given.status, made.status], who).toEqual([200, 201]);
        expect(given.body.data.todos[0].assignee, who).toEqual({ userId: target.id, name: target.username });
      } else {
        expect([given.status, made.status], who).toEqual([422, 422]);
        expect([given.body.code, made.body.code], who).toEqual(['ACTIVITY_TODO_ASSIGNEE_NOT_ELIGIBLE', 'ACTIVITY_TODO_ASSIGNEE_NOT_ELIGIBLE']);
      }
      // Back to nobody, so whoever had it last is never the reason.
      await put(admin, `${path}/${id}`, { assigneeUserId: null });
    }
    expect((await put(actor, `${path}/${id}`, { assigneeUserId: 'no-such-user' })).body.code).toBe('ACTIVITY_TODO_ASSIGNEE_NOT_ELIGIBLE');
  }, 60_000);

  it('whoever has it can stay when someone who could not have chosen them saves the to-do', async () => {
    const { id } = await addTodo(admin, ids.vendorLinked, { assigneeUserId: locked.id });
    const path = `${todosPath(ids.vendorLinked)}/${id}`;
    const res = await put(vendorAdmin, path, { title: 'Renamed', assigneeUserId: locked.id });
    expect(res.status).toBe(200);
    expect(res.body.data.todos[0]).toMatchObject({ title: 'Renamed', assignee: { userId: locked.id } });
  });

  it('someone who cannot sign in is neither offered nor taken', async () => {
    const { id } = await addTodo(admin, ids.org);
    await prisma.user.update({ where: { id: member.id }, data: { isActive: false } });
    try {
      expect(((await get(admin, `${todosPath(ids.org)}/assignee-options`)).body.data as { userId: string }[]).map((o) => o.userId)).not.toContain(member.id);
      expect((await put(admin, `${todosPath(ids.org)}/${id}`, { assigneeUserId: member.id })).status).toBe(422);
    } finally {
      await prisma.user.update({ where: { id: member.id }, data: { isActive: true } });
    }
  });
});

describe('when someone stops seeing the activity', () => {
  // Theirs before, nobody's and off their list after, theirs again on return.
  const losing = async (who: Actor, activityId: string, lose: () => Promise<unknown>, regain: () => Promise<unknown>) => {
    const { id } = await addTodo(admin, activityId, { assigneeUserId: who.id });
    const shown = async () => ({
      list: (await list(admin, activityId)).todos.find((t) => t.id === id)!.assignee,
      managed: (await managed(admin)).find((t) => t.id === id)!.assignee,
      mine: idsOf(await mine(who)),
    });
    const theirs = { list: { userId: who.id, name: who.username }, managed: { userId: who.id, name: who.username }, mine: [id] };
    expect(await shown()).toEqual(theirs);
    await lose();
    try {
      expect(await shown()).toEqual({ list: null, managed: null, mine: [] });
      expect((await stored(id)).assigneeUserId).toBe(who.id);
      expect((await put(who, `${todosPath(activityId)}/${id}/status`, { status: 'DONE' })).status).toBe(404);
      // Naming them again is refused, though the row still does.
      expect((await put(admin, `${todosPath(activityId)}/${id}`, { assigneeUserId: who.id })).status).toBe(422);
      // Another change leaves it as it was.
      expect((await put(admin, `${todosPath(activityId)}/${id}`, { notes: 'Still to do' })).status).toBe(200);
      expect((await stored(id)).assigneeUserId).toBe(who.id);
    } finally {
      await regain();
    }
    expect(await shown()).toEqual(theirs);
  };

  it('a member taken off it', () =>
    losing(
      member,
      ids.org,
      () => del(admin, `/api/activities/${ids.org}/members/${member.id}`),
      () => post(admin, `/api/activities/${ids.org}/members`, { userId: member.id })
    ));

  it('a vendor admin taken off the vendor', () =>
    losing(
      vendorAdmin,
      ids.vendorLinked,
      () => prisma.vendorSpaceUser.deleteMany({ where: { userId: vendorAdmin.id } }),
      () => prisma.vendorSpaceUser.create({ data: { vendorSpaceId: spaceId, userId: vendorAdmin.id, createdBy: admin.id } })
    ));

  it('an event admin assigned to another event', () =>
    losing(
      unlocked,
      ids.eventNotMine,
      () => assign(tenantId, unlocked.id, mineId, admin.id),
      () => prisma.eventAssignment.deleteMany({ where: { userId: unlocked.id } })
    ));

  it('someone suspended, archived or locked out is shown as nobody', async () => {
    const { id } = await addTodo(admin, ids.org, { assigneeUserId: member.id });
    for (const [lost, back] of [
      [{ isActive: false }, { isActive: true }],
      [{ isArchived: true }, { isArchived: false }],
      [{ lockedAt: new Date() }, { lockedAt: null }],
    ]) {
      await prisma.user.update({ where: { id: member.id }, data: lost! });
      try {
        expect((await list(admin, ids.org)).todos.find((t) => t.id === id)!.assignee, JSON.stringify(lost)).toBeNull();
      } finally {
        await prisma.user.update({ where: { id: member.id }, data: back! });
      }
    }
  });

  it("a deleted activity's to-dos leave every list, and return with it", async () => {
    const activityId = await makeActivity(admin);
    await post(admin, `/api/activities/${activityId}/members`, { userId: member.id });
    const { id } = await addTodo(admin, activityId, { assigneeUserId: member.id });
    await del(admin, `/api/activities/${activityId}`);
    expect([await mine(member), await managed(admin)]).toEqual([[], []]);
    expect((await get(admin, todosPath(activityId))).status).toBe(404);
    await post(admin, `/api/activities/${activityId}/restore`);
    expect([idsOf(await mine(member)), idsOf(await managed(admin))]).toEqual([[id], [id]]);
    await del(admin, `/api/activities/${activityId}`);
  });
});

describe('My to-dos and the managed list', () => {
  it("are across activities, by due date with none last, with each activity's own details", async () => {
    const add = async (name: Name, body: object) => (await addTodo(admin, ids[name], { assigneeUserId: member.id, ...body })).id;
    const none = await add('org', {});
    const day = await add('eventMine', { dueDate: '2027-03-05' });
    const evening = await add('org', { dueDate: '2027-03-05', dueTime: '18:00' });
    const morning = await add('eventMine', { dueDate: '2027-03-05', dueTime: '08:00' });
    const early = await add('org', { dueDate: '2027-03-01' });
    const done = await add('org', { dueDate: '2027-03-02' });
    await put(member, `${todosPath(ids.org)}/${done}/status`, { status: 'DONE' });
    const others = (await addTodo(admin, ids.org, { assigneeUserId: otherMember.id, dueDate: '2027-02-01' })).id;
    const deleted = await add('org', { dueDate: '2027-03-01' });
    await del(admin, `${todosPath(ids.org)}/${deleted}`);

    const open = [early, morning, evening, day, none];
    const res = await across(member, '/api/todos/mine');
    expect(idsOf(res.todos)).toEqual(open);
    expect(res.total).toBe(5);
    expect(res.todos[0]).toMatchObject({
      canTick: true,
      assignee: { userId: member.id },
      activity: { id: ids.org, kind: 'CUSTOM', title: 'Office day', status: 'PLANNED', firstDate: '2027-03-10', lastDate: '2027-03-10', canManage: false },
    });
    expect(res.todos[1]!.activity).toEqual({ id: ids.eventMine, kind: 'EVENT', title: 'Mine', status: 'PLANNED', firstDate: '2027-03-10', lastDate: '2027-03-10', canManage: false });
    expect(idsOf(await mine(member, '?status=open'))).toEqual(open);
    expect(idsOf(await mine(member, '?status=done'))).toEqual([done]);
    // Both ends counted; a range leaves out those with no date.
    expect(idsOf(await mine(member, '?from=2027-03-01&to=2027-03-05'))).toEqual([early, morning, evening, day]);
    expect(idsOf(await mine(member, '?from=2027-03-02'))).toEqual([morning, evening, day]);
    expect(idsOf(await mine(member, '?to=2027-03-04'))).toEqual([early]);

    expect(idsOf(await managed(admin))).toEqual([others, ...open]);
    expect((await managed(admin))[0]!.activity.canManage).toBe(true);
    expect(idsOf(await managed(admin, '&from=2027-03-05&to=2027-03-05'))).toEqual([morning, evening, day]);
    // Open ones only, whatever is asked.
    expect(idsOf(await managed(admin, '&status=done'))).toEqual([others, ...open]);
    expect(await managed(member)).toEqual([]);

    for (const path of ['/mine?status=all', '/mine?from=2027-02-30', '/mine?from=2027-03-02&to=2027-03-01', '', '?scope=all']) {
      const refused = await get(admin, `/api/todos${path}`);
      expect([refused.status, refused.body.code], path).toEqual([422, 'ACTIVITY_INVALID']);
    }
  });

  it('answer 500 at most, and say how many there are', async () => {
    const activityIds = [ids.org, ids.eventMine, ids.byUnlocked];
    await prisma.activityTodo.createMany({
      data: Array.from({ length: 501 }, (_, i) => ({ activityId: activityIds[i % 3]!, title: `T${i}`, sortOrder: i, createdByUserId: admin.id, updatedBy: admin.id })),
    });
    const res = await across(admin, '/api/todos?scope=managed');
    expect([res.todos.length, res.total]).toEqual([500, 501]);
  });
});

describe('the counts', () => {
  it('are on the detail, the list and the feed, for whoever sees the activity', async () => {
    const path = todosPath(ids.org);
    await addTodo(admin, ids.org, { dueDate: daysFromNow(-1) });
    await addTodo(admin, ids.org, { dueDate: daysFromNow(0) });
    await addTodo(admin, ids.org, { dueDate: daysFromNow(-1), dueTime: '00:00' });
    await addTodo(admin, ids.org);
    const done = await addTodo(admin, ids.org, { dueDate: daysFromNow(-3) });
    await put(admin, `${path}/${done.id}/status`, { status: 'DONE' });
    const gone = await addTodo(admin, ids.org, { dueDate: daysFromNow(-3) });
    await del(admin, `${path}/${gone.id}`);
    await addTodo(admin, ids.eventMine);

    const expected = { open: 4, done: 1, overdue: 2 };
    for (const actor of [admin, member]) {
      const read = await list(actor, ids.org);
      expect(read.todoSummary).toEqual(expected);
      expect(read.todos.map((t) => t.overdue)).toEqual([true, false, true, false, false]);
      expect((await get(actor, `/api/activities/${ids.org}`)).body.data.todoSummary).toEqual(expected);
      const inFeed = new Map(((await feed(actor)).body.data as { id: string; todoSummary: object }[]).map((a) => [a.id, a.todoSummary]));
      expect(inFeed.get(ids.org)).toEqual(expected);
      expect(inFeed.get(ids.eventMine)).toEqual({ open: 1, done: 0, overdue: 0 });
      if (actor === admin) expect(inFeed.get(ids.byUnlocked)).toEqual({ open: 0, done: 0, overdue: 0 });
    }
  });

  it('overdue is South African time: past its time, or past the whole of its day', () => {
    const todo = (dueDate: string | null, dueTime: string | null = null, status: 'OPEN' | 'DONE' = 'OPEN') => ({
      status,
      dueDate: dueDate ? new Date(`${dueDate}T00:00:00.000Z`) : null,
      dueTime: dueTime ? new Date(`${dueDate}T${dueTime}:00.000Z`) : null,
    });
    // 23:30 on 5 March in South Africa, then 00:30 on 6 March (22:30Z).
    const [before, after] = [new Date('2027-03-05T21:30:00Z'), new Date('2027-03-05T22:30:00Z')];
    expect(sastWallClock(after).toISOString()).toBe('2027-03-06T00:30:00.000Z');
    expect([isOverdue(todo('2027-03-05'), before), isOverdue(todo('2027-03-05'), after)]).toEqual([false, true]);
    expect([isOverdue(todo('2027-03-05', '23:30'), before), isOverdue(todo('2027-03-05', '23:29'), before)]).toEqual([false, true]);
    expect([isOverdue(todo('2027-03-06', '00:00'), before), isOverdue(todo('2027-03-06', '00:00'), after)]).toEqual([false, true]);
    expect([isOverdue(todo('2027-03-01', null, 'DONE'), after), isOverdue(todo(null), after)]).toEqual([false, false]);
  });
});

describe('the plan, the switch and the vendor 404', () => {
  it('without eventCalendarEnabled every to-do route is 403 for every role; with the feature off, 404', async () => {
    const { id } = await addTodo(admin, ids.org);
    const free = await createOrganisation(tenantIds, 'FREE');
    const path = todosPath(ids.org);
    const all = async (actor: Actor) => [
      await get(actor, path),
      await get(actor, `${path}/assignee-options`),
      await post(actor, path, { title: 'X' }),
      await put(actor, `${path}/order`, { todoIds: [id] }),
      await put(actor, `${path}/${id}`, { title: 'X' }),
      await put(actor, `${path}/${id}/status`, { status: 'DONE' }),
      await del(actor, `${path}/${id}`),
      await post(actor, `${path}/${id}/restore`),
      await get(actor, '/api/todos/mine'),
      await get(actor, '/api/todos?scope=managed'),
    ];
    for (const role of ['TENANT_ADMIN', 'EVENT_ADMIN', 'EVENT_VENDOR'] as const) {
      for (const res of await all(await createActor(role, free.tenantId))) {
        expect([res.status, res.body.code]).toEqual([403, 'EVENT_CALENDAR_NOT_ON_PLAN']);
      }
    }
    vi.stubEnv('FEATURES_DISABLED', 'eventCalendar');
    try {
      for (const res of await all(admin)) expect(res.status).toBe(404);
    } finally {
      vi.unstubAllEnvs();
    }
    expect(await stored(id)).toMatchObject({ title: 'A thing to do', status: 'OPEN', isArchived: false });
  }, 60_000);

  it("a vendor that isn't the caller's to choose is a 404 with its own code", async () => {
    const body = { title: 'X', days: [{ date: '2027-06-01', allDay: true }], vendorSpaceId: spaceId };
    for (const res of [await post(otherVendorAdmin, '/api/activities', body), await put(admin, `/api/activities/${ids.org}`, { vendorSpaceId: 'nope' })]) {
      expect(res.status).toBe(404);
      expect(res.body).toMatchObject({ code: 'ACTIVITY_VENDOR_NOT_FOUND', message: 'Vendor not found' });
    }
    // An event not found isn't taken for it.
    expect((await put(admin, `/api/activities/${ids.org}`, { linkedEventId: 'nope' })).body.code).not.toBe('ACTIVITY_VENDOR_NOT_FOUND');
  });
});
