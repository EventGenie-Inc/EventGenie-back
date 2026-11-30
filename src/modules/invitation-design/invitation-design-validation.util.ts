import { HttpError } from '../../shared/errors/http-error.js';
import { invitationDesignFolders, isCloudinaryDeliveryUrlFor, isSignedPublicIdInAnyFolder } from '../upload/upload-folders.js';
import { uploadNotFound } from '../storage/stored-file.service.js';
import { CANVAS_ERROR_CODES } from './canvas-design.constants.js';
import { type PutUploadDesignDto } from './invitation-design.types.js';

// ─────────────────────────────────────────
//  INVITATION DESIGN — an UPLOAD save's checks (a CANVAS save has its own:
//  canvas-design-input.util.ts and the document and SVG modules).
//
//  Every key is on an allowlist and every value has a fixed format; an
//  unknown key is a 422, not ignored: silently dropping it would let a
//  client believe it was saved. Every failure is 422 with a message an
//  organiser can act on.
// ─────────────────────────────────────────

export const INVITATION_ALT_TEXT_MAX_CHARS = 300;

// A sanity ceiling on reported pixel dimensions, far beyond any real
// design (A3 at 600dpi is ~7000x9900).
const IMAGE_DIMENSION_MAX = 20000;

const UPLOAD_BODY_KEYS: ReadonlySet<string> = new Set(['kind', 'imageUrl', 'cloudinaryPublicId', 'width', 'height', 'altText', 'bytes']);

// The template engine's kind, retired by EG-64 (STEERING "Invitation
// designs"): refused by name, so an old client learns why. Becomes an
// unknown kind once the clean-up migration drops it from the enum.
const RETIRED_KINDS: ReadonlySet<unknown> = new Set(['TEMPLATE']);

const invalid = (message: string): HttpError => new HttpError(422, message);

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const assertOnlyKeys = (obj: Record<string, unknown>, allowed: ReadonlySet<string>, where: string): void => {
  const unknown = Object.keys(obj).filter((key) => !allowed.has(key));
  if (unknown.length > 0) {
    throw invalid(
      `${where} has ${unknown.length === 1 ? 'a setting' : 'settings'} that can't be saved: ${unknown.map((k) => `'${k}'`).join(', ')}. ` +
      `Only ${[...allowed].join(', ')} are allowed.`
    );
  }
};

// The publicId must be one this backend signed for THIS event
// (upload-signature generates `<folder>/<uuid>`), which stops one event's
// design pointing at another event's or tenant's asset; and the imageUrl
// must be our Cloudinary delivery URL for exactly that publicId, so the
// two cannot disagree. See upload-folders.ts for both checks.
const assertUploadLocation = (imageUrl: unknown, publicId: unknown, ctx: { cloudName: string; tenantId: string; eventId: string }): void => {
  // This environment's folder, or the legacy one for a design stored
  // before 2026-11 and sent back unchanged. A new upload must also be one
  // this server signed (invitation-design.service.ts, through its
  // StoredFile).
  if (!isSignedPublicIdInAnyFolder(publicId, invitationDesignFolders(ctx.tenantId, ctx.eventId))) {
    // Signed for another event's or tenant's folder: not valid for this
    // owner, so the same refusal as every upload in that case.
    throw uploadNotFound("This image wasn't uploaded for this event. Upload it again from this event's design page.");
  }

  if (!isCloudinaryDeliveryUrlFor(imageUrl, {
    cloudName: ctx.cloudName, resourceType: 'image', publicId, extensions: ['jpg', 'jpeg', 'png', 'webp'],
  })) {
    throw invalid("The image link must be the one our uploader returned for this image. Upload it again from this event's design page.");
  }
};

const assertDimension = (value: unknown, name: string): number => {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1 || value > IMAGE_DIMENSION_MAX) {
    throw invalid(`The image ${name} must be a whole number of pixels between 1 and ${IMAGE_DIMENSION_MAX}.`);
  }
  return value;
};

// A PUT body that isn't a CANVAS design (the service sends those to
// putCanvas first): an UPLOAD, checked; a retired kind, 422
// DESIGN_KIND_RETIRED; anything else, 422.
export const assertValidDesignInput = (
  body: unknown,
  ctx: { cloudName: string; tenantId: string; eventId: string }
): PutUploadDesignDto => {
  if (!isPlainObject(body)) {
    throw invalid("Send the design as { kind: 'UPLOAD', ... } or { kind: 'CANVAS', ... }.");
  }

  if (RETIRED_KINDS.has(body['kind'])) {
    throw new HttpError(
      422,
      "Template designs are no longer available. Design your invitation in the editor, or upload your own image.",
      CANVAS_ERROR_CODES.KIND_RETIRED
    );
  }

  if (body['kind'] !== 'UPLOAD') {
    throw invalid("The design kind must be 'UPLOAD' or 'CANVAS'.");
  }

  assertOnlyKeys(body, UPLOAD_BODY_KEYS, 'An uploaded design');

  assertUploadLocation(body['imageUrl'], body['cloudinaryPublicId'], ctx);
  const width = assertDimension(body['width'], 'width');
  const height = assertDimension(body['height'], 'height');

  // `bytes` (what the browser says the upload weighed) is accepted for an
  // older frontend and ignored: the size that counts is Cloudinary's own,
  // checked when a new image is saved (invitation-design.service.ts).

  let altText: string | null = null;
  const rawAlt = body['altText'];
  if (rawAlt !== undefined && rawAlt !== null) {
    if (typeof rawAlt !== 'string') throw invalid('The image description must be plain text.');
    const trimmed = rawAlt.trim();
    if ([...trimmed].length > INVITATION_ALT_TEXT_MAX_CHARS) {
      throw invalid(`The image description is too long. Keep it to ${INVITATION_ALT_TEXT_MAX_CHARS} characters or fewer.`);
    }
    altText = trimmed.length > 0 ? trimmed : null;
  }

  return {
    kind: 'UPLOAD',
    imageUrl: body['imageUrl'] as string,
    cloudinaryPublicId: body['cloudinaryPublicId'] as string,
    width,
    height,
    altText,
  };
};
