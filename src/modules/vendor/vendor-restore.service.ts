import { type PlatformRole, type VendorRestoreRequestStatus } from '@prisma/client';
import { HttpError } from '../../shared/errors/http-error.js';
import { sendEmail } from '../../shared/messaging/email.engine.js';
import { adminAuditService } from '../admin-audit/admin-audit.service.js';
import { ADMIN_AUDIT_ACTIONS } from '../admin-audit/admin-audit.types.js';
import { vendorRepository } from './vendor.repository.js';
import { vendorRestoreRepository, type RequestPageCursor } from './vendor-restore.repository.js';
import { buildVendorRestoreDecisionEmail, buildVendorRestoreRequestEmail } from './vendor-restore-email.util.js';
import { assertVendorSpaceRestorable, vendorSpaceRestoreCheck } from './vendor-tier-enforcement.util.js';
import { RESTORE_REQUEST_TEXT_MAX_LENGTH, VENDOR_ERROR_CODES as CODES } from './vendor.types.js';

// ─────────────────────────────────────────
//  RESTORING AN ARCHIVED VENDOR SPACE
//
//  Archiving stays the tenant's (DELETE /api/vendors/:id). Restoring is the
//  super admin's, as for an archived event: a tenant admin, an event admin
//  or one of the space's vendors ASKS (one pending request per space; the
//  admin address is emailed), and a super admin approves or rejects it (the
//  person who asked is emailed either way), or restores a space directly.
//
//  Held to the plan exactly as creating a space is: the vendorMarketplace
//  gate and maxVendorSpaces, 403 in the shared wording
//  (assertVendorSpaceRestorable), under the same vendor-space lock creating
//  takes, so a create and a restore at once can't both pass a limit only one
//  fits. Checked when asked (worded for the tenant) and again when restored
//  (worded for the organisation). Restoring leaves isActive as it was.
//
//  Only the super admin's decisions are audit-logged (one entry each); a
//  tenant's requests, cancellations and refusals are not (Levy, 2026-12-13).
// ─────────────────────────────────────────

const PAGE_DEFAULT = 20;
const PAGE_MAX = 100;
const ALREADY_ACTIVE = 'This vendor space is already active.';

export interface RestoreActor {
  id: string;
  role: PlatformRole;
  tenantId: string | null;
}

const notFound = (): HttpError => new HttpError(404, 'Vendor space not found');
const requestNotFound = (message = 'Restore request not found'): HttpError => new HttpError(404, message, CODES.RESTORE_REQUEST_NOT_FOUND);
const alreadyResolved = (): HttpError => new HttpError(409, 'This restore request has already been decided.', CODES.RESTORE_REQUEST_ALREADY_RESOLVED);
const notArchived = (): HttpError => new HttpError(409, ALREADY_ACTIVE, CODES.SPACE_NOT_ARCHIVED);

// Plain text, control characters out, at most RESTORE_REQUEST_TEXT_MAX_LENGTH.
const text = (value: unknown, field: string, required = false): string | null => {
  if (value === undefined || value === null) {
    if (required) throw new HttpError(422, `Write a ${field}.`, CODES.RESTORE_REQUEST_INVALID);
    return null;
  }
  if (typeof value !== 'string') throw new HttpError(422, `The ${field} must be plain text.`, CODES.RESTORE_REQUEST_INVALID);
  const cleaned = value.replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ').trim();
  if (required && !cleaned) throw new HttpError(422, `Write a ${field}.`, CODES.RESTORE_REQUEST_INVALID);
  if (cleaned.length > RESTORE_REQUEST_TEXT_MAX_LENGTH) {
    throw new HttpError(422, `The ${field} can be at most ${RESTORE_REQUEST_TEXT_MAX_LENGTH} characters.`, CODES.RESTORE_REQUEST_INVALID);
  }
  return cleaned || null;
};

const bodyOf = (body: unknown): Record<string, unknown> => (body && typeof body === 'object' ? (body as Record<string, unknown>) : {});

// A space the caller may ask about: one of their organisation's, archived
// or not; a vendor only one they are a member of. 404 otherwise, the same as
// a space that doesn't exist. (The routes admit tenant admins, event admins
// and vendors only.)
const spaceForRequester = async (id: string, actor: RestoreActor) => {
  const space = await vendorRepository.findSpaceRow(id);
  if (!space || !space.tenantId || !actor.tenantId || space.tenantId !== actor.tenantId) throw notFound();
  // A vendor: the vendor admin rule (linked, own organisation; archived too).
  if (actor.role === 'EVENT_VENDOR' && !(await vendorRepository.findSpaceForVendorAdmin(id, actor, true))) throw notFound();
  return { ...space, tenantId: space.tenantId };
};

const parseStatus = (value: unknown): VendorRestoreRequestStatus | 'ALL' => {
  if (value === undefined) return 'PENDING';
  if (value === 'ALL' || value === 'PENDING' || value === 'APPROVED' || value === 'REJECTED' || value === 'CANCELLED') return value;
  throw new HttpError(400, 'status must be PENDING, APPROVED, REJECTED, CANCELLED, or ALL');
};

const parseLimit = (value: unknown): number => {
  if (value === undefined) return PAGE_DEFAULT;
  const n = Number(value);
  if (!Number.isInteger(n) || n < 1) throw new HttpError(400, 'limit must be a whole number between 1 and 100');
  return Math.min(n, PAGE_MAX);
};

const decodeCursor = (value: unknown): RequestPageCursor | null => {
  if (value === undefined) return null;
  if (typeof value !== 'string' || value.length > 500) throw new HttpError(400, 'cursor is invalid');
  try {
    const decoded = JSON.parse(Buffer.from(value, 'base64url').toString('utf8')) as { date?: unknown; id?: unknown };
    if (typeof decoded.date !== 'string' || Number.isNaN(new Date(decoded.date).getTime()) || typeof decoded.id !== 'string') throw new Error('invalid');
    return { date: new Date(decoded.date), id: decoded.id };
  } catch {
    throw new HttpError(400, 'cursor is invalid');
  }
};

const encodeCursor = (date: Date, id: string): string => Buffer.from(JSON.stringify({ date: date.toISOString(), id })).toString('base64url');

// The person who asked, told of the decision. A failed email never undoes
// it; the response says whether it went.
const emailDecision = async (
  request: NonNullable<Awaited<ReturnType<typeof vendorRestoreRepository.findById>>>,
  approved: boolean,
  note: string | null
): Promise<boolean> => {
  const result = await sendEmail(
    buildVendorRestoreDecisionEmail({
      to: request.requestedBy.email,
      requesterName: request.requestedBy.username,
      organisationName: request.tenant.name,
      spaceName: request.vendorSpace.name,
      approved,
      note,
    })
  );
  if (!result.ok) console.error(`[vendor restore] the decision email for request ${request.id} failed: ${result.reason}`);
  return result.ok;
};

export const vendorRestoreService = {
  // ── The tenant's side ───────────────────

  // GET /api/vendors/:id/restore-eligibility: whether restoring it would
  // fit the plan now, with the refusal's own words when it wouldn't.
  eligibility: async (id: string, actor: RestoreActor) => {
    const space = await spaceForRequester(id, actor);
    const check = await vendorSpaceRestoreCheck(space.tenantId, 'tenant');
    if (!space.isArchived) {
      return { ...check, canRestore: false, resultingActiveVendorSpaces: check.activeVendorSpaces, message: ALREADY_ACTIVE };
    }
    return { ...check, resultingActiveVendorSpaces: check.activeVendorSpaces + 1 };
  },

  // POST /api/vendors/:id/restore-request { message? }. Already pending:
  // that one, 200, no email. New: 201, the admin address emailed
  // (adminNotified). Refused when restoring it wouldn't fit the plan now
  // (403, the plan's wording), so nobody waits on a request that can't be
  // approved.
  request: async (id: string, actor: RestoreActor, body: unknown) => {
    const message = text(bodyOf(body)['message'], 'message');
    const initial = await spaceForRequester(id, actor);
    if (!initial.isArchived) throw notArchived();

    const outcome = await vendorRestoreRepository.withTransaction(async (tx) => {
      await vendorRepository.lockVendorSpaces(tx, initial.tenantId);
      const space = await vendorRepository.findSpaceRow(id, tx);
      if (!space || space.tenantId !== initial.tenantId) throw notFound();
      if (!space.isArchived) throw notArchived();
      const pending = await vendorRestoreRepository.findPending(id, tx);
      if (pending) return { request: pending, created: false as const };
      await assertVendorSpaceRestorable(initial.tenantId, 'tenant', tx);
      const created = await vendorRestoreRepository.create(tx, { vendorSpaceId: id, tenantId: initial.tenantId, requestedById: actor.id, requestMessage: message });
      return { request: created, created: true as const };
    });

    if (!outcome.created) return { request: outcome.request, created: false };
    const { vendorSpace, tenant, requestedBy, ...request } = outcome.request;
    const email = buildVendorRestoreRequestEmail({
      organisationName: tenant.name,
      spaceName: vendorSpace.name,
      requesterName: requestedBy.username,
      requesterEmail: requestedBy.email,
      message,
    });
    const sent = email ? await sendEmail(email) : { ok: false as const, reason: 'no admin address (ADMIN_EMAIL) is set' };
    if (!sent.ok) console.error(`[vendor restore] the email for request ${request.id} failed: ${sent.reason}`);
    return { request: { ...request, adminNotified: sent.ok }, created: true };
  },

  // POST /api/vendors/:id/cancel-restore-request: the pending request,
  // cancelled. A vendor only cancels one they asked for themselves.
  cancel: async (id: string, actor: RestoreActor) => {
    const space = await spaceForRequester(id, actor);
    return vendorRestoreRepository.withTransaction(async (tx) => {
      await vendorRepository.lockVendorSpaces(tx, space.tenantId);
      const pending = await vendorRestoreRepository.findPending(id, tx);
      if (!pending || (actor.role === 'EVENT_VENDOR' && pending.requestedById !== actor.id)) throw requestNotFound('No pending restore request to cancel');
      if (!(await vendorRestoreRepository.resolve(tx, pending.id, { status: 'CANCELLED', resolvedById: actor.id, resolvedAt: new Date() }))) {
        throw requestNotFound('No pending restore request to cancel');
      }
      return { requestId: pending.id, status: 'CANCELLED' as const };
    });
  },

  // ── The super admin's side ──────────────

  pendingCount: () => vendorRestoreRepository.pendingCount(),

  // GET /api/admin/vendor-restore-requests?status=&cursor=&limit=. Each row
  // with whether restoring would fit its organisation's plan now (one check
  // per organisation on the page).
  list: async (query: { status?: unknown; cursor?: unknown; limit?: unknown }) => {
    const status = parseStatus(query.status);
    const limit = parseLimit(query.limit);
    const cursor = decodeCursor(query.cursor);
    const { rows, dateField } = await vendorRestoreRepository.findPage(status, cursor, limit + 1);
    const hasMore = rows.length > limit;
    const page = hasMore ? rows.slice(0, limit) : rows;
    const checks = new Map<string, Awaited<ReturnType<typeof vendorSpaceRestoreCheck>>>();
    for (const tenantId of new Set(page.map((row) => row.tenantId))) checks.set(tenantId, await vendorSpaceRestoreCheck(tenantId, 'superAdmin'));
    const items = page.map((row) => {
      const check = checks.get(row.tenantId)!;
      return { ...row, eligibility: { ...check, resultingActiveVendorSpaces: check.activeVendorSpaces + 1 } };
    });
    const last = page.at(-1);
    return { items, nextCursor: hasMore && last ? encodeCursor(last[dateField] ?? last.createdAt, last.id) : null };
  },

  get: async (requestId: string) => {
    const request = await vendorRestoreRepository.findDetail(requestId);
    if (!request) throw requestNotFound();
    const check = await vendorSpaceRestoreCheck(request.tenantId, 'superAdmin');
    return {
      ...request,
      eligibility: { ...check, resultingActiveVendorSpaces: check.activeVendorSpaces + 1 },
      auditLog: await vendorRestoreRepository.findDecisionAudit(requestId),
    };
  },

  // POST /api/admin/vendor-restore-requests/:id/approve { note? }: the space
  // restored and the request approved together, under the vendor-space
  // lock, held to the plan (403, worded for the organisation). One audit
  // entry. The person who asked is emailed (requesterNotified).
  approve: async (requestId: string, actor: RestoreActor, body: unknown) => {
    const note = text(bodyOf(body)['note'], 'note');
    const request = await vendorRestoreRepository.findById(requestId);
    if (!request) throw requestNotFound();
    if (request.status !== 'PENDING') throw alreadyResolved();

    const result = await vendorRestoreRepository.withTransaction(async (tx) => {
      await vendorRepository.lockVendorSpaces(tx, request.tenantId);
      const space = await vendorRepository.findSpaceRow(request.vendorSpaceId, tx);
      if (!space || space.tenantId !== request.tenantId) throw notFound();
      if (!space.isArchived) throw notArchived();
      const activeBefore = await vendorRepository.countActiveSpacesForTenant(request.tenantId, tx);
      await assertVendorSpaceRestorable(request.tenantId, 'superAdmin', tx);
      const now = new Date();
      if (!(await vendorRestoreRepository.resolve(tx, requestId, { status: 'APPROVED', resolvedById: actor.id, resolvedAt: now, resolutionNote: note }))) {
        throw alreadyResolved();
      }
      if (!(await vendorRepository.restoreSpace(tx, space.id, actor.id))) throw notArchived();
      await adminAuditService.record(
        {
          actorUserId: actor.id,
          tenantId: request.tenantId,
          action: ADMIN_AUDIT_ACTIONS.VENDOR_RESTORE_REQUEST_APPROVED,
          details: { requestId, vendorSpaceId: space.id, activeCountBefore: activeBefore, ...(note ? { note } : {}) },
        },
        tx
      );
      return { requestId, status: 'APPROVED' as const, vendorSpace: { id: space.id, isArchived: false } };
    });
    return { ...result, requesterNotified: await emailDecision(request, true, note) };
  },

  // POST /api/admin/vendor-restore-requests/:id/reject { reason }: one audit
  // entry; the person who asked is emailed the reason (requesterNotified).
  reject: async (requestId: string, actor: RestoreActor, body: unknown) => {
    const reason = text(bodyOf(body)['reason'], 'reason', true)!;
    const request = await vendorRestoreRepository.findById(requestId);
    if (!request) throw requestNotFound();
    if (request.status !== 'PENDING') throw alreadyResolved();
    await vendorRestoreRepository.withTransaction(async (tx) => {
      if (!(await vendorRestoreRepository.resolve(tx, requestId, { status: 'REJECTED', resolvedById: actor.id, resolvedAt: new Date(), rejectionReason: reason }))) {
        throw alreadyResolved();
      }
      await adminAuditService.record(
        {
          actorUserId: actor.id,
          tenantId: request.tenantId,
          action: ADMIN_AUDIT_ACTIONS.VENDOR_RESTORE_REQUEST_REJECTED,
          details: { requestId, vendorSpaceId: request.vendorSpaceId, reason },
        },
        tx
      );
    });
    return { requestId, status: 'REJECTED' as const, rejectionReason: reason, requesterNotified: await emailDecision(request, false, reason) };
  },

  // POST /api/admin/vendors/:id/reactivate: a super admin restores a space
  // directly, held to the plan the same way. A pending request for it is
  // approved with it (and its asker emailed). One audit entry,
  // VENDOR_SPACE_RESTORED. A platform-level space (no organisation) has no
  // plan to check.
  reactivateByAdmin: async (id: string, actor: RestoreActor) => {
    const space = await vendorRepository.findSpaceRow(id);
    if (!space) throw notFound();
    if (!space.isArchived) throw notArchived();
    const pending = await vendorRestoreRepository.findPending(id);

    await vendorRestoreRepository.withTransaction(async (tx) => {
      if (space.tenantId) {
        await vendorRepository.lockVendorSpaces(tx, space.tenantId);
        await assertVendorSpaceRestorable(space.tenantId, 'superAdmin', tx);
      }
      if (!(await vendorRepository.restoreSpace(tx, id, actor.id))) throw notArchived();
      const now = new Date();
      const approvedPending = pending ? await vendorRestoreRepository.resolve(tx, pending.id, { status: 'APPROVED', resolvedById: actor.id, resolvedAt: now }) : false;
      await adminAuditService.record(
        {
          actorUserId: actor.id,
          tenantId: space.tenantId,
          action: ADMIN_AUDIT_ACTIONS.VENDOR_SPACE_RESTORED,
          details: { vendorSpaceId: id, ...(approvedPending && pending ? { requestId: pending.id } : {}) },
        },
        tx
      );
      return approvedPending;
    }).then(async (approvedPending) => {
      if (approvedPending && pending) {
        const request = await vendorRestoreRepository.findById(pending.id);
        if (request) await emailDecision(request, true, null);
      }
    });
    return vendorRepository.findSpaceRow(id);
  },

  // GET /api/admin/vendors/:id: one space, archived or not, with its
  // organisation's count and limit and any pending request.
  adminVendor: async (id: string) => {
    const space = await vendorRestoreRepository.findSpaceForAdmin(id);
    if (!space) throw notFound();
    const check = space.tenantId ? await vendorSpaceRestoreCheck(space.tenantId, 'superAdmin') : null;
    const { restoreRequests, ...rest } = space;
    return {
      ...rest,
      activeVendorSpaces: check?.activeVendorSpaces ?? null,
      maximumVendorSpaces: check?.maximumVendorSpaces ?? null,
      pendingRestoreRequest: restoreRequests[0] ?? null,
    };
  },
};
