import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
import request from 'supertest';

// ─────────────────────────────────────────
//  PRODUCT GALLERY UPLOAD LIMIT (ticket 16 round 11)
//
//  A product takes up to 20 pictures, one signature each, so the upload
//  signature limit (10 per 5 minutes per user) stopped a vendor filling a
//  gallery. POST /api/uploads/signature with purpose VENDOR_PRODUCT now
//  has its own budget, 60 per 5 minutes per user; every other kind keeps
//  the 10.
//
//  This file gets its own limiter instances and its tests run in order,
//  so the counts carry from one test to the next.
// ─────────────────────────────────────────

import app from '../../src/app.js';
import { createActor, headersFor, installFirebaseMock, type Actor } from '../helpers/team.js';
import { saveTierConfigs, writeTierConfig } from '../helpers/tier-config.js';
import {
  PRODUCT_IMAGE_UPLOAD_SIGNATURES_PER_5_MIN,
  UPLOAD_SIGNATURES_PER_5_MIN,
} from '../../src/shared/middleware/rate-limit.middleware.js';
import { createService, createSpace, createVendorOrg, deleteVendorOrgs, type VendorOrg } from './helpers.js';

vi.setConfig({ testTimeout: 120_000 });

const tenantIds: string[] = [];
const extraUserIds: string[] = [];
let org: VendorOrg;
let superAdmin: Actor;
let productBody: Record<string, unknown>;
let spaceBody: Record<string, unknown>;
let restoreTiers: () => Promise<void> = async () => undefined;

beforeAll(async () => {
  restoreTiers = await saveTierConfigs(['ELEVATE']);
  await writeTierConfig('ELEVATE', { vendorMarketplace: true, maxVendorSpaces: null });
  org = await createVendorOrg(tenantIds);
  superAdmin = await createActor('SUPER_ADMIN', null);
  extraUserIds.push(superAdmin.id);
  const space = await createSpace(org.tenantId, org.admin.id);
  const service = await createService(space.id, org.admin.id);
  productBody = { purpose: 'VENDOR_PRODUCT', vendorSpaceId: space.id, vendorServiceId: service.id };
  spaceBody = { purpose: 'VENDOR_SPACE', vendorSpaceId: space.id };
}, 60_000);

beforeEach(() => installFirebaseMock());

afterAll(async () => {
  await deleteVendorOrgs(tenantIds.splice(0), extraUserIds);
  await restoreTiers();
}, 120_000);

const sign = (actor: Actor, body: Record<string, unknown>) =>
  request(app).post('/api/uploads/signature').set(headersFor(actor)).send(body);

const TOO_MANY = 'Too many upload requests. Please wait a few minutes and try again.';

describe('upload signature limits by kind', () => {
  it('the limits: 60 for a product picture, 10 for the rest', () => {
    expect(PRODUCT_IMAGE_UPLOAD_SIGNATURES_PER_5_MIN).toBe(60);
    expect(UPLOAD_SIGNATURES_PER_5_MIN).toBe(10);
  });

  it('21 product signatures in a row succeed (a full gallery and a retry)', async () => {
    for (let i = 1; i <= 21; i++) {
      const res = await sign(org.admin, productBody);
      expect(res.status, `product signature ${i}`).toBe(200);
    }
  });

  it('another kind keeps its 10, on a budget of its own', async () => {
    for (let i = 1; i <= UPLOAD_SIGNATURES_PER_5_MIN; i++) {
      const res = await sign(org.admin, spaceBody);
      expect(res.status, `space signature ${i}`).toBe(200);
    }
    const refused = await sign(org.admin, spaceBody);
    expect(refused.status).toBe(429);
    expect(refused.body.message).toBe(TOO_MANY);

    // The product budget is untouched by the space refusals.
    expect((await sign(org.admin, productBody)).status).toBe(200);
  });

  it('a product picture is refused past 60, and another user has their own budget', async () => {
    // 22 product signatures so far in this file.
    for (let i = 23; i <= PRODUCT_IMAGE_UPLOAD_SIGNATURES_PER_5_MIN; i++) {
      const res = await sign(org.admin, productBody);
      expect(res.status, `product signature ${i}`).toBe(200);
    }
    const refused = await sign(org.admin, productBody);
    expect(refused.status).toBe(429);
    expect(refused.body.message).toBe(TOO_MANY);

    expect((await sign(superAdmin, productBody)).status).toBe(200);
  });
});
