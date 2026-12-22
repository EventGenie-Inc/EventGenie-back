import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, vi } from 'vitest';
import request from 'supertest';

// ─────────────────────────────────────────
//  TICKET 16, ROUND 1: THE ORGANISATION'S EVENT LIST
//
//  Every event card shows a picture: the cover image, else the invitation
//  design's card (an UPLOAD's image, a CANVAS design's rendered card while
//  its file is ATTACHED), else null (the frontend's default card): each
//  event carries cardImageUrl and cardImageSource, never the design.
//
//  The list is filtered by state on the server: ?state=ACTIVE (the
//  default: not archived), DRAFT, PUBLISHED, COMPLETED, CANCELLED, ARCHIVED
//  or ALL; the older ?archived=true is ARCHIVED.
// ─────────────────────────────────────────

import app from '../../src/app.js';
import { createActor, createEventWithDay, createTenant, deleteTenantsDeep, headersFor, installFirebaseMock, prisma, type Actor } from '../helpers/team.js';
import { addCanvasDesign, addUploadDesign, removeDesigns } from '../helpers/design-card.js';
import { EVENT_CARD_TRANSFORM } from '../../src/modules/event/event-card-image.util.js';

vi.setConfig({ testTimeout: 60_000 });

const CLOUD = 'democloud';
const tenantIds: string[] = [];
const eventIds: string[] = [];
let tenantId: string;
let admin: Actor;

beforeAll(async () => {
  const tenant = await createTenant();
  tenantId = tenant.id;
  tenantIds.push(tenantId);
  admin = await createActor('TENANT_ADMIN', tenantId);
});

beforeEach(() => {
  installFirebaseMock();
  vi.stubEnv('CLOUDINARY_CLOUD_NAME', CLOUD);
  vi.stubEnv('CLOUDINARY_API_KEY', 'test-key');
  vi.stubEnv('CLOUDINARY_API_SECRET', 'test-secret');
});

afterEach(() => vi.unstubAllEnvs());

afterAll(async () => {
  await removeDesigns(eventIds);
  await deleteTenantsDeep(tenantIds);
}, 120_000);

const newEvent = async (name: string, data: Record<string, unknown> = {}, dayDate?: Date) => {
  const { event, day } = await createEventWithDay(tenantId, admin.id, `${name} ${Math.random().toString(36).slice(2, 8)}`);
  eventIds.push(event.id);
  if (Object.keys(data).length) await prisma.event.update({ where: { id: event.id }, data });
  if (dayDate) await prisma.eventDay.update({ where: { id: day.id }, data: { date: dayDate } });
  return event;
};

const list = (query = '') => request(app).get(`/api/events${query}`).set(headersFor(admin));
const ids = (res: request.Response) => (res.body.data as { id: string }[]).map((e) => e.id);
const find = (res: request.Response, id: string) => (res.body.data as Record<string, unknown>[]).find((e) => e['id'] === id);

describe("an event card's picture", () => {
  it('the cover image first; the design is never sent', async () => {
    const event = await newEvent('Covered', { coverImageUrl: 'https://res.cloudinary.com/democloud/image/upload/v1/cover.jpg' });
    await addUploadDesign(event.id, admin.id, CLOUD);
    const res = await list();
    expect(res.status).toBe(200);
    expect(find(res, event.id)).toMatchObject({
      cardImageUrl: 'https://res.cloudinary.com/democloud/image/upload/v1/cover.jpg',
      cardImageSource: 'COVER',
    });
    expect(find(res, event.id)).not.toHaveProperty('invitationDesigns');
  });

  it("no cover: an UPLOAD design's own image", async () => {
    const event = await newEvent('Uploaded');
    await addUploadDesign(event.id, admin.id, CLOUD);
    expect(find(await list(), event.id)).toMatchObject({
      cardImageUrl: `https://res.cloudinary.com/${CLOUD}/image/upload/v1700000000/dev/upload-design.png`,
      cardImageSource: 'INVITATION_DESIGN',
    });
  });

  it("no cover: a CANVAS design's rendered card, as a JPEG at most 800px wide", async () => {
    const event = await newEvent('Canvas');
    const { card } = await addCanvasDesign(event.id, tenantId, admin.id);
    expect(find(await list(), event.id)).toMatchObject({
      cardImageUrl: `https://res.cloudinary.com/${CLOUD}/image/upload/${EVENT_CARD_TRANSFORM}/${card!.publicId}.jpg`,
      cardImageSource: 'INVITATION_DESIGN',
    });
    expect(EVENT_CARD_TRANSFORM).toBe('f_jpg,q_auto,w_800,c_limit');
  });

  it('a CANVAS card no longer ATTACHED, no design, or designs switched off: null (the default card)', async () => {
    const gone = await newEvent('Card gone');
    await addCanvasDesign(gone.id, tenantId, admin.id, { cardStatus: 'DELETE_REQUESTED' });
    const none = await newEvent('No design');
    const off = await newEvent('Designs off');
    await addUploadDesign(off.id, admin.id, CLOUD);

    const res = await list();
    expect(find(res, gone.id)).toMatchObject({ cardImageUrl: null, cardImageSource: null });
    expect(find(res, none.id)).toMatchObject({ cardImageUrl: null, cardImageSource: null });
    expect(find(res, off.id)).toMatchObject({ cardImageSource: 'INVITATION_DESIGN' });

    vi.stubEnv('FEATURES_DISABLED', 'invitationDesigns');
    expect(find(await list(), off.id)).toMatchObject({ cardImageUrl: null, cardImageSource: null });
  });

  it('archived events carry their picture too', async () => {
    const event = await newEvent('Archived card', { isArchived: true, archivedAt: new Date() });
    await addUploadDesign(event.id, admin.id, CLOUD);
    expect(find(await list('?state=ARCHIVED'), event.id)).toMatchObject({ cardImageSource: 'INVITATION_DESIGN' });
  });
});

describe('the event list by state', () => {
  let draft: string, live: string, finished: string, cancelled: string, archived: string;

  beforeAll(async () => {
    draft = (await newEvent('Draft', { status: 'DRAFT' })).id;
    live = (await newEvent('Live')).id; // its day is 2027-03-01
    finished = (await newEvent('Finished', {}, new Date('2025-01-01'))).id;
    cancelled = (await newEvent('Cancelled', { status: 'CANCELLED' })).id;
    archived = (await newEvent('Gone', { isArchived: true, archivedAt: new Date() })).id;
  });

  const mine = (res: request.Response) => ids(res).filter((id) => [draft, live, finished, cancelled, archived].includes(id)).sort();
  const expectState = async (query: string, expected: string[]) => {
    const res = await list(query);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(mine(res)).toEqual([...expected].sort());
  };

  it('ACTIVE by default: every event not archived, as before', async () => {
    await expectState('', [draft, live, finished, cancelled]);
    await expectState('?state=ACTIVE', [draft, live, finished, cancelled]);
    await expectState('?state=active', [draft, live, finished, cancelled]);
  });

  it('each status, by what the card shows (COMPLETED once its last day has ended)', async () => {
    await expectState('?state=DRAFT', [draft]);
    await expectState('?state=PUBLISHED', [live]);
    await expectState('?state=COMPLETED', [finished]);
    await expectState('?state=CANCELLED', [cancelled]);
    const completed = find(await list('?state=COMPLETED'), finished);
    expect(completed).toMatchObject({ status: 'COMPLETED' });
  });

  it('ARCHIVED and ALL; the older archived=true still works', async () => {
    await expectState('?state=ARCHIVED', [archived]);
    await expectState('?archived=true', [archived]);
    await expectState('?archived=false', [draft, live, finished, cancelled]);
    await expectState('?state=ALL', [draft, live, finished, cancelled, archived]);
  });

  it('an unknown state, or state and archived together: 400', async () => {
    expect((await list('?state=LIVE')).status).toBe(400);
    expect((await list('?state=ARCHIVED&archived=true')).status).toBe(400);
    expect((await list('?archived=yes')).status).toBe(400);
  });
});
