import { describe, it, expect, afterEach } from 'vitest';
import { memoryHubService } from '../../src/modules/memory-hub/memory-hub.service.js';
import { signedUpload, storedFile } from '../helpers/storage.js';
import { requireCloudinaryConfig } from '../../src/shared/cloudinary/cloudinary.client.js';
import { memoryHubRepository } from '../../src/modules/memory-hub/memory-hub.repository.js';
import {
  createTestTenant,
  deleteTestTenant,
  createTestUserRow,
  deleteTestUserRow,
  createTestEvent,
  deleteTestEvent,
  createTestGuestWithInvite,
  deleteTestGuest,
  prisma,
} from '../helpers/fixtures.js';
import { saveTierConfigs } from '../helpers/tier-config.js';

// ─────────────────────────────────────────
//  G3 PREREQUISITES — PART 5 + GUEST UPLOAD LIMITS AND WORDING
//
//  Contract C: on guest-upload-signature and guest-items ONLY, tier/
//  plan/upgrade/storage-figure language is replaced with guest-safe
//  wording, and "Memory Hub" itself is replaced with "photo album".
//  Organiser routes keep their current messages — asserted here as a
//  regression guard, not just "the guest message changed".
// ─────────────────────────────────────────

// Each returns whatever its delete returns; only completion matters.
const cleanup: (() => Promise<unknown>)[] = [];
// Per tier a test wrote, the row as it found it: put back after the test's
// own clean-up (removed if there was none), even when the test failed early.
const tierRestores = new Map<string, () => Promise<void>>();
afterEach(async () => {
  while (cleanup.length) {
    const fn = cleanup.shift();
    if (fn) await fn();
  }
  for (const restore of tierRestores.values()) await restore();
  tierRestores.clear();
});

// Tier names, billing language, and the product's internal name that
// must never reach a guest response — "Memory Hub" is organiser/support
// vocabulary; a guest only ever sees "photo album".
const FORBIDDEN_IN_GUEST_MESSAGE = /plan|upgrade|SPARK|CELEBRATE|ELEVATE|Memory Hub/i;

const upsertTierConfig = async (tier: 'SPARK' | 'CELEBRATE', memoryHubEnabled: boolean, maxMemoryHubBytesPerEvent: number | null = null) => {
  if (!tierRestores.has(tier)) tierRestores.set(tier, await saveTierConfigs([tier]));
  return prisma.subscriptionTierConfig.upsert({
    where: { tier },
    create: {
      tier,
      maxEvents: null,
      maxGuestsPerEvent: null,
      maxSmsPerMonth: null,
      maxVendorSpaces: null,
      maxMemoryHubBytesPerEvent,
      emailEnabled: true,
      smsEnabled: false,
      vendorMarketplace: false,
      memoryHubEnabled,
      guestExportEnabled: false,
    },
    update: { memoryHubEnabled, maxMemoryHubBytesPerEvent },
  });
};

describe('Contract C — guest-safe messages (guest-upload-signature, guest-items)', () => {
  it('requestGuestUploadSignature — tier without Memory Hub: guest-safe message, no plan/tier/upgrade wording', async () => {
    await upsertTierConfig('SPARK', false);
    const tenant = await createTestTenant(); // SPARK by construction
    const user = await createTestUserRow({ role: 'TENANT_ADMIN', tenantId: tenant.id });
    const event = await createTestEvent(tenant.id, user.id);
    const { guest, invite } = await createTestGuestWithInvite(event.id, user.id, []);

    cleanup.push(
      () => deleteTestGuest(guest.id),
      () => deleteTestEvent(event.id),
      () => deleteTestUserRow(user.id),
      () => deleteTestTenant(tenant.id)
    );

    const err = await memoryHubService.requestGuestUploadSignature(invite.token, 'IMAGE').catch((e) => e);
    expect(err).toMatchObject({ statusCode: 403 });
    expect(err.message).toBe("This event doesn't have a photo album available.");
    expect(err.message).not.toMatch(FORBIDDEN_IN_GUEST_MESSAGE);
  });

  it(
    'requestGuestUploadSignature — over quota: guest-safe message, no MB figure or plan name',
    async () => {
      await upsertTierConfig('CELEBRATE', true, 100);
      const tenant = await createTestTenant();
      await prisma.tenant.update({ where: { id: tenant.id }, data: { subscriptionTier: 'CELEBRATE' } });
      const user = await createTestUserRow({ role: 'TENANT_ADMIN', tenantId: tenant.id });
      const event = await createTestEvent(tenant.id, user.id);
      const hub = await memoryHubRepository.findByEventId(event.id);
      // Already over the 100-byte quota before this guest even asks.
      await memoryHubRepository.createItem(hub!.id, user.id, {
        mediaUrl: 'https://example.test/existing.jpg',
        cloudinaryPublicId: 'existing-pub-id',
        mediaType: 'IMAGE',
        bytes: 1000,
        status: 'APPROVED',
        uploadedByUserId: user.id,
      });
      const { guest, invite } = await createTestGuestWithInvite(event.id, user.id, []);

      cleanup.push(
        () => prisma.memoryItem.deleteMany({ where: { memoryHubId: hub!.id } }),
        () => deleteTestGuest(guest.id),
        () => deleteTestEvent(event.id),
        () => deleteTestUserRow(user.id),
        () => deleteTestTenant(tenant.id)
      );

      const err = await memoryHubService.requestGuestUploadSignature(invite.token, 'IMAGE').catch((e) => e);
      expect(err).toMatchObject({ statusCode: 403 });
      expect(err.message).toBe("This event's photo album is full, so new photos can't be added right now.");
      expect(err.message).not.toMatch(FORBIDDEN_IN_GUEST_MESSAGE);
      expect(err.message).not.toMatch(/\d+\s*MB/i);
    },
    30000
  );

  it(
    'createGuestItem — persisted upload would exceed quota: guest-safe message, no MB figure or plan name',
    async () => {
      await upsertTierConfig('CELEBRATE', true, 100);
      const tenant = await createTestTenant();
      await prisma.tenant.update({ where: { id: tenant.id }, data: { subscriptionTier: 'CELEBRATE' } });
      const user = await createTestUserRow({ role: 'TENANT_ADMIN', tenantId: tenant.id });
      const event = await createTestEvent(tenant.id, user.id);
      const hub = await memoryHubRepository.findByEventId(event.id);
      const { guest, invite } = await createTestGuestWithInvite(event.id, user.id, []);

      cleanup.push(
        () => prisma.memoryItem.deleteMany({ where: { memoryHubId: hub!.id } }),
        () => deleteTestGuest(guest.id),
        () => deleteTestEvent(event.id),
        () => deleteTestUserRow(user.id),
        () => deleteTestTenant(tenant.id)
      );

      // A single upload (1000 bytes, Cloudinary's own figure) already
      // exceeds the 100-byte quota on its own — no pre-existing usage
      // needed. A real signed upload for this event: anything else is
      // refused (422) before the quota is checked.
      const { publicId } = await signedUpload({ kind: 'MEMORY_ITEM', tenantId: tenant.id, eventId: event.id, mediaType: 'IMAGE', uploadedBy: { inviteId: invite.id }, bytes: 1000 });
      const err = await memoryHubService
        .createGuestItem({
          token: invite.token,
          mediaUrl: `https://res.cloudinary.com/${requireCloudinaryConfig().cloudName}/image/upload/v1/${publicId}.jpg`,
          cloudinaryPublicId: publicId,
          mediaType: 'IMAGE',
          // What the browser claims is ignored: 1 byte would fit.
          bytes: 1,
        })
        .catch((e) => e);

      expect(err).toMatchObject({ statusCode: 403 });
      expect((await storedFile(publicId)).status).toBe('DELETE_REQUESTED');
      expect(err.message).toBe("This event's photo album is full, so new photos can't be added right now.");
      expect(err.message).not.toMatch(FORBIDDEN_IN_GUEST_MESSAGE);
      expect(err.message).not.toMatch(/\d+\s*MB/i);
    },
    30000
  );

  it('requestGuestUploadSignature — archived (missing) album: guest-safe message, no "Memory Hub"', async () => {
    const tenant = await createTestTenant();
    const user = await createTestUserRow({ role: 'TENANT_ADMIN', tenantId: tenant.id });
    const event = await createTestEvent(tenant.id, user.id);
    const hub = await memoryHubRepository.findByEventId(event.id);
    await memoryHubService.archive(event.id, hub!.id, user.id, user.role, tenant.id);
    const { guest, invite } = await createTestGuestWithInvite(event.id, user.id, []);

    cleanup.push(
      () => deleteTestGuest(guest.id),
      () => deleteTestEvent(event.id),
      () => deleteTestUserRow(user.id),
      () => deleteTestTenant(tenant.id)
    );

    const err = await memoryHubService.requestGuestUploadSignature(invite.token, 'IMAGE').catch((e) => e);
    expect(err).toMatchObject({ statusCode: 404 });
    expect(err.message).toBe("This event doesn't have a photo album yet.");
    expect(err.message).not.toMatch(FORBIDDEN_IN_GUEST_MESSAGE);
  });

  it('createGuestItem — archived (missing) album: guest-safe message, no "Memory Hub"', async () => {
    const tenant = await createTestTenant();
    const user = await createTestUserRow({ role: 'TENANT_ADMIN', tenantId: tenant.id });
    const event = await createTestEvent(tenant.id, user.id);
    const hub = await memoryHubRepository.findByEventId(event.id);
    await memoryHubService.archive(event.id, hub!.id, user.id, user.role, tenant.id);
    const { guest, invite } = await createTestGuestWithInvite(event.id, user.id, []);

    cleanup.push(
      () => deleteTestGuest(guest.id),
      () => deleteTestEvent(event.id),
      () => deleteTestUserRow(user.id),
      () => deleteTestTenant(tenant.id)
    );

    const err = await memoryHubService
      .createGuestItem({
        token: invite.token,
        mediaUrl: 'https://example.test/new.jpg',
        cloudinaryPublicId: 'archived-hub-pub-id',
        mediaType: 'IMAGE',
        bytes: 1000,
      })
      .catch((e) => e);
    expect(err).toMatchObject({ statusCode: 404 });
    expect(err.message).toBe("This event doesn't have a photo album yet.");
    expect(err.message).not.toMatch(FORBIDDEN_IN_GUEST_MESSAGE);
  });

  it('requestGuestUploadSignature — album not yet open: guest-safe message, no "Memory Hub"', async () => {
    const tenant = await createTestTenant();
    const user = await createTestUserRow({ role: 'TENANT_ADMIN', tenantId: tenant.id });
    const event = await createTestEvent(tenant.id, user.id);
    const hub = await memoryHubRepository.findByEventId(event.id);
    await memoryHubService.update(event.id, hub!.id, user.id, user.role, tenant.id, { opensAt: '2099-01-01T00:00:00' });
    const { guest, invite } = await createTestGuestWithInvite(event.id, user.id, []);

    cleanup.push(
      () => deleteTestGuest(guest.id),
      () => deleteTestEvent(event.id),
      () => deleteTestUserRow(user.id),
      () => deleteTestTenant(tenant.id)
    );

    const err = await memoryHubService.requestGuestUploadSignature(invite.token, 'IMAGE').catch((e) => e);
    expect(err).toMatchObject({ statusCode: 403 });
    expect(err.message).toContain("This event's photo album opens on");
    expect(err.message).not.toMatch(FORBIDDEN_IN_GUEST_MESSAGE);
  });

  it('regression guard — organiser routes keep their plan-naming messages unchanged', async () => {
    await upsertTierConfig('SPARK', false);
    const tenant = await createTestTenant();
    const user = await createTestUserRow({ role: 'TENANT_ADMIN', tenantId: tenant.id });
    const event = await createTestEvent(tenant.id, user.id);

    cleanup.push(
      () => deleteTestEvent(event.id),
      () => deleteTestUserRow(user.id),
      () => deleteTestTenant(tenant.id)
    );

    // memoryHubService.getByEventId is the ORGANISER path — default
    // audience, must still name the plan and suggest an upgrade.
    const err = await memoryHubService.getByEventId(event.id, user.role, user.tenantId).catch((e) => e);
    expect(err).toMatchObject({ statusCode: 403 });
    // Named as customers read it (tierRefusalMessage), never the code.
    expect(err.message).toContain('Spark');
    expect(err.message).not.toContain('SPARK');
    expect(err.message).toContain('Upgrade');
  });
});
