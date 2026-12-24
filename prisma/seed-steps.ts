// ═══════════════════════════════════════════════════════════
//  SEED STEPS — the seed's data and its database steps
//
//  Split out of prisma/seed.ts (Ticket 14, Round 2) so a test can run the
//  same steps against the test database: seed.ts refuses any database but
//  the dev one, and creates real Firebase users, before anything else. This
//  file imports no database client and runs nothing on load; seed.ts passes
//  its client in, after its guards.
// ═══════════════════════════════════════════════════════════

import { type PrismaClient, type Tenant } from '@prisma/client';
import { normalizeEmail } from '../src/shared/utils/email.util.js';

type SeedDb = Pick<PrismaClient, 'subscriptionTierConfig' | 'tenant' | 'user'>;
type Log = (line: string) => void;

// ── ADDING A TIER COLUMN? THE MIGRATION NEEDS A PER-TIER UPDATE. ─────────
// `null` on a numeric limit means UNLIMITED (see STEERING.md "Tier
// enforcement"). A migration that only does ADD COLUMN therefore leaves every
// existing row unlimited — it fails OPEN. This file cannot fix that for you:
// the seed never runs against a database it isn't pointed at, and it no
// longer overwrites existing tier configs. maxVendorSpaces and
// maxMemoryHubBytesPerEvent were both added exactly that way: correct here,
// but on any database the seed never touched they are null, i.e. unlimited.
// So the migration itself must also carry, per tier, something like:
//   UPDATE "SubscriptionTierConfig" SET "newLimit" = <value> WHERE "tier" = 'CELEBRATE';
// and this array must be updated to match. To push new seed values onto an
// existing dev database afterwards, use --reset-tier-configs.
//
// Ticket 14, Round 2: FREE is the free plan (it was SPARK, renamed in
// place); SPARK is the paid Spark plan. SPARK's row starts as a copy of
// FREE's, as its migration (20261209190200_ticket_14_spark_settings_row)
// does; Levy sets Spark's real values in the super admin.
const FREE_CONFIG = {
  maxEvents: 1,
  maxGuestsPerEvent: 50,
  maxSmsPerMonth: null as number | null,
  // Unreachable in practice — vendorMarketplace:false below blocks FREE
  // from the marketplace entirely, before this count is ever checked.
  // Set explicitly (0) rather than left null/unlimited, for clarity.
  maxVendorSpaces: 0,
  // Unreachable too — memoryHubEnabled:false below blocks FREE from
  // Memory Hub entirely, before this is ever checked.
  maxMemoryHubBytesPerEvent: 0,
  // Guests' documents have their own allowance (20261106090000_storage_rules),
  // the same on every tier at launch.
  maxDocumentBytesPerEvent: 500 * 1024 * 1024,
  maxDocumentBytesPerFile: 5 * 1024 * 1024,
  emailEnabled: true,
  smsEnabled: false,
  vendorMarketplace: false,
  memoryHubEnabled: false,
  guestExportEnabled: false,
  publicEventsEnabled: false,
  paidTicketingEnabled: false,
  customRsvpFieldsEnabled: false,
  qrCheckInEnabled: true,
  invitationDesignsEnabled: false,
  eventCalendarEnabled: false,
  // Ticket 18 (20261223203500_ticket_18_foundations): the public website.
  publicEventsOnWebsite: false,
  publicVendorListing: false,
  // Ticket 21 (20261224123500_ticket_21_vendor_page): Elevate only.
  vendorPublicPage: false,
  isAvailable: true,
};

export const TIER_CONFIGS = [
  { tier: 'FREE' as const, ...FREE_CONFIG },
  { tier: 'SPARK' as const, ...FREE_CONFIG },
  {
    tier: 'CELEBRATE' as const,
    maxEvents: 5,
    maxGuestsPerEvent: 300,
    maxSmsPerMonth: 100,
    maxVendorSpaces: 2,
    // 500MB per event — generous for a real gallery of phone photos plus
    // a handful of short video clips (see upload-constants.ts for the
    // per-file reasoning), while keeping storage cost per event bounded
    // on the mid tier. ELEVATE is unlimited below.
    maxMemoryHubBytesPerEvent: 500 * 1024 * 1024,
    maxDocumentBytesPerEvent: 500 * 1024 * 1024,
    maxDocumentBytesPerFile: 5 * 1024 * 1024,
    emailEnabled: true,
    smsEnabled: true,
    vendorMarketplace: true,
    memoryHubEnabled: true,
    guestExportEnabled: true,
    publicEventsEnabled: true,
    paidTicketingEnabled: true,
    customRsvpFieldsEnabled: true,
    qrCheckInEnabled: true,
    invitationDesignsEnabled: false,
    // The events calendar: Celebrate and above (20261207090000_event_calendar_setting).
    eventCalendarEnabled: true,
    // Ticket 18: events on the website from Celebrate up; vendors Elevate only.
    publicEventsOnWebsite: true,
    publicVendorListing: false,
    vendorPublicPage: false,
    isAvailable: true,
  },
  {
    tier: 'ELEVATE' as const,
    maxEvents: null,
    maxGuestsPerEvent: null,
    // 1,000 texts a month (payments release 1; was unlimited). The seed
    // never overwrites an existing row: production's is set on the super
    // admin's tier screen.
    maxSmsPerMonth: 1000,
    maxVendorSpaces: null,
    maxMemoryHubBytesPerEvent: null,
    maxDocumentBytesPerEvent: 500 * 1024 * 1024,
    maxDocumentBytesPerFile: 5 * 1024 * 1024,
    emailEnabled: true,
    smsEnabled: true,
    vendorMarketplace: true,
    memoryHubEnabled: true,
    guestExportEnabled: true,
    publicEventsEnabled: true,
    paidTicketingEnabled: true,
    customRsvpFieldsEnabled: true,
    qrCheckInEnabled: true,
    // The invitation design editor: Elevate only (20261126090000_canvas_designs).
    invitationDesignsEnabled: true,
    eventCalendarEnabled: true,
    publicEventsOnWebsite: true,
    publicVendorListing: true,
    vendorPublicPage: true,
    isAvailable: true,
  },
];

export const TENANTS = {
  testEventsCo: {
    name: 'Test Events Co',
    slug: 'test-events-co',
    email: 'test-events-co@evelope.test',
    subscriptionTier: 'CELEBRATE' as const,
  },
  sparkTenant: {
    name: 'Spark Tenant',
    slug: 'spark-tenant',
    email: 'spark-tenant@evelope.test',
    // The free plan: FREE since Ticket 14 Round 2 (its slug, name and admin
    // keep the old "Spark" wording: they are fixture identities, also in Firebase).
    subscriptionTier: 'FREE' as const,
  },
};

export interface SeedAccount {
  email: string;
  username: string;
  role: 'SUPER_ADMIN' | 'TENANT_ADMIN' | 'EVENT_ADMIN';
  tenantSlug: keyof typeof TENANTS | null;
}

export const ACCOUNTS: SeedAccount[] = [
  { email: 'superadmin@evelope.test', username: 'Super Admin', role: 'SUPER_ADMIN', tenantSlug: null },
  { email: 'tenantadmin@evelope.test', username: 'Tenant Admin', role: 'TENANT_ADMIN', tenantSlug: 'testEventsCo' },
  { email: 'eventadmin@evelope.test', username: 'Event Admin', role: 'EVENT_ADMIN', tenantSlug: 'testEventsCo' },
  { email: 'sparkadmin@evelope.test', username: 'Spark Admin', role: 'TENANT_ADMIN', tenantSlug: 'sparkTenant' },
];


// Field-by-field "key: old → new" for every seed value the existing row does
// not already hold — so a reset is never silent and a leftover difference is
// always visible. Shared by the tier configs, tenants and users.
export const differencesFrom = (existing: object, seed: Record<string, unknown>): string[] =>
  Object.keys(seed)
    .filter((key) => (existing as Record<string, unknown>)[key] !== seed[key])
    .map((key) => `${key}: ${JSON.stringify((existing as Record<string, unknown>)[key])} → ${JSON.stringify(seed[key])}`);

// ── SubscriptionTierConfig ──────────────────────────────
// Create when absent, leave alone when present — a SUPER_ADMIN's edits
// through the UI must survive a re-seed. A tier config is live pricing
// policy, not fixture data. See --reset-tier-configs (seed.ts) for the one
// deliberate way to overwrite, e.g. to populate a column added since.
export const seedTierConfigs = async (db: SeedDb, { reset, log }: { reset: boolean; log: Log }): Promise<void> => {
  log('── Subscription Tier Configs ──');
  for (const config of TIER_CONFIGS) {
    const existing = await db.subscriptionTierConfig.findUnique({ where: { tier: config.tier } });

    if (!existing) {
      await db.subscriptionTierConfig.create({ data: config });
      log(`  ✔ created ${config.tier}`);
      continue;
    }

    const differences = differencesFrom(existing, config);

    if (reset) {
      await db.subscriptionTierConfig.update({ where: { tier: config.tier }, data: config });
      log(
        differences.length
          ? `  ↻ reset ${config.tier} — ${differences.join('; ')}`
          : `  ↻ reset ${config.tier} — already matched the seed values`
      );
    } else if (differences.length) {
      log(`  ↷ already exists ${config.tier} — differs from the seed values, left as is (${differences.join('; ')})`);
    } else {
      log(`  ↷ already exists ${config.tier}`);
    }
  }
  if (!reset) {
    log('  (existing tier configs are never modified — pass --reset-tier-configs to overwrite them with the seed values)');
  }
};

export type SeedTenantKey = keyof typeof TENANTS;

// ── Tenants ──────────────────────────────────────────────
// Create when absent, leave alone when present — same rule as the tier
// configs above. This used to be an upsert whose update branch reset
// name, email, subscriptionTier and subscriptionStatus on every run, so
// a tenant put on Celebrate (or SUSPENDED) for a test quietly went back
// to its seed values the next time anyone seeded. See --reset-tenants.
export const seedTenants = async (
  db: SeedDb,
  { reset, log }: { reset: boolean; log: Log }
): Promise<Record<SeedTenantKey, Tenant>> => {
  log('\n── Tenants ──');
  const tenantRows = {} as Record<SeedTenantKey, Tenant>;
  for (const key of Object.keys(TENANTS) as SeedTenantKey[]) {
    const t = TENANTS[key];
    const seedValues = {
      name: t.name,
      // Stored lowercase and trimmed, like every email (shared/utils/email.util.ts).
      email: normalizeEmail(t.email),
      subscriptionTier: t.subscriptionTier,
      subscriptionStatus: 'ACTIVE' as const,
    };
    const existing = await db.tenant.findUnique({ where: { slug: t.slug } });

    if (!existing) {
      tenantRows[key] = await db.tenant.create({
        data: { ...seedValues, slug: t.slug, isArchived: false },
      });
      log(`  ✔ created "${t.name}" (${t.slug}) — ${tenantRows[key].id}`);
      continue;
    }

    const differences = differencesFrom(existing, seedValues);
    if (reset) {
      tenantRows[key] = await db.tenant.update({ where: { slug: t.slug }, data: seedValues });
      log(
        differences.length
          ? `  ↻ reset "${t.name}" (${t.slug}) — ${differences.join('; ')}`
          : `  ↻ reset "${t.name}" (${t.slug}) — already matched the seed values`
      );
    } else {
      tenantRows[key] = existing;
      log(
        differences.length
          ? `  ↷ already exists "${t.name}" (${t.slug}) — differs from the seed values, left as is (${differences.join('; ')})`
          : `  ↷ already exists "${t.name}" (${t.slug}) — ${existing.id}`
      );
    }
  }
  if (!reset) {
    log('  (existing tenants are never modified — pass --reset-tenants to overwrite them with the seed values)');
  }
  return tenantRows;
};

// ── Creators (Ticket 14) ─────────────────────────────────
// Each seeded organisation's creator: its tenant admin whose email is the
// organisation's own, else its first tenant admin in ACCOUNTS (the seed's
// tenants have no admin with their own email, so the second applies). Run
// after the users exist. A creator already recorded is left alone, like the
// rest of the seed; with no such user the organisation is left without one
// and said so.
export const seedCreators = async (
  db: SeedDb,
  tenantRows: Record<SeedTenantKey, Pick<Tenant, 'id' | 'email' | 'creatorUserId'>>,
  { log }: { log: Log }
): Promise<void> => {
  log('\n── Creators ──');
  for (const key of Object.keys(tenantRows) as SeedTenantKey[]) {
    const tenant = tenantRows[key];
    const current = await db.tenant.findUniqueOrThrow({ where: { id: tenant.id }, select: { creatorUserId: true } });
    if (current.creatorUserId) {
      log(`  ↷ ${TENANTS[key].slug} already has its creator`);
      continue;
    }
    const admins = ACCOUNTS.filter((a) => a.tenantSlug === key && a.role === 'TENANT_ADMIN');
    const preferred = [
      ...admins.filter((a) => normalizeEmail(a.email) === normalizeEmail(tenant.email)),
      ...admins.filter((a) => normalizeEmail(a.email) !== normalizeEmail(tenant.email)),
    ];
    let creatorId: string | null = null;
    for (const account of preferred) {
      const user = await db.user.findFirst({
        where: { email: normalizeEmail(account.email), tenantId: tenant.id, role: 'TENANT_ADMIN' },
        select: { id: true },
      });
      if (user) {
        creatorId = user.id;
        break;
      }
    }
    if (!creatorId) {
      log(`  ✖ ${TENANTS[key].slug}: no seeded tenant admin found, left without a creator`);
      continue;
    }
    await db.tenant.update({ where: { id: tenant.id }, data: { creatorUserId: creatorId } });
    log(`  ✔ ${TENANTS[key].slug} — creator ${creatorId}`);
  }
};
