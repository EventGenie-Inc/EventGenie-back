import { Prisma, type PlatformRole } from '@prisma/client';
import prisma from '../../shared/prisma/prisma.client.js';
import { HttpError } from '../../shared/errors/http-error.js';
import { vendorPageLinkFor } from '../../shared/utils/share-url.util.js';
import { tenantRepository } from '../tenant/tenant.repository.js';
import { resolveTenantPlan } from '../subscription-tier-config/effective-plan.util.js';
import { launchUnavailableMessage, tierRefusalMessage } from '../subscription-tier-config/tier-refusal-wording.util.js';
import { adminAuditService } from '../admin-audit/admin-audit.service.js';
import { ADMIN_AUDIT_ACTIONS } from '../admin-audit/admin-audit.types.js';
import { vendorRepository } from '../vendor/vendor.repository.js';
import { discoverVendor, livePageSlug, type PublicVendorListing } from '../vendor/vendor-discovery.js';
import { isPageSlugShaped, normalisePageSlug, pageSlugProblem, slugBaseFromName, slugCandidate, type PageSlugProblem } from './vendor-page-slug.util.js';

// ─────────────────────────────────────────
//  A VENDOR'S PUBLIC PAGE (Ticket 21, Round 1; Levy, 24 Dec)
//
//  A vendor space may have a public page, a small website at
//  go.e-velope.co.za/v/<name> (the share host; the app's own page is
//  www.e-velope.co.za/v/<name>). A premium plan setting, vendorPublicPage.
//
//  THE SETTINGS (signed in: a tenant admin of the space's organisation, one
//  of the space's own vendor admins, or a super admin):
//   - publicPageEnabled: on only while the organisation's own plan
//     (resolveTenantPlan, never a pass or grant) has vendorPublicPage (403
//     VENDOR_PAGE_NOT_ON_PLAN, the tier wording). Off is always allowed.
//     Only a change is checked: re-sending "on" after the plan lapsed saves
//     (the page itself checks the plan on every read, below).
//   - pageSlug: the page's name (vendor-page-slug.util.ts), unique across
//     e-velope, never one another space has had (VendorPageSlugHistory).
//     A change needs the plan too, so a name can't be held without it.
//     Switching on with no name gives the space a suggestion from its
//     name (-2, -3, … while taken). A rename keeps the old name in the
//     history, so its address leads to the new one; taking an old name
//     back takes it out of the history.
//   Every name write runs under one advisory lock, so two spaces can't
//   take the same name, nor one take a name another is giving up into its
//   history. Each change is recorded (VENDOR_PAGE_UPDATED, against the
//   space's organisation), in the same transaction.
//
//  THE PAGE (resolvePublicPage, read by GET /public/v1/vendor-pages/:slug
//  and the share host's /v/<name>), checked on every read:
//   - the page is switched on and has its name;
//   - the space is found by the discovery engine's PAGE audience: listed
//     and not archived, its organisation not archived or suspended, its own
//     plan with the vendor marketplace AND vendorPublicPage, the vendors and
//     publicWebsite features on, never a space with no organisation.
//  Otherwise the page is unavailable: one answer for every reason (an
//  unknown name, switched off, a lapsed plan, hidden, archived, suspended),
//  with nothing about the vendor. The rule is livePageSlug's
//  (vendor-discovery.ts), which also gives the website's vendor listing its
//  pageSlug. An earlier name of an available page
//  answers with the current one. Nothing is deleted when a page becomes
//  unavailable, so it comes back as it was.
// ─────────────────────────────────────────

export const VENDOR_PAGE_ERROR_CODES = {
  INVALID: 'VENDOR_PAGE_INVALID',
  NOT_ON_PLAN: 'VENDOR_PAGE_NOT_ON_PLAN',
  SLUG_INVALID: 'VENDOR_PAGE_SLUG_INVALID',
  SLUG_RESERVED: 'VENDOR_PAGE_SLUG_RESERVED',
  SLUG_TAKEN: 'VENDOR_PAGE_SLUG_TAKEN',
  UNAVAILABLE: 'VENDOR_PAGE_UNAVAILABLE',
} as const;

const CODES = VENDOR_PAGE_ERROR_CODES;

export const VENDOR_PAGE_UNAVAILABLE_MESSAGE = 'This site is currently unavailable.';

const SLUG_MESSAGES: Record<PageSlugProblem | 'TAKEN', string> = {
  INVALID: 'A page name is 3 to 60 lowercase letters, numbers and hyphens, with no hyphen at the start or end or two in a row.',
  RESERVED: 'That name is kept for e-velope. Choose another.',
  TAKEN: 'That name is taken. Choose another.',
};

type Db = Prisma.TransactionClient | typeof prisma;

export interface VendorPageActor {
  userId: string;
  role: PlatformRole;
  tenantId: string | null;
}

export interface VendorPageSettingsView {
  enabled: boolean;
  slug: string | null;
  // A free name from the space's name while it has none (what switching on
  // will take), else null.
  suggestedSlug: string | null;
  // The link to share and copy (go.e-velope.co.za/v/<name>), null without a
  // name.
  shareUrl: string | null;
  // Whether the organisation's plan has vendorPublicPage right now.
  planAllows: boolean;
  // Whether the page is showing right now, by exactly the public rule (the
  // public answers may be up to about 2 minutes behind).
  live: boolean;
}

const SPACE_SELECT = { id: true, tenantId: true, name: true, publicPageEnabled: true, pageSlug: true } as const;
type ManagedSpace = Prisma.VendorSpaceGetPayload<{ select: typeof SPACE_SELECT }>;

// The space, for someone allowed to manage it: a super admin any live
// space; a tenant admin one of their organisation's; a vendor admin one
// they are linked to in their own organisation (the vendor admin rule).
// 404 otherwise, as every vendor space route. The route's
// requireVendorSpaceOwner has already said the same; checked again here.
const findManagedSpace = async (id: string, actor: VendorPageActor): Promise<ManagedSpace> => {
  let tenantScope: string | undefined;
  if (actor.role === 'EVENT_VENDOR') {
    if (!(await vendorRepository.findSpaceForVendorAdmin(id, { id: actor.userId, tenantId: actor.tenantId }))) {
      throw new HttpError(404, 'Vendor space not found');
    }
  } else if (actor.role === 'TENANT_ADMIN') {
    if (!actor.tenantId) throw new HttpError(404, 'Vendor space not found');
    tenantScope = actor.tenantId;
  } else if (actor.role !== 'SUPER_ADMIN') {
    throw new HttpError(403, 'You do not have permission to access this resource');
  }
  const space = await prisma.vendorSpace.findFirst({
    where: { id, isArchived: false, ...(tenantScope && { tenantId: tenantScope }) },
    select: SPACE_SELECT,
  });
  if (!space) throw new HttpError(404, 'Vendor space not found');
  return space;
};

// The organisation's own plan, or null for a space with no organisation.
const tenantPlanOf = async (tenantId: string | null) => {
  if (!tenantId) return null;
  const tenant = await tenantRepository.findById(tenantId, true);
  return tenant ? resolveTenantPlan(tenant) : null;
};

const assertPlanAllows = async (tenantId: string | null): Promise<void> => {
  const plan = await tenantPlanOf(tenantId);
  if (plan?.values.vendorPublicPage) return;
  if (!plan) throw new HttpError(403, "A vendor space without an organisation can't have a public page.", CODES.NOT_ON_PLAN);
  throw new HttpError(
    403,
    tierRefusalMessage(
      `The ${plan.name} plan doesn't include a vendor public page. Upgrade your plan to switch this page on.`,
      launchUnavailableMessage('A vendor public page'),
      plan
    ),
    CODES.NOT_ON_PLAN
  );
};

const lockSlugs = (tx: Prisma.TransactionClient) => tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended('vendor-page-slug', 0))`;

// Which of these names another space holds, as its name or an earlier one.
const takenByOthers = async (slugs: string[], spaceId: string, db: Db): Promise<Set<string>> => {
  if (slugs.length === 0) return new Set();
  const [current, earlier] = await Promise.all([
    db.vendorSpace.findMany({ where: { pageSlug: { in: slugs }, NOT: { id: spaceId } }, select: { pageSlug: true } }),
    db.vendorPageSlugHistory.findMany({ where: { slug: { in: slugs }, NOT: { vendorSpaceId: spaceId } }, select: { slug: true } }),
  ]);
  return new Set([...current.map((r) => r.pageSlug!), ...earlier.map((r) => r.slug)]);
};

const SUGGESTION_BATCH = 20;
const SUGGESTION_TRIES = 1000;

// The first free name from the space's name: the name itself, then -2, -3, …
// A reserved name counts as taken. The space's own names are free to it.
export const suggestPageSlug = async (name: string, spaceId: string, db: Db = prisma): Promise<string> => {
  const base = slugBaseFromName(name);
  for (let start = 1; start <= SUGGESTION_TRIES; start += SUGGESTION_BATCH) {
    const candidates = Array.from({ length: SUGGESTION_BATCH }, (_, i) => slugCandidate(base, start + i)).filter((c) => pageSlugProblem(c) === null);
    const taken = await takenByOthers(candidates, spaceId, db);
    const free = candidates.find((c) => !taken.has(c));
    if (free) return free;
  }
  throw new HttpError(409, SLUG_MESSAGES.TAKEN, CODES.SLUG_TAKEN);
};

const parseUpdate = (body: unknown): { enabled?: boolean; slug?: string } => {
  const b = body && typeof body === 'object' && !Array.isArray(body) ? (body as Record<string, unknown>) : {};
  const { enabled, slug } = b;
  if (enabled !== undefined && typeof enabled !== 'boolean') throw new HttpError(422, 'enabled must be true or false.', CODES.INVALID);
  if (slug !== undefined && typeof slug !== 'string') throw new HttpError(422, SLUG_MESSAGES.INVALID, CODES.SLUG_INVALID);
  if (enabled === undefined && slug === undefined) throw new HttpError(422, 'Send enabled, slug or both.', CODES.INVALID);
  return { ...(enabled !== undefined && { enabled }), ...(slug !== undefined && { slug: normalisePageSlug(slug)! }) };
};

const assertSlugShape = (slug: string): void => {
  const problem = pageSlugProblem(slug);
  if (problem === 'INVALID') throw new HttpError(422, SLUG_MESSAGES.INVALID, CODES.SLUG_INVALID);
  if (problem === 'RESERVED') throw new HttpError(422, SLUG_MESSAGES.RESERVED, CODES.SLUG_RESERVED);
};

// The space's page while it is live (livePageSlug, the one rule), with the
// vendor it shows; null otherwise. A page off or unnamed isn't looked up.
const findLivePage = async (space: {
  id: string;
  publicPageEnabled: boolean;
  pageSlug: string | null;
}): Promise<{ slug: string; vendor: PublicVendorListing } | null> => {
  if (livePageSlug(space, true) === null) return null;
  const vendor = await discoverVendor(space.id, undefined, { audience: 'PAGE' });
  const slug = livePageSlug(space, vendor !== null);
  return vendor && slug ? { slug, vendor } : null;
};

const buildView = async (space: ManagedSpace): Promise<VendorPageSettingsView> => {
  const plan = await tenantPlanOf(space.tenantId);
  return {
    enabled: space.publicPageEnabled,
    slug: space.pageSlug,
    suggestedSlug: space.pageSlug ? null : await suggestPageSlug(space.name, space.id),
    shareUrl: space.pageSlug ? vendorPageLinkFor(space.pageSlug) : null,
    planAllows: !!plan?.values.vendorPublicPage,
    live: (await findLivePage(space)) !== null,
  };
};

// ── The public side ───────────────────────

export type PublicPageOutcome =
  | { kind: 'PAGE'; spaceId: string; slug: string; vendor: PublicVendorListing }
  | { kind: 'MOVED'; spaceId: string; slug: string }
  | { kind: 'UNAVAILABLE' };

const UNAVAILABLE: PublicPageOutcome = { kind: 'UNAVAILABLE' };

const PUBLIC_SPACE_SELECT = { id: true, pageSlug: true, publicPageEnabled: true } as const;

export const vendorPageService = {
  // GET /api/vendors/:vendorSpaceId/page
  getSettings: async (spaceId: string, actor: VendorPageActor): Promise<VendorPageSettingsView> =>
    buildView(await findManagedSpace(spaceId, actor)),

  // PUT /api/vendors/:vendorSpaceId/page { enabled?, slug? }
  updateSettings: async (spaceId: string, actor: VendorPageActor, body: unknown): Promise<VendorPageSettingsView> => {
    const input = parseUpdate(body);
    const space = await findManagedSpace(spaceId, actor);
    const slugChange = input.slug !== undefined && input.slug !== space.pageSlug;
    if (slugChange) assertSlugShape(input.slug!);
    if (slugChange || (input.enabled === true && !space.publicPageEnabled)) await assertPlanAllows(space.tenantId);

    try {
      await prisma.$transaction(async (tx) => {
        await lockSlugs(tx);
        const current = await tx.vendorSpace.findUniqueOrThrow({ where: { id: spaceId }, select: SPACE_SELECT });

        let slug = current.pageSlug;
        if (input.slug !== undefined && input.slug !== current.pageSlug) {
          if ((await takenByOthers([input.slug], spaceId, tx)).size > 0) throw new HttpError(409, SLUG_MESSAGES.TAKEN, CODES.SLUG_TAKEN);
          slug = input.slug;
        }
        const enabled = input.enabled ?? current.publicPageEnabled;
        if (enabled && !slug) slug = await suggestPageSlug(current.name, spaceId, tx);

        const changes: Record<string, { from: unknown; to: unknown }> = {};
        if (slug !== current.pageSlug) changes['pageSlug'] = { from: current.pageSlug, to: slug };
        if (enabled !== current.publicPageEnabled) changes['publicPageEnabled'] = { from: current.publicPageEnabled, to: enabled };
        if (Object.keys(changes).length === 0) return;

        if (slug !== current.pageSlug) {
          // The new name may be one of this space's own earlier names: it is
          // the current name again, not an earlier one.
          await tx.vendorPageSlugHistory.deleteMany({ where: { slug: slug!, vendorSpaceId: spaceId } });
        }
        await tx.vendorSpace.update({ where: { id: spaceId }, data: { pageSlug: slug, publicPageEnabled: enabled, updatedBy: actor.userId } });
        if (slug !== current.pageSlug && current.pageSlug) {
          await tx.vendorPageSlugHistory.create({ data: { slug: current.pageSlug, vendorSpaceId: spaceId, createdBy: actor.userId } });
        }
        await adminAuditService.record(
          {
            actorUserId: actor.userId,
            tenantId: current.tenantId,
            action: ADMIN_AUDIT_ACTIONS.VENDOR_PAGE_UPDATED,
            details: { vendorSpaceId: spaceId, vendorSpaceName: current.name, changes },
          },
          tx
        );
      });
    } catch (err) {
      // The lock makes this unreachable; kept so a unique clash is never a 500.
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
        throw new HttpError(409, SLUG_MESSAGES.TAKEN, CODES.SLUG_TAKEN);
      }
      throw err;
    }
    return buildView(await findManagedSpace(spaceId, actor));
  },

  // GET /api/vendors/:vendorSpaceId/page/slug-check?slug=
  // Whether a name could be this space's: its shape, reserved, and free
  // (the space's own current and earlier names are free to it).
  checkSlug: async (
    spaceId: string,
    actor: VendorPageActor,
    raw: unknown
  ): Promise<{ slug: string; available: boolean; reason: PageSlugProblem | 'TAKEN' | null; message: string | null }> => {
    await findManagedSpace(spaceId, actor);
    const slug = normalisePageSlug(raw) ?? '';
    const problem = pageSlugProblem(slug);
    if (problem) return { slug, available: false, reason: problem, message: SLUG_MESSAGES[problem] };
    if ((await takenByOthers([slug], spaceId, prisma)).size > 0) return { slug, available: false, reason: 'TAKEN', message: SLUG_MESSAGES.TAKEN };
    return { slug, available: true, reason: null, message: null };
  },

  // The page behind a name, by the rule in this file's header. The one
  // check the public API and the share host both use.
  resolvePublicPage: async (raw: string): Promise<PublicPageOutcome> => {
    const slug = normalisePageSlug(raw);
    if (!slug || !isPageSlugShaped(slug)) return UNAVAILABLE;
    const space =
      (await prisma.vendorSpace.findUnique({ where: { pageSlug: slug }, select: PUBLIC_SPACE_SELECT })) ??
      (await prisma.vendorPageSlugHistory.findUnique({ where: { slug }, select: { vendorSpace: { select: PUBLIC_SPACE_SELECT } } }))?.vendorSpace ??
      null;
    const live = space && (await findLivePage(space));
    if (!live) return UNAVAILABLE;
    // An earlier name, or the name written differently: the current one.
    if (raw !== live.slug) return { kind: 'MOVED', spaceId: space.id, slug: live.slug };
    return { kind: 'PAGE', spaceId: space.id, slug: live.slug, vendor: live.vendor };
  },

  // Whether a space's page is live right now, by the same rule (the
  // analytics beacon, Ticket 18).
  isPageLive: async (spaceId: string): Promise<boolean> => {
    const space = await prisma.vendorSpace.findUnique({ where: { id: spaceId }, select: PUBLIC_SPACE_SELECT });
    return space !== null && (await findLivePage(space)) !== null;
  },
};

// The page's public answer: the vendor's public profile with its area only
// (no coordinates or distance), and the page's own name and link.
export const publicPageBody = (outcome: Extract<PublicPageOutcome, { kind: 'PAGE' }>) => {
  const { latitude: _lat, longitude: _lng, distanceKm: _distance, ringKm: _ring, ...vendor } = outcome.vendor;
  return { slug: outcome.slug, url: vendorPageLinkFor(outcome.slug), vendor };
};
