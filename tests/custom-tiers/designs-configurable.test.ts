import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import request from 'supertest';
import { randomUUID } from 'crypto';
import { readdirSync, readFileSync } from 'fs';
import { join } from 'path';
import app from '../../src/app.js';
import { createTenant, createActor, installFirebaseMock, headersFor, createEventWithDay, deleteTenantsDeep, prisma, type Actor } from '../helpers/team.js';
import { clearSentEmails } from '../helpers/sent-emails.js';
import { signedUpload } from '../helpers/storage.js';
import { eventGrantService } from '../../src/modules/event-grant/event-grant.service.js';
import { resolveEventPlan } from '../../src/modules/subscription-tier-config/effective-plan.util.js';
import { writeTierConfigs, restoreTierConfigs, createCustomTier, onCustomTier, deleteCustomTierFixtures } from './custom-tier-fixtures.js';
import { fabricDocument, fabricImage, fabricSvg } from '../invitation-design/canvas-fixtures.js';

// ─────────────────────────────────────────
//  INVITATION DESIGNS ARE A PLAN SETTING, AND GRANTS CAN INCLUDE THEM
//  (hotfix/designs-configurable; STEERING "Tier enforcement", "Invitation
//  designs: CANVAS", "Custom tiers")
//
//  - The super admin switches invitationDesignsEnabled per standard tier and
//    per custom tier, audit-logged, and the design gate follows it (no tier
//    name anywhere in the gate).
//  - A grant may include designs: each copy keeps the template's CANVAS
//    design and its files, whatever the recipient's plan, and can edit it.
//    Without it, the grant's tier decides, as before.
//  - apply-design gives a grant's design to copies delivered without one,
//    never touching a copy that has had a design, and is safe to run again.
//  - The super admin designs templates in the internal organisation
//    whatever that organisation's plan.
// ─────────────────────────────────────────

const tenantIds: string[] = [];
const customTierIds: string[] = [];
const templateIds: string[] = [];
let superAdmin: Actor;
let internalTenantId: string;

const asSuper = () => headersFor(superAdmin);

const tenantOn = async (opts: { customTierId?: string; createdAt?: Date } = {}) => {
  const tenant = await createTenant(`Designs ${randomUUID().slice(0, 8)}`);
  tenantIds.push(tenant.id);
  await prisma.tenant.update({ where: { id: tenant.id }, data: { subscriptionTier: 'FREE', ...(opts.createdAt && { createdAt: opts.createdAt }) } });
  if (opts.customTierId) await onCustomTier(tenant.id, opts.customTierId);
  const admin = await createActor('TENANT_ADMIN', tenant.id);
  return { tenantId: tenant.id, admin };
};

const signature = (eventId: string, actor: Actor) =>
  request(app).post(`/api/events/${eventId}/invitation-design/canvas-upload-signature`).set(headersFor(actor)).send({ purpose: 'ASSET' });

// Every standard tier without designs (the internal organisation's included).
const designsOffEverywhere = () => prisma.subscriptionTierConfig.updateMany({ data: { invitationDesignsEnabled: false } });

// A CANVAS design saved through the organiser's route, by `actor`.
const saveCanvas = async (eventId: string, tenantId: string, actor: Actor) => {
  const a = await signedUpload({ kind: 'DESIGN_ASSET', tenantId, eventId, uploadedBy: { userId: actor.id }, format: 'webp', bytes: 150_000 });
  const b = await signedUpload({ kind: 'DESIGN_ASSET', tenantId, eventId, uploadedBy: { userId: actor.id }, format: 'webp', bytes: 150_000 });
  const card = await signedUpload({ kind: 'DESIGN_RENDER', tenantId, eventId, uploadedBy: { userId: actor.id }, format: 'png', width: 1080, height: 1350, bytes: 800_000 });
  const document = { ...fabricDocument(a.url), backgroundImage: fabricImage(b.url, { left: 0, top: 0, width: 1080, height: 1350, scaleX: 1, scaleY: 1 }) };
  const svg = fabricSvg(a.url).replace('<rect x="0" y="0"', `<image xlink:href="${b.url}" x="0" y="0" width="1080" height="1350"></image><rect x="0" y="0"`);
  return request(app).put(`/api/events/${eventId}/invitation-design`).set(headersFor(actor)).send({
    kind: 'CANVAS', format: '4:5', document, documentVersion: 1, svg, pngPublicId: card.publicId,
    envelopeColor: '#FAF7F2', sealColor: '#B3261E', altText: 'Christmas card',
  });
};

// A template in the internal organisation, with a day.
const newTemplate = async () => {
  const res = await request(app).post('/api/admin/event-templates').set(asSuper()).send({ name: `Christmas ${randomUUID().slice(0, 8)}`, description: 'Season' });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  const id = res.body.data.id as string;
  templateIds.push(id);
  await prisma.eventDay.create({
    data: { eventId: id, label: 'Day 1', date: new Date('2027-12-20'), location: 'Hall', address: '1 Main Rd', createdBy: superAdmin.id, updatedBy: superAdmin.id },
  });
  return id;
};

const templateWithDesign = async () => {
  const id = await newTemplate();
  const saved = await saveCanvas(id, internalTenantId, superAdmin);
  expect(saved.status, JSON.stringify(saved.body)).toBe(200);
  return id;
};

const grant = (body: Record<string, unknown>) => request(app).post('/api/admin/event-grants').set(asSuper()).send(body);
const copyOf = (grantId: string, tenantId: string) => prisma.event.findFirstOrThrow({ where: { eventGrantId: grantId, tenantId } });

// The copy has the template's CANVAS design, on new files of its own, and
// its organiser can see it as editable and save it again.
const expectDesignedAndEditable = async (copyId: string, tenantId: string, admin: Actor) => {
  const design = await prisma.invitationDesign.findFirstOrThrow({ where: { eventId: copyId, isArchived: false } });
  expect(design).toMatchObject({ kind: 'CANVAS', sealColor: '#B3261E', altText: 'Christmas card' });
  const files = await prisma.storedFile.findMany({ where: { eventId: copyId, kind: { in: ['DESIGN_ASSET', 'DESIGN_RENDER'] } } });
  expect(files).toHaveLength(3);
  for (const f of files) {
    expect(f.status).toBe('ATTACHED');
    expect(f.tenantId).toBe(tenantId);
    expect(f.publicId.startsWith(`dev/t/${tenantId}/e/${copyId}/`)).toBe(true);
  }
  expect(design.svgMarkup).not.toContain('evelope_internal');
  expect(JSON.stringify(design.document)).not.toContain(internalTenantId);

  const read = await request(app).get(`/api/events/${copyId}/invitation-design`).set(headersFor(admin));
  expect(read.status).toBe(200);
  expect(read.body.data).toMatchObject({ kind: 'CANVAS', editable: true, notEditableReason: null });
  const png = files.find((f) => f.kind === 'DESIGN_RENDER')!;
  const resave = await request(app).put(`/api/events/${copyId}/invitation-design`).set(headersFor(admin)).send({
    kind: 'CANVAS', format: '4:5', document: design.document, documentVersion: 1, svg: design.svgMarkup, pngPublicId: png.publicId,
    envelopeColor: '#FAF7F2', sealColor: '#B3261E', altText: 'Edited by the organiser',
  });
  expect(resave.status, JSON.stringify(resave.body)).toBe(200);
};

beforeAll(async () => {
  await writeTierConfigs();
  superAdmin = await createActor('SUPER_ADMIN', null);
  installFirebaseMock();
  internalTenantId = (await prisma.tenant.findFirstOrThrow({ where: { isInternal: true } })).id;
}, 60_000);

afterAll(async () => {
  const grantIds = (await prisma.eventGrant.findMany({ where: { sourceEventId: { in: templateIds } }, select: { id: true } })).map((g) => g.id);
  const tenantEvents = (await prisma.event.findMany({ where: { tenantId: { in: tenantIds } }, select: { id: true } })).map((e) => e.id);
  const eventIds = [...tenantEvents, ...templateIds];
  await prisma.invitationDesign.deleteMany({ where: { eventId: { in: eventIds } } });
  await prisma.storedFile.deleteMany({ where: { OR: [{ tenantId: { in: tenantIds } }, { eventId: { in: templateIds } }] } });
  await deleteCustomTierFixtures({ tenantIds, customTierIds, grantIds });
  await deleteTenantsDeep(tenantIds);
  await prisma.eventDay.deleteMany({ where: { eventId: { in: templateIds } } });
  await prisma.memoryHub.deleteMany({ where: { eventId: { in: templateIds } } });
  await prisma.event.deleteMany({ where: { id: { in: templateIds } } });
  await prisma.adminAuditEntry.deleteMany({ where: { actorUserId: superAdmin.id } });
  await prisma.termsAcceptance.deleteMany({ where: { userId: superAdmin.id } });
  await prisma.user.delete({ where: { id: superAdmin.id } });
  await restoreTierConfigs();
}, 180_000);

beforeEach(() => {
  installFirebaseMock();
  clearSentEmails();
});

// ── 1. The plan setting, per tier ─────────────────────────────

describe('the super admin switches invitation designs per tier', () => {
  it('a standard tier: on and off through PUT /api/subscription-tiers/:tier, audit-logged, and its events follow', async () => {
    await designsOffEverywhere();
    const t = await tenantOn();
    const { event } = await createEventWithDay(t.tenantId, t.admin.id);
    expect((await signature(event.id, t.admin)).status).toBe(403);

    const on = await request(app).put('/api/subscription-tiers/FREE').set(asSuper()).send({ invitationDesignsEnabled: true });
    expect(on.status, JSON.stringify(on.body)).toBe(200);
    expect(on.body.data.invitationDesignsEnabled).toBe(true);
    expect((await signature(event.id, t.admin)).status).toBe(200);
    const entry = await prisma.adminAuditEntry.findFirstOrThrow({
      where: { actorUserId: superAdmin.id, action: 'TIER_CONFIG_UPDATED' },
      orderBy: { createdAt: 'desc' },
    });
    expect(entry.details).toMatchObject({ tier: 'FREE', before: { invitationDesignsEnabled: false }, after: { invitationDesignsEnabled: true } });

    const off = await request(app).put('/api/subscription-tiers/FREE').set(asSuper()).send({ invitationDesignsEnabled: false });
    expect(off.body.data.invitationDesignsEnabled).toBe(false);
    const refused = await signature(event.id, t.admin);
    expect(refused.status).toBe(403);
    expect(refused.body.code).toBe('INVITATION_DESIGNS_NOT_ON_PLAN');

    expect((await request(app).put('/api/subscription-tiers/FREE').set(asSuper()).send({ invitationDesignsEnabled: 'yes' })).status).toBe(422);
  }, 60_000);

  it('a custom tier: on and off through PUT /api/admin/custom-tiers/:id, audit-logged, and its events follow', async () => {
    const tier = await createCustomTier({ invitationDesignsEnabled: false });
    customTierIds.push(tier.id);
    const t = await tenantOn({ customTierId: tier.id });
    const { event } = await createEventWithDay(t.tenantId, t.admin.id);
    expect((await signature(event.id, t.admin)).status).toBe(403);

    const on = await request(app).put(`/api/admin/custom-tiers/${tier.id}`).set(asSuper()).send({ invitationDesignsEnabled: true });
    expect(on.status, JSON.stringify(on.body)).toBe(200);
    expect(on.body.data.invitationDesignsEnabled).toBe(true);
    expect((await signature(event.id, t.admin)).status).toBe(200);
    const entry = await prisma.adminAuditEntry.findFirstOrThrow({
      where: { actorUserId: superAdmin.id, action: 'CUSTOM_TIER_UPDATED', details: { path: ['customTierId'], equals: tier.id } },
      orderBy: { createdAt: 'desc' },
    });
    expect(entry.details).toMatchObject({ changed: ['invitationDesignsEnabled'], after: { invitationDesignsEnabled: true } });

    await request(app).put(`/api/admin/custom-tiers/${tier.id}`).set(asSuper()).send({ invitationDesignsEnabled: false });
    expect((await signature(event.id, t.admin)).status).toBe(403);
  }, 60_000);
});

// ── 2. No tier name in the design gate ────────────────────────

describe('the design gate reads only the setting', () => {
  const withoutComments = (source: string) => source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');
  // FREE is also a ticketing value (EventTicketing.FREE, which the duplicate
  // engine copies), so the free plan is caught by how a tier is named in
  // code rather than by the bare word.
  const TIER_NAME =
    /\b(SPARK|CELEBRATE|ELEVATE)\b|['"`](spark|celebrate|elevate)['"`]|SubscriptionTier\.FREE|tier\w*\s*[!=]==?\s*['"`]FREE|subscriptionTier\s*===|\.tier\s*===/i;

  it('no tier name or tier comparison in the invitation design module or the duplicate engine', () => {
    const dir = join(process.cwd(), 'src', 'modules', 'invitation-design');
    const files = [
      ...readdirSync(dir).filter((f) => f.endsWith('.ts')).map((f) => join(dir, f)),
      join(process.cwd(), 'src', 'modules', 'event-duplicate', 'event-duplicate.service.ts'),
    ];
    expect(files.length).toBeGreaterThan(5);
    for (const file of files) {
      const code = withoutComments(readFileSync(file, 'utf8'));
      expect(TIER_NAME.exec(code)?.[0] ?? null, file).toBeNull();
    }
    // The gate itself: the event's plan's setting, nothing else.
    const gate = withoutComments(readFileSync(join(dir, 'invitation-design-plan.util.ts'), 'utf8'));
    expect(gate).toMatch(/plan\?\.values\.invitationDesignsEnabled/);
  });
});

// ── 3. Grants that include designs ────────────────────────────

describe('a grant that includes invitation designs', () => {
  it('a Free organisation and a new sign-up each get the design and its files, and can edit it, though no plan of theirs has designs', async () => {
    await designsOffEverywhere();
    const tier = await createCustomTier({ invitationDesignsEnabled: false });
    customTierIds.push(tier.id);
    const templateId = await templateWithDesign();

    const free = await tenantOn();
    const until = new Date(Date.now() + 60 * 60 * 1000);
    // Left out: on by default, since the template has a design.
    const res = await grant({ sourceEventId: templateId, name: 'Christmas', firstDate: '2027-12-20', grantedCustomTierId: tier.id, tenantIds: [free.tenantId], toAllTenants: true, allTenantsUntil: until.toISOString() });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    const grantId = res.body.data.id as string;
    expect(res.body.data.includesInvitationDesigns).toBe(true);
    expect(res.body.data.recipients[0]).toMatchObject({ tenantId: free.tenantId, status: 'DELIVERED' });

    // A sign-up after the grant, reached by the sweep.
    const signUp = await tenantOn();
    expect(await eventGrantService.sweep({ tenantIds: [signUp.tenantId] })).toEqual({ delivered: 1, failed: 0 });

    for (const t of [free, signUp]) {
      const copy = await copyOf(grantId, t.tenantId);
      expect(copy.grantedInvitationDesigns).toBe(true);
      const full = await prisma.event.findUniqueOrThrow({ where: { id: copy.id }, include: { eventPass: true, eventDays: true } });
      const tenant = await prisma.tenant.findUniqueOrThrow({ where: { id: t.tenantId } });
      expect((await resolveEventPlan(tenant, full)).values.invitationDesignsEnabled).toBe(true);
      await expectDesignedAndEditable(copy.id, t.tenantId, t.admin);
      // Only this event: the organisation's own events stay on its plan.
      const { event: own } = await createEventWithDay(t.tenantId, t.admin.id);
      expect((await signature(own.id, t.admin)).status).toBe(403);
    }
  }, 120_000);

  it('without designs: no design copied, and the copy can\'t be designed (today\'s behaviour)', async () => {
    await designsOffEverywhere();
    const tier = await createCustomTier({ invitationDesignsEnabled: false });
    customTierIds.push(tier.id);
    const templateId = await templateWithDesign();
    const t = await tenantOn();

    const res = await grant({ sourceEventId: templateId, firstDate: '2027-12-20', grantedCustomTierId: tier.id, tenantIds: [t.tenantId], includesInvitationDesigns: false });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    expect(res.body.data.includesInvitationDesigns).toBe(false);
    const copy = await copyOf(res.body.data.id, t.tenantId);
    expect(copy.grantedInvitationDesigns).toBe(false);
    expect(await prisma.invitationDesign.count({ where: { eventId: copy.id } })).toBe(0);
    expect(await prisma.storedFile.count({ where: { eventId: copy.id } })).toBe(0);
    expect((await signature(copy.id, t.admin)).status).toBe(403);

    // A tier with designs still brings them, as before.
    const withDesigns = await createCustomTier({ invitationDesignsEnabled: true });
    customTierIds.push(withDesigns.id);
    const u = await tenantOn();
    const res2 = await grant({ sourceEventId: templateId, firstDate: '2027-12-20', grantedCustomTierId: withDesigns.id, tenantIds: [u.tenantId], includesInvitationDesigns: false });
    await expectDesignedAndEditable((await copyOf(res2.body.data.id, u.tenantId)).id, u.tenantId, u.admin);

    // A template with no design: off by default; a non-boolean is refused.
    const plain = await newTemplate();
    const res3 = await grant({ sourceEventId: plain, firstDate: '2027-12-20', grantedCustomTierId: tier.id, tenantIds: [t.tenantId] });
    expect(res3.body.data.includesInvitationDesigns).toBe(false);
    const bad = await grant({ sourceEventId: plain, firstDate: '2027-12-20', grantedCustomTierId: tier.id, tenantIds: [t.tenantId], includesInvitationDesigns: 'yes' });
    expect(bad.status).toBe(422);
    expect(bad.body.code).toBe('EVENT_GRANT_DESIGNS_INVALID');
  }, 120_000);
});

// ── 4. Copies delivered without the design ────────────────────

describe('apply-design: copies delivered without the design get it', () => {
  it('adds it with new files only where the copy never had a design, reports the counts, and is safe to run again', async () => {
    await designsOffEverywhere();
    const tier = await createCustomTier({ invitationDesignsEnabled: false });
    customTierIds.push(tier.id);
    const templateId = await templateWithDesign();
    const bare = await tenantOn();
    const designed = await tenantOn();
    const gone = await tenantOn();

    // As in production: delivered before designs came with it.
    const res = await grant({ sourceEventId: templateId, firstDate: '2027-12-20', grantedCustomTierId: tier.id, tenantIds: [bare.tenantId, designed.tenantId, gone.tenantId], includesInvitationDesigns: false });
    const grantId = res.body.data.id as string;
    const bareCopy = await copyOf(grantId, bare.tenantId);
    const designedCopy = await copyOf(grantId, designed.tenantId);
    const goneCopy = await copyOf(grantId, gone.tenantId);
    expect(await prisma.invitationDesign.count({ where: { eventId: { in: [bareCopy.id, designedCopy.id, goneCopy.id] } } })).toBe(0);

    // One organiser made their own (an upload, open to every plan); another archived the copy.
    const up = await signedUpload({ kind: 'INVITATION_DESIGN', tenantId: designed.tenantId, eventId: designedCopy.id, uploadedBy: { userId: designed.admin.id }, format: 'png', bytes: 100_000 });
    const own = await request(app).put(`/api/events/${designedCopy.id}/invitation-design`).set(headersFor(designed.admin)).send({
      kind: 'UPLOAD', imageUrl: up.url, cloudinaryPublicId: up.publicId, width: 1080, height: 1350, altText: 'Ours',
    });
    expect(own.status, JSON.stringify(own.body)).toBe(200);
    await prisma.event.update({ where: { id: goneCopy.id }, data: { isArchived: true, archivedAt: new Date() } });

    const apply = (body: Record<string, unknown> = {}) => request(app).post(`/api/admin/event-grants/${grantId}/apply-design`).set(asSuper()).send(body);

    // A dry run changes nothing.
    const dry = await apply({ dryRun: true });
    expect(dry.status, JSON.stringify(dry.body)).toBe(200);
    expect(dry.body.data).toMatchObject({ dryRun: true, includesInvitationDesigns: false, copies: 3, updated: 1, alreadyHadDesign: 1, skippedInactive: 1, failed: [] });
    expect(await prisma.invitationDesign.count({ where: { eventId: bareCopy.id } })).toBe(0);
    expect((await prisma.eventGrant.findUniqueOrThrow({ where: { id: grantId } })).includesInvitationDesigns).toBe(false);

    const first = await apply();
    expect(first.body.data).toMatchObject({ dryRun: false, includesInvitationDesigns: true, copies: 3, updated: 1, alreadyHadDesign: 1, skippedInactive: 1, failed: [] });
    await expectDesignedAndEditable(bareCopy.id, bare.tenantId, bare.admin);
    // The organiser's own design is untouched.
    const theirs = await prisma.invitationDesign.findMany({ where: { eventId: designedCopy.id } });
    expect(theirs).toHaveLength(1);
    expect(theirs[0]).toMatchObject({ kind: 'UPLOAD', cloudinaryPublicId: up.publicId, altText: 'Ours', isArchived: false });
    expect(await prisma.adminAuditEntry.count({ where: { action: 'EVENT_GRANT_DESIGN_ADDED', tenantId: bare.tenantId } })).toBe(1);
    expect(await prisma.adminAuditEntry.count({ where: { action: 'EVENT_GRANT_DESIGN_APPLIED', details: { path: ['grantId'], equals: grantId } } })).toBe(1);

    // Again: nothing more to do (the first copy now has its design).
    const again = await apply();
    expect(again.body.data).toMatchObject({ updated: 0, alreadyHadDesign: 2, skippedInactive: 1, failed: [] });
    expect(await prisma.invitationDesign.count({ where: { eventId: bareCopy.id, isArchived: false } })).toBe(1);

    // A later recipient gets it with the copy.
    const later = await tenantOn();
    await request(app).post(`/api/admin/event-grants/${grantId}/recipients`).set(asSuper()).send({ tenantIds: [later.tenantId] });
    await expectDesignedAndEditable((await copyOf(grantId, later.tenantId)).id, later.tenantId, later.admin);
  }, 180_000);

  it('a template with no design is refused; a tenant can\'t reach it', async () => {
    const tier = await createCustomTier();
    customTierIds.push(tier.id);
    const plain = await newTemplate();
    const t = await tenantOn();
    const res = await grant({ sourceEventId: plain, firstDate: '2027-12-20', grantedCustomTierId: tier.id, tenantIds: [t.tenantId] });
    const refused = await request(app).post(`/api/admin/event-grants/${res.body.data.id}/apply-design`).set(asSuper()).send({});
    expect(refused.status).toBe(422);
    expect(refused.body.code).toBe('EVENT_GRANT_TEMPLATE_NO_DESIGN');
    expect((await request(app).post(`/api/admin/event-grants/${res.body.data.id}/apply-design`).set(headersFor(t.admin)).send({})).status).toBe(404);
  }, 60_000);
});

// ── 5. Templates in the internal organisation ─────────────────

describe('the super admin designs templates whatever the internal organisation\'s plan', () => {
  it('saves a CANVAS design on a template with designs off on every standard tier', async () => {
    await designsOffEverywhere();
    const templateId = await newTemplate();
    expect((await signature(templateId, superAdmin)).status).toBe(200);
    const saved = await saveCanvas(templateId, internalTenantId, superAdmin);
    expect(saved.status, JSON.stringify(saved.body)).toBe(200);
    expect(saved.body.data).toMatchObject({ kind: 'CANVAS', editable: true });
  }, 60_000);
});
