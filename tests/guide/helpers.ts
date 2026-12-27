import request from 'supertest';
import app from '../../src/app.js';
import { headersFor, prisma, type Actor } from '../helpers/team.js';
import { signedUpload } from '../helpers/storage.js';
import { fakeCloudinary } from '../helpers/fake-cloudinary.js';

export const INTERNAL = 'evelope_internal';
export const GUIDE = '/api/admin/guide';
export const MB = 1024 * 1024;

export const call = (actor: Actor, method: 'get' | 'post' | 'put' | 'delete', path = '', body?: object) => {
  const req = request(app)[method](`${GUIDE}${path}`).set(headersFor(actor));
  return body === undefined ? req : req.send(body);
};

export const makeFolder = async (actor: Actor, body: Record<string, unknown> = {}): Promise<string> => {
  const res = await call(actor, 'post', '/folders', { name: 'Getting started', ...body });
  if (res.status !== 201) throw new Error(JSON.stringify(res.body));
  return res.body.data.id as string;
};

// Signed through the real service and "uploaded" to the fake Cloudinary.
export const uploadVideo = async (actor: Actor, o: { bytes?: number; duration?: number; uploaded?: boolean } = {}) => {
  const file = await signedUpload({
    kind: 'GUIDE_VIDEO', tenantId: INTERNAL, eventId: null, mediaType: 'VIDEO', uploadedBy: { userId: actor.id },
    bytes: o.bytes ?? 12 * MB, width: 1080, height: 1920, ...(o.uploaded === undefined ? {} : { uploaded: o.uploaded }),
  });
  const asset = fakeCloudinary.assets.get(file.publicId);
  if (asset && o.duration !== undefined) asset.duration = o.duration;
  return file;
};

export const makeVideo = async (actor: Actor, folderId: string, body: Record<string, unknown> = {}) => {
  const file = await uploadVideo(actor, { duration: 61.4 });
  const res = await call(actor, 'post', '/videos', { folderId, publicId: file.publicId, title: 'Create an event', ...body });
  if (res.status !== 201) throw new Error(JSON.stringify(res.body));
  return { id: res.body.data.id as string, publicId: file.publicId, fileId: file.fileId, data: res.body.data };
};

export const cleanGuide = async (actorIds: string[]): Promise<void> => {
  await prisma.guideVideo.deleteMany({ where: { createdById: { in: actorIds } } });
  await prisma.guideFolder.deleteMany({ where: { createdById: { in: actorIds } } });
  await prisma.storedFile.deleteMany({ where: { kind: 'GUIDE_VIDEO', uploadedByUserId: { in: actorIds } } });
  await prisma.adminAuditEntry.deleteMany({ where: { actorUserId: { in: actorIds } } });
};
