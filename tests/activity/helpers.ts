import { randomUUID } from 'crypto';
import request from 'supertest';
import app from '../../src/app.js';
import { createActor, headersFor, deleteTenantsDeep, prisma, type Actor } from '../helpers/team.js';
import { saveTierConfigs, writeTierConfig } from '../helpers/tier-config.js';

// ─────────────────────────────────────────
//  Activities fixtures (EG-84): requests as an actor, a vendor with its
//  vendor admin, and the plan rows the files need.
// ─────────────────────────────────────────

const send = (method: 'get' | 'post' | 'put' | 'delete') => (actor: Actor, path: string, body?: object) => {
  const req = request(app)[method](path).set(headersFor(actor));
  return body === undefined ? req : req.send(body);
};
export const get = send('get');
export const post = send('post');
export const put = send('put');
export const del = send('delete');

export const feed = (actor: Actor, from = '2027-03-01', to = '2027-03-31') => get(actor, `/api/calendar?from=${from}&to=${to}`);
export const feedIds = async (actor: Actor, from?: string, to?: string): Promise<string[]> => {
  const res = await feed(actor, from, to);
  if (res.status !== 200) throw new Error(`feed ${res.status}: ${JSON.stringify(res.body)}`);
  return (res.body.data as { id: string }[]).map((a) => a.id);
};

export const makeActivity = async (actor: Actor, body: object = {}): Promise<string> => {
  const res = await post(actor, '/api/activities', { title: `Activity ${randomUUID().slice(0, 8)}`, days: [{ date: '2027-03-10', allDay: true }], ...body });
  if (res.status !== 201) throw new Error(`create ${res.status}: ${JSON.stringify(res.body)}`);
  return res.body.data.id as string;
};

export const createVendor = async (tenantId: string, createdBy: string, name = 'Sound Co') => {
  const space = await prisma.vendorSpace.create({
    data: { tenantId, name, email: `${randomUUID()}@test.invalid`, latitude: -33.9, longitude: 18.4, createdBy, updatedBy: createdBy },
  });
  const vendorAdmin = await createActor('EVENT_VENDOR', tenantId);
  await prisma.vendorSpaceUser.create({ data: { vendorSpaceId: space.id, userId: vendorAdmin.id, createdBy } });
  return { space, vendorAdmin };
};

// A budget entry over HTTP; its id. Amounts in cents.
export const addEntry = async (actor: Actor, activityId: string, body: object = {}): Promise<string> => {
  const res = await post(actor, `/api/activities/${activityId}/budget/entries`, {
    direction: 'OUT', status: 'PAID', categoryId: 'money-venue', description: 'Hall', amount: 1000, date: '2027-03-10', ...body,
  });
  if (res.status !== 201) throw new Error(`entry ${res.status}: ${JSON.stringify(res.body)}`);
  return res.body.data.entry.id as string;
};

export const activityOfEvent = (eventId: string) =>
  prisma.activity.findUniqueOrThrow({ where: { eventId }, include: { days: { orderBy: [{ date: 'asc' }, { startTime: 'asc' }] } } });

export const history = (activityId: string) => prisma.activityAuditEntry.findMany({ where: { activityId }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] });

// Runs `request` while this test holds the row, and says whether `done` was
// already true before the row was let go: proof the request waits its turn.
// NO KEY UPDATE, so a foreign key's own lock doesn't wait and can't pass for
// the app's.
export const whileHolding = async <T>(table: 'Event' | 'Activity', id: string, request: () => PromiseLike<T>, done: () => Promise<boolean>) => {
  let pending: Promise<T> | undefined;
  const early = await prisma.$transaction(async (tx) => {
    await tx.$queryRawUnsafe(`SELECT "id" FROM "${table}" WHERE "id" = $1 FOR NO KEY UPDATE`, id);
    pending = Promise.resolve(request());
    await new Promise((r) => setTimeout(r, 700));
    return done();
  });
  return { early, result: await pending! };
};

export const usePlans = async (): Promise<() => Promise<void>> => {
  const restore = await saveTierConfigs(['FREE', 'ELEVATE']);
  await writeTierConfig('FREE', { eventCalendarEnabled: false });
  await writeTierConfig('ELEVATE', { eventCalendarEnabled: true });
  return restore;
};

export const cleanUp = async (tenantIds: string[]) => {
  const where = { vendorSpace: { tenantId: { in: tenantIds } } };
  await prisma.activityAuditEntry.deleteMany({ where: { tenantId: { in: tenantIds } } });
  await prisma.activity.deleteMany({ where: { tenantId: { in: tenantIds } } });
  await prisma.vendorSpaceUser.deleteMany({ where });
  await prisma.vendorSpace.deleteMany({ where: { tenantId: { in: tenantIds } } });
  await deleteTenantsDeep(tenantIds);
};

export { prisma };
