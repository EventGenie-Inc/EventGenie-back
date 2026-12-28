import { readFileSync } from 'fs';
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
import { createActor, installFirebaseMock, type Actor } from '../helpers/team.js';
import { fakeCloudinary } from '../helpers/fake-cloudinary.js';
import { storedFile } from '../helpers/storage.js';
import { createOrganisation } from '../event-calendar/helpers.js';
import { sweepDueProofs } from '../../src/modules/activity/activity-proof-retention.js';
import { runStorageSweep, storageDeletionWorker } from '../../src/modules/storage/storage-deletion.worker.js';
import { storedFileService } from '../../src/modules/storage/stored-file.service.js';
import { activityOfEvent, addEntry, cleanUp, del, get, history, makeActivity, post, prisma, usePlans, whileHolding } from './helpers.js';

// ─────────────────────────────────────────
//  EG-84, Round 4b: A DELETED ENTRY'S PROOFS, KEPT 30 DAYS. Restored
//  before then, by itself or with its activity, it has them again; after,
//  they are removed once, and it says so. Cloudinary is the fake one.
// ─────────────────────────────────────────

const DAY = 24 * 60 * 60 * 1000;
const tenantIds: string[] = [];
let restoreTiers: () => Promise<void>;
let admin: Actor;
let eventAdmin: Actor;
let superAdmin: Actor;
let activityId: string;
let entryId: string;

beforeAll(async () => {
  installFirebaseMock();
  restoreTiers = await usePlans();
  const org = await createOrganisation(tenantIds);
  admin = org.admin;
  eventAdmin = await createActor('EVENT_ADMIN', org.tenantId);
  superAdmin = await createActor('SUPER_ADMIN', null);
}, 120_000);

afterAll(async () => {
  await cleanUp(tenantIds);
  await prisma.adminAuditEntry.deleteMany({ where: { actorUserId: superAdmin.id } });
  await prisma.termsAcceptance.deleteMany({ where: { userId: superAdmin.id } });
  await prisma.user.delete({ where: { id: superAdmin.id } });
  await restoreTiers();
}, 120_000);

beforeEach(async () => {
  vi.restoreAllMocks();
  installFirebaseMock();
  activityId = await makeActivity(eventAdmin);
  entryId = await addEntry(admin, activityId);
});

const budgetPath = (activity = activityId) => `/api/activities/${activity}/budget`;
const entryPath = (entry = entryId, activity = activityId) => `${budgetPath(activity)}/entries/${entry}`;

const addProof = async (path = entryPath(), fileName = 'Invoice 12.pdf'): Promise<{ id: string; publicId: string }> => {
  const { params } = (await post(admin, `${path}/proofs/signature`)).body.data;
  const publicId = `${params.folder}/${params.public_id}`;
  fakeCloudinary.put(publicId, { bytes: 5000, format: 'pdf', type: 'authenticated' });
  const res = await post(admin, `${path}/proofs`, { publicId, fileName });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return { id: res.body.data.entry.proofs.at(-1).id, publicId };
};

const ok = (res: { status: number; body: unknown }) => expect(res.status, JSON.stringify(res.body)).toBe(200);
const proofIds = (entry: { proofs: { id: string }[] }) => entry.proofs.map((p) => p.id);
const removeAt = async (id: string) => (await prisma.activityBudgetProof.findUniqueOrThrow({ where: { id } })).removeAt;
const statusOf = async (publicId: string) => (await storedFile(publicId)).status;
const timesDestroyed = (publicId: string) => fakeCloudinary.destroyedIds().filter((id) => id === publicId).length;
const expired = async (activity = activityId) => (await history(activity)).filter((h) => h.action === 'BUDGET_PROOFS_EXPIRED');

const expectIn30Days = async (id: string, since: number) => {
  const at = (await removeAt(id))?.getTime() ?? 0;
  expect(at).toBeGreaterThanOrEqual(since + 30 * DAY);
  expect(at).toBeLessThanOrEqual(Date.now() + 30 * DAY);
};
// As if it had been deleted 30 days ago.
const makeDue = (...ids: string[]) => prisma.activityBudgetProof.updateMany({ where: { id: { in: ids } }, data: { removeAt: new Date(Date.now() - 1000) } });

describe('an entry deleted', () => {
  it('and restored within 30 days has its proofs intact, and keeps them', async () => {
    const [a, b] = [await addProof(), await addProof()];
    const since = Date.now();
    ok(await del(admin, entryPath()));
    await expectIn30Days(a.id, since);
    await expectIn30Days(b.id, since);
    // Neither the sweep nor the worker touches them on the last day.
    await sweepDueProofs(new Date(since + 30 * DAY - 1000));
    await storageDeletionWorker.runOnce();
    expect([await statusOf(a.publicId), await statusOf(b.publicId)]).toEqual(['ATTACHED', 'ATTACHED']);

    const res = await post(admin, `${entryPath()}/restore`);
    ok(res);
    expect(proofIds(res.body.data.entry)).toEqual([a.id, b.id]);
    expect(res.body.data.entry.proofsRemovedAt).toBeNull();
    expect((await history(activityId)).at(-1)).toMatchObject({ action: 'BUDGET_ENTRY_RESTORED', money: true, after: { proofs: ['Invoice 12.pdf', 'Invoice 12.pdf'] } });
    ok(await get(admin, `${entryPath()}/proofs/${a.id}/link`));

    // The removal is cancelled, not only put off.
    expect([await removeAt(a.id), await removeAt(b.id)]).toEqual([null, null]);
    await sweepDueProofs(new Date(since + 31 * DAY));
    expect([await statusOf(a.publicId), await statusOf(b.publicId)]).toEqual(['ATTACHED', 'ATTACHED']);
    expect(await expired()).toEqual([]);
  });

  it('for 30 days has its proofs removed once, by the storage sweep, however often it runs', async () => {
    const [a, b] = [await addProof(entryPath(), 'a.pdf'), await addProof(entryPath(), 'b.pdf')];
    const other = await addEntry(admin, activityId);
    const kept = await addProof(entryPath(other));
    ok(await del(admin, entryPath()));
    await makeDue(a.id, b.id);

    await runStorageSweep();
    for (const { id, publicId } of [a, b]) {
      expect(await statusOf(publicId)).toBe('DELETED');
      expect(fakeCloudinary.assets.has(publicId)).toBe(false);
      expect(await prisma.activityBudgetProof.count({ where: { id } })).toBe(0);
    }
    await runStorageSweep();
    expect([timesDestroyed(a.publicId), timesDestroyed(b.publicId), timesDestroyed(kept.publicId)]).toEqual([1, 1, 0]);
    expect(await statusOf(kept.publicId)).toBe('ATTACHED');
    const recorded = await expired();
    expect(recorded).toMatchObject([{ money: true, tenantId: admin.tenantId, before: { entries: [{ entryId, proofs: ['a.pdf', 'b.pdf'] }] } }]);

    // Restored, it has none and says so; one that never lost any doesn't.
    const res = await post(admin, `${entryPath()}/restore`);
    ok(res);
    expect(res.body.data.entry).toMatchObject({ id: entryId, proofs: [], proofsRemovedAt: expect.any(String) });
    expect(res.body.data.budget.entries.find((e: { id: string }) => e.id === other)).toMatchObject({ proofs: [{ id: kept.id }], proofsRemovedAt: null });
    // And can be given new ones.
    const added = await addProof();
    expect(await removeAt(added.id)).toBeNull();
  });

  it('is swept once by two sweeps at the same moment', async () => {
    const proof = await addProof();
    ok(await del(admin, entryPath()));
    await makeDue(proof.id);
    const counts = await Promise.all([sweepDueProofs(), sweepDueProofs()]);
    expect(counts.sort()).toEqual([0, 1]);
    expect(await sweepDueProofs()).toBe(0);
    expect(await expired()).toHaveLength(1);
    expect(await statusOf(proof.publicId)).toBe('DELETE_REQUESTED');
  });

  it('and restored after 30 days has no proofs, even before the sweep has run', async () => {
    const proof = await addProof();
    ok(await del(admin, entryPath()));
    await makeDue(proof.id);
    const res = await post(admin, `${entryPath()}/restore`);
    ok(res);
    expect(res.body.data.entry).toMatchObject({ proofs: [], proofsRemovedAt: expect.any(String) });
    expect(await statusOf(proof.publicId)).toBe('DELETE_REQUESTED');
    expect(await expired()).toHaveLength(1);
  });

  it("has its proofs' links, and every other way to them, refused", async () => {
    const proof = await addProof();
    const link = `${entryPath()}/proofs/${proof.id}/link`;
    ok(await get(admin, link));
    ok(await del(admin, entryPath()));
    for (const res of [
      await get(admin, link),
      await del(admin, `${entryPath()}/proofs/${proof.id}`),
      await post(admin, `${entryPath()}/proofs/signature`),
      await post(admin, `${entryPath()}/proofs`, { publicId: proof.publicId }),
    ]) {
      expect(res.status).toBe(404);
      expect(JSON.stringify(res.body)).not.toContain('cloudinary');
    }
    expect(JSON.stringify((await get(admin, budgetPath())).body)).not.toContain(proof.id);
    expect(await statusOf(proof.publicId)).toBe('ATTACHED');
  });

  it('a proof removed by itself still goes at once', async () => {
    const proof = await addProof();
    ok(await del(admin, `${entryPath()}/proofs/${proof.id}`));
    expect(await statusOf(proof.publicId)).toBe('DELETE_REQUESTED');
    ok(await del(admin, entryPath()));
    // It isn't what a restore would call removed after 30 days.
    expect((await post(admin, `${entryPath()}/restore`)).body.data.entry).toMatchObject({ proofs: [], proofsRemovedAt: null });
  });
});

describe('an activity deleted', () => {
  it('and restored within 30 days has its proofs; an entry deleted before it keeps its own date', async () => {
    const live = await addProof();
    const earlier = await addEntry(admin, activityId);
    const earlierProof = await addProof(entryPath(earlier));
    ok(await del(admin, entryPath(earlier)));
    const ownDate = new Date(Date.now() + 20 * DAY);
    await prisma.activityBudgetProof.update({ where: { id: earlierProof.id }, data: { removeAt: ownDate } });

    const since = Date.now();
    // By someone who manages it and doesn't see its money.
    ok(await del(eventAdmin, `/api/activities/${activityId}`));
    await expectIn30Days(live.id, since);
    expect(await removeAt(earlierProof.id)).toEqual(ownDate);
    expect((await get(admin, `${entryPath()}/proofs/${live.id}/link`)).status).toBe(404);

    const restored = await post(eventAdmin, `/api/activities/${activityId}/restore`);
    ok(restored);
    expect(JSON.stringify(restored.body)).not.toMatch(/proof|budgetSummary/i);
    expect(await removeAt(live.id)).toBeNull();
    expect(await removeAt(earlierProof.id)).toEqual(ownDate);
    ok(await get(admin, `${entryPath()}/proofs/${live.id}/link`));
    expect(proofIds((await post(admin, `${entryPath(earlier)}/restore`)).body.data.entry)).toEqual([earlierProof.id]);
  });

  it('for 30 days has every proof removed once; restored, its entries say so', async () => {
    const other = await addEntry(admin, activityId);
    const proofs = [await addProof(), await addProof(entryPath(other))];
    ok(await del(admin, `/api/activities/${activityId}`));
    await makeDue(...proofs.map((p) => p.id));
    await runStorageSweep();
    await runStorageSweep();
    expect(proofs.map((p) => timesDestroyed(p.publicId))).toEqual([1, 1]);
    expect(await expired()).toHaveLength(1);

    ok(await post(admin, `/api/activities/${activityId}/restore`));
    const { entries } = (await get(admin, budgetPath())).body.data;
    expect(entries).toHaveLength(2);
    for (const entry of entries) expect(entry).toMatchObject({ proofs: [], proofsRemovedAt: expect.any(String) });
  });

  it("goes for an event's own too, with its event", async () => {
    const created = await post(admin, '/api/events', { name: 'Jazz Night', hostName: 'Us' });
    const eventId = created.body.data.id as string;
    const { id } = await activityOfEvent(eventId);
    const entry = await addEntry(admin, id);
    const proof = await addProof(entryPath(entry, id));
    const since = Date.now();
    ok(await del(admin, `/api/events/${eventId}`));
    await expectIn30Days(proof.id, since);
    expect(await statusOf(proof.publicId)).toBe('ATTACHED');
    ok(await post(superAdmin, `/api/events/${eventId}/reactivate`));
    expect(await removeAt(proof.id)).toBeNull();
    ok(await get(admin, `${entryPath(entry, id)}/proofs/${proof.id}/link`));
  });
});

describe('the sweep', () => {
  it("waits for a change to the activity, so it can't cross a restore", async () => {
    const proof = await addProof();
    ok(await del(admin, entryPath()));
    await makeDue(proof.id);
    const gone = async () => (await statusOf(proof.publicId)) !== 'ATTACHED';
    const { early, result } = await whileHolding('Activity', activityId, () => sweepDueProofs(), gone);
    expect([early, result, await gone()]).toEqual([false, 1, true]);
  });

  it('gets past an activity that fails, and has it another time', async () => {
    const second = await makeActivity(admin);
    const secondEntry = await addEntry(admin, second);
    const proofs = [await addProof(), await addProof(entryPath(secondEntry, second))];
    ok(await del(admin, entryPath()));
    ok(await del(admin, entryPath(secondEntry, second)));
    await makeDue(...proofs.map((p) => p.id));

    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    vi.spyOn(storedFileService, 'requestDeletion').mockRejectedValueOnce(new Error('database away'));
    expect(await sweepDueProofs()).toBe(1);
    expect((await Promise.all(proofs.map((p) => statusOf(p.publicId)))).sort()).toEqual(['ATTACHED', 'DELETE_REQUESTED']);
    expect(await sweepDueProofs()).toBe(1);
    expect(await Promise.all(proofs.map((p) => statusOf(p.publicId)))).toEqual(['DELETE_REQUESTED', 'DELETE_REQUESTED']);
  });
});

it('the migration starts the 30 days of what was deleted before it, and of nothing else', async () => {
  const deletedActivity = await makeActivity(admin);
  const itsEntry = await addEntry(admin, deletedActivity);
  const [live, old] = [await addProof(), await addProof(entryPath(itsEntry, deletedActivity))];
  await prisma.activity.update({ where: { id: deletedActivity }, data: { isArchived: true } });
  expect(await removeAt(old.id)).toBeNull();

  const sql = readFileSync('prisma/migrations/20261228190000_eg_84_proof_retention/migration.sql', 'utf8');
  const since = Date.now();
  await prisma.$executeRawUnsafe(sql.slice(sql.indexOf('UPDATE "ActivityBudgetProof"')));
  const at = (await removeAt(old.id))!.getTime();
  // The database's clock, so a little either way.
  expect(Math.abs(at - (since + 30 * DAY))).toBeLessThan(60_000);
  expect(await removeAt(live.id)).toBeNull();
});
