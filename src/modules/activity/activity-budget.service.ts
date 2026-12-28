import { type Prisma } from '@prisma/client';
import prisma from '../../shared/prisma/prisma.client.js';
import { HttpError } from '../../shared/errors/http-error.js';
import { buildAuthenticatedImageDownloadUrl } from '../../shared/cloudinary/cloudinary-private-asset.util.js';
import { dateOnly } from '../event-calendar/event-calendar.service.js';
import { cleanFileName } from '../guest-document/guest-document-content.util.js';
import { storedFileService } from '../storage/stored-file.service.js';
import { ACTIVITY_PROOF_ALLOWED_FORMATS } from '../upload/upload-constants.js';
import { type UploadSignatureResponse } from '../upload/upload.types.js';
import { payableSpacesWhere, visibleActivitiesWhere, type ActivityScope } from './activity-access.util.js';
import { recordActivityChange, type ActivityAuditAction } from './activity-audit.js';
import { assertVatWithin, readBudgetEntryInput, readPlannedTotal, requireWholeEntry, type Counterparty } from './activity-budget-input.util.js';
import { activityBudgetRepository, type BudgetEntryFields, type BudgetEntryRow } from './activity-budget.repository.js';
import { compareCategories, moneyTotals, totalsByCategory } from './activity-budget-totals.util.js';
import {
  BUDGET_ERROR_CODES,
  BUDGET_LIMITS,
  PROOF_LINK_TTL_MS,
  type ActivityBudgetView,
  type BudgetEntryChange,
  type BudgetEntryView,
  type MoneyCategoryView,
} from './activity-budget.types.js';
import { readBody } from './activity-input.util.js';
import { removeProofs, settleProofs } from './activity-proof-retention.js';
import { activityRepository, type ActivityDetailRow } from './activity.repository.js';
import { notFound, permissionsOf, resolveCaller } from './activity.service.js';
import { ACTIVITY_ERROR_CODES, type ActivityActor } from './activity.types.js';

// ─────────────────────────────────────────
//  AN ACTIVITY'S BUDGET (EG-84, Round 4; docs/changelog/*-eg-84-budgets.md)
//
//  - Every read and write asks canSeeMoney (activity-access.util.ts) of the
//    activity as it is now: whoever sees its money may change it, and nobody
//    else learns there is any. An activity they don't see is a 404; one they
//    see without its money, the same 403 whatever its budget holds.
//  - Every write holds the activity's row, so losing access and a write take
//    turns, and is recorded with `money` (activity-audit.ts). It never
//    changes the activity itself, whose updatedAt others are shown.
//  - Proofs go from the browser to Cloudinary, signed for one entry, as
//    AUTHENTICATED files: no address opens one without a signature. The only
//    way to read one is a 5-minute link, minted per view. Removing a proof
//    requests its file's deletion (storage-deletion.worker.ts); a deleted
//    entry's are kept 30 days, for a restore (activity-proof-retention.ts).
// ─────────────────────────────────────────

const requireMoney = (scope: ActivityScope, row: ActivityDetailRow): void => {
  if (!permissionsOf(scope, row).canSeeMoney) {
    throw new HttpError(403, "You can see this activity, but not its money.", ACTIVITY_ERROR_CODES.MONEY_NOT_ALLOWED);
  }
};

const requireEntry = (entry: BudgetEntryRow | null): BudgetEntryRow => {
  if (!entry || entry.isArchived) throw new HttpError(404, 'Budget entry not found');
  return entry;
};

export const categoryView = (row: { id: string; tenantId: string | null; name: string; direction: MoneyCategoryView['direction']; isArchived: boolean }): MoneyCategoryView => ({
  id: row.id,
  name: row.name,
  direction: row.direction,
  isBuiltIn: row.tenantId === null,
  isArchived: row.isArchived,
});

const entryView = (row: BudgetEntryRow): BudgetEntryView => {
  const counterpartyName = row.counterpartySpace?.name ?? row.counterpartyName;
  return {
    id: row.id,
    direction: row.direction,
    status: row.status,
    category: { id: row.category.id, name: row.category.name },
    description: row.description,
    amount: row.amountCents,
    vat: row.vatCents,
    date: dateOnly(row.date),
    counterparty: counterpartyName === null ? null : { vendorSpaceId: row.counterpartySpaceId, name: counterpartyName },
    todo: row.todo && !row.todo.isArchived ? { id: row.todo.id, title: row.todo.title } : null,
    createdBy: { userId: row.createdByUser.id, name: row.createdByUser.username },
    proofs: row.proofs.map((p) => ({ id: p.id, fileName: p.fileName, format: p.storedFile.format, sizeBytes: p.storedFile.bytes, uploadedAt: p.createdAt })),
    proofsRemovedAt: row.proofsRemovedAt,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
};

const budgetView = async (db: Prisma.TransactionClient | typeof prisma, scope: ActivityScope, activityId: string): Promise<ActivityBudgetView> => {
  const plannedTotal = await activityBudgetRepository.findPlannedTotal(db, activityId);
  const entries = await activityBudgetRepository.findEntries(db, activityId);
  const categories = await activityBudgetRepository.findCategories(db, scope.tenantId, false);
  const vendors = await activityBudgetRepository.findPayableSpaces(db, payableSpacesWhere(scope));
  const todos = await activityBudgetRepository.findTodos(db, activityId);
  const totals = moneyTotals(entries);
  return {
    activityId,
    currency: 'ZAR',
    plannedTotal,
    againstPlannedTotal: plannedTotal === null ? null : { paid: totals.out.paid, committed: totals.out.total, remaining: plannedTotal - totals.out.total },
    totals,
    byCategory: totalsByCategory(entries),
    entries: entries.map(entryView),
    options: {
      categories: categories.sort(compareCategories).map(categoryView),
      vendors: vendors.map((v) => ({ vendorSpaceId: v.id, name: v.name })),
      todos,
    },
  };
};

const fieldsOf = (row: BudgetEntryRow): BudgetEntryFields => ({
  direction: row.direction,
  status: row.status,
  categoryId: row.category.id,
  description: row.description,
  amountCents: row.amountCents,
  vatCents: row.vatCents,
  date: row.date,
  counterpartySpaceId: row.counterpartySpaceId,
  counterpartyName: row.counterpartyName,
  todoId: row.todoId,
});

const counterpartyFields = (counterparty: Counterparty | null | undefined) => ({
  counterpartySpaceId: counterparty && 'vendorSpaceId' in counterparty ? counterparty.vendorSpaceId : null,
  counterpartyName: counterparty && 'name' in counterparty ? counterparty.name : null,
});

// What the history keeps of an entry; with its files, when it is deleted or
// restored.
const entryRecord = (id: string, fields: BudgetEntryFields) => ({ entryId: id, ...fields, date: dateOnly(fields.date) });
const wholeRecord = (row: BudgetEntryRow) => ({ ...entryRecord(row.id, fieldsOf(row)), proofs: row.proofs.map((p) => p.fileName) });

// The category, the vendor and the to-do, judged only when they change: an
// entry keeps one archived since, or one an admin chose that this caller
// couldn't.
const assertNames = async (tx: Prisma.TransactionClient, scope: ActivityScope, activityId: string, next: BudgetEntryFields, before: BudgetEntryFields | null): Promise<void> => {
  if (next.categoryId !== before?.categoryId) {
    const category = await activityBudgetRepository.findCategory(tx, scope.tenantId, next.categoryId);
    if (!category || category.isArchived) throw new HttpError(404, 'Category not found');
  }
  if (next.counterpartySpaceId !== null && next.counterpartySpaceId !== before?.counterpartySpaceId) {
    const [space] = await activityBudgetRepository.findPayableSpaces(tx, { AND: [{ id: next.counterpartySpaceId }, payableSpacesWhere(scope)] });
    if (!space) throw new HttpError(404, 'Vendor not found');
  }
  if (next.todoId !== null && next.todoId !== before?.todoId) {
    const [todo] = await activityBudgetRepository.findTodos(tx, activityId, next.todoId);
    if (!todo) throw new HttpError(404, 'To-do not found', ACTIVITY_ERROR_CODES.TODO_NOT_FOUND);
  }
};

// The activity as this caller sees it, once they are known to see its money.
const readWithMoney = async (id: string, actor: ActivityActor): Promise<ActivityScope> => {
  const { scope } = await resolveCaller(actor);
  const row = await activityRepository.findOne(id, visibleActivitiesWhere(scope));
  if (!row) throw notFound();
  requireMoney(scope, row);
  return scope;
};

type Audit = (action: ActivityAuditAction, before: unknown, after: unknown) => Promise<void>;

// One change to one budget, under the activity's lock. apply returns the id
// of the entry it changed, if any.
const change = async (
  activityId: string,
  actor: ActivityActor,
  apply: (tx: Prisma.TransactionClient, scope: ActivityScope, audit: Audit) => Promise<string | null>
): Promise<BudgetEntryChange> => {
  const { scope } = await resolveCaller(actor);
  return activityRepository.withLock(activityId, async (tx) => {
    const row = await activityRepository.findOne(activityId, visibleActivitiesWhere(scope), tx);
    if (!row) throw notFound();
    requireMoney(scope, row);
    const entryId = await apply(tx, scope, (action, before, after) =>
      recordActivityChange(tx, { tenantId: scope.tenantId, activityId, actorUserId: actor.userId, action, before, after })
    );
    const budget = await budgetView(tx, scope, activityId);
    return { entry: budget.entries.find((e) => e.id === entryId) ?? null, budget };
  });
};

const proofLimit = (entry: BudgetEntryRow): void => {
  if (entry.proofs.length >= BUDGET_LIMITS.proofsPerEntry) {
    throw new HttpError(409, `An entry can have at most ${BUDGET_LIMITS.proofsPerEntry} files. Remove one to add another.`, BUDGET_ERROR_CODES.PROOF_LIMIT);
  }
};

type ProofFormat = 'pdf' | 'jpg' | 'png';
const isProofFormat = (format: string | null): format is ProofFormat => format !== null && ACTIVITY_PROOF_ALLOWED_FORMATS.split(',').includes(format);

export const activityBudgetService = {
  // GET /api/activities/:id/budget
  get: async (activityId: string, actor: ActivityActor): Promise<ActivityBudgetView> =>
    budgetView(prisma, await readWithMoney(activityId, actor), activityId),

  // PUT /api/activities/:id/budget { plannedTotal }: null takes it away.
  setPlannedTotal: async (activityId: string, actor: ActivityActor, body: unknown): Promise<ActivityBudgetView> =>
    (
      await change(activityId, actor, async (tx, _scope, audit) => {
        const plannedTotal = readPlannedTotal(body);
        const before = await activityBudgetRepository.findPlannedTotal(tx, activityId);
        if (plannedTotal !== before) {
          await activityBudgetRepository.setPlannedTotal(tx, activityId, plannedTotal, actor.userId);
          await audit('BUDGET_SET', { plannedTotal: before }, { plannedTotal });
        }
        return null;
      })
    ).budget,

  // POST /api/activities/:id/budget/entries
  addEntry: (activityId: string, actor: ActivityActor, body: unknown): Promise<BudgetEntryChange> =>
    change(activityId, actor, async (tx, scope, audit) => {
      const input = readBudgetEntryInput(body);
      const fields: BudgetEntryFields = { ...requireWholeEntry(input), ...counterpartyFields(input.counterparty) };
      assertVatWithin(fields.amountCents, fields.vatCents);
      await assertNames(tx, scope, activityId, fields, null);
      const { id } = await activityBudgetRepository.createEntry(tx, activityId, actor.userId, fields);
      await audit('BUDGET_ENTRY_ADDED', null, entryRecord(id, fields));
      return id;
    }),

  // PUT /api/activities/:id/budget/entries/:entryId: what is sent changes.
  updateEntry: (activityId: string, entryId: string, actor: ActivityActor, body: unknown): Promise<BudgetEntryChange> =>
    change(activityId, actor, async (tx, scope, audit) => {
      const before = fieldsOf(requireEntry(await activityBudgetRepository.findEntry(tx, activityId, entryId)));
      const { counterparty, ...sent } = readBudgetEntryInput(body);
      const fields: BudgetEntryFields = { ...before, ...sent, ...(counterparty !== undefined && counterpartyFields(counterparty)) };
      assertVatWithin(fields.amountCents, fields.vatCents);
      await assertNames(tx, scope, activityId, fields, before);
      const [was, is] = [entryRecord(entryId, before), entryRecord(entryId, fields)];
      if (JSON.stringify(was) !== JSON.stringify(is)) {
        await activityBudgetRepository.updateEntry(tx, entryId, actor.userId, fields);
        await audit('BUDGET_ENTRY_UPDATED', was, is);
      }
      return entryId;
    }),

  // DELETE .../entries/:entryId (soft) and POST .../restore. Restored within
  // 30 days it has its files again; later it has none, and proofsRemovedAt
  // says when they went.
  deleteEntry: (activityId: string, entryId: string, actor: ActivityActor): Promise<BudgetEntryChange> =>
    change(activityId, actor, async (tx, _scope, audit) => {
      const entry = requireEntry(await activityBudgetRepository.findEntry(tx, activityId, entryId));
      await activityBudgetRepository.updateEntry(tx, entryId, actor.userId, { isArchived: true });
      await settleProofs(tx, activityId);
      await audit('BUDGET_ENTRY_DELETED', wholeRecord(entry), null);
      return null;
    }),

  restoreEntry: (activityId: string, entryId: string, actor: ActivityActor): Promise<BudgetEntryChange> =>
    change(activityId, actor, async (tx, _scope, audit) => {
      const entry = await activityBudgetRepository.findEntry(tx, activityId, entryId);
      if (!entry) throw new HttpError(404, 'Budget entry not found');
      if (entry.isArchived) {
        await activityBudgetRepository.updateEntry(tx, entryId, actor.userId, { isArchived: false });
        await settleProofs(tx, activityId);
        await audit('BUDGET_ENTRY_RESTORED', null, wholeRecord(requireEntry(await activityBudgetRepository.findEntry(tx, activityId, entryId))));
      }
      return entryId;
    }),

  // ── Proofs ──

  // POST .../entries/:entryId/proofs/signature: what the browser sends to
  // Cloudinary with the file, every field exactly as given (params).
  signProof: async (activityId: string, entryId: string, actor: ActivityActor): Promise<UploadSignatureResponse> => {
    const scope = await readWithMoney(activityId, actor);
    proofLimit(requireEntry(await activityBudgetRepository.findEntry(prisma, activityId, entryId)));
    return storedFileService.signUpload({
      kind: 'ACTIVITY_PROOF',
      tenantId: scope.tenantId,
      eventId: null,
      activityEntry: { id: entryId, activityId },
      uploadedBy: { userId: actor.userId },
    });
  },

  // POST .../entries/:entryId/proofs { publicId, fileName }: the file just
  // uploaded. Cloudinary is asked about it before the activity is held.
  addProof: async (activityId: string, entryId: string, actor: ActivityActor, body: unknown): Promise<BudgetEntryChange> => {
    const scope = await readWithMoney(activityId, actor);
    requireEntry(await activityBudgetRepository.findEntry(prisma, activityId, entryId));
    const input = readBody(body);
    const { file, image } = await storedFileService.acceptUpload({
      publicId: input['publicId'],
      kind: 'ACTIVITY_PROOF',
      resourceType: 'IMAGE',
      tenantId: scope.tenantId,
      eventId: null,
      activityEntryId: entryId,
      // For its format, as Cloudinary read it.
      measureImage: true,
      tooLarge: () => new HttpError(422, 'This file is too large. The most is 10 MB.', BUDGET_ERROR_CODES.PROOF_TOO_LARGE),
    });
    const format = image?.format ?? null;
    if (!isProofFormat(format)) {
      await storedFileService.requestDeletion(prisma, { id: file.id });
      throw new HttpError(422, "This file type can't be added. Use a PDF, JPG or PNG.", BUDGET_ERROR_CODES.PROOF_TYPE_NOT_ALLOWED);
    }
    const fileName = cleanFileName(typeof input['fileName'] === 'string' ? input['fileName'] : '', format);

    return change(activityId, actor, async (tx, _scope, audit) => {
      proofLimit(requireEntry(await activityBudgetRepository.findEntry(tx, activityId, entryId)));
      await storedFileService.attach(tx, file.id, { eventId: null });
      const proof = await activityBudgetRepository.addProof(tx, { entryId, storedFileId: file.id, fileName, uploadedByUserId: actor.userId });
      await audit('BUDGET_PROOF_ADDED', null, { entryId, proofId: proof.id, fileName });
      return entryId;
    });
  },

  // GET .../proofs/:proofId/link?download=true: a link that opens the file in
  // the browser, or with download=true saves it, and stops working after 5
  // minutes.
  getProofLink: async (activityId: string, entryId: string, proofId: string, actor: ActivityActor, query: { download?: unknown }, now: Date = new Date()) => {
    await readWithMoney(activityId, actor);
    const proof = requireEntry(await activityBudgetRepository.findEntry(prisma, activityId, entryId)).proofs.find((p) => p.id === proofId);
    if (!proof || !isProofFormat(proof.storedFile.format)) throw new HttpError(404, 'File not found');
    const expiresAt = new Date(now.getTime() + PROOF_LINK_TTL_MS);
    return {
      url: buildAuthenticatedImageDownloadUrl(proof.storedFile.publicId, proof.storedFile.format, { download: query.download === 'true' }, expiresAt, now),
      expiresAt,
      fileName: proof.fileName,
    };
  },

  // DELETE .../proofs/:proofId
  removeProof: (activityId: string, entryId: string, proofId: string, actor: ActivityActor): Promise<BudgetEntryChange> =>
    change(activityId, actor, async (tx, _scope, audit) => {
      const proof = requireEntry(await activityBudgetRepository.findEntry(tx, activityId, entryId)).proofs.find((p) => p.id === proofId);
      if (!proof) throw new HttpError(404, 'File not found');
      await removeProofs(tx, [{ id: proof.id, storedFileId: proof.storedFile.id }]);
      await audit('BUDGET_PROOF_REMOVED', { entryId, proofId, fileName: proof.fileName }, null);
      return entryId;
    }),
};
