import { randomUUID } from 'crypto';
import { type StoredFileStatus } from '@prisma/client';
import prisma from '../../src/shared/prisma/prisma.client.js';

// ─────────────────────────────────────────
//  An event's active design, written straight to the database (the save
//  route is tested in tests/invitation-design/): a CANVAS design with its
//  rendered card's StoredFile (DESIGN_RENDER) in the status asked for, or
//  none; an UPLOAD; a leftover row of the retired template engine (until
//  the clean-up migration drops its kind). removeDesigns before the event goes
//  (InvitationDesign has no cascade from Event).
// ─────────────────────────────────────────

export interface CanvasDesignOptions {
  format?: '4:5' | '9:16';
  envelopeColor?: string;
  altText?: string;
  // The card file's status; null: no card file at all.
  cardStatus?: StoredFileStatus | null;
}

export const addCanvasDesign = async (eventId: string, tenantId: string, userId: string, opts: CanvasDesignOptions = {}) => {
  const cardStatus = opts.cardStatus === undefined ? 'ATTACHED' : opts.cardStatus;
  const card = cardStatus
    ? await prisma.storedFile.create({
        data: {
          publicId: `dev/t/${tenantId}/e/${eventId}/design-render/${randomUUID()}`,
          resourceType: 'IMAGE',
          kind: 'DESIGN_RENDER',
          tenantId,
          eventId,
          format: 'png',
          bytes: 1000,
          status: cardStatus,
          uploadedByUserId: userId,
          uploadedAt: new Date(),
          attachedAt: new Date(),
        },
      })
    : null;
  const design = await prisma.invitationDesign.create({
    data: {
      eventId,
      kind: 'CANVAS',
      document: { version: '7.4.0', objects: [] },
      documentVersion: 1,
      format: opts.format ?? '4:5',
      svgMarkup: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1080 1350"></svg>',
      pngStoredFileId: card?.id ?? null,
      envelopeColor: opts.envelopeColor ?? '#1F3A5F',
      sealColor: '#C9A227',
      altText: opts.altText ?? 'Navy card with gold lettering',
      hasRsvpButton: false,
      createdBy: userId,
      updatedBy: userId,
    },
  });
  return { design, card };
};

export const addUploadDesign = (eventId: string, userId: string, cloudName: string) =>
  prisma.invitationDesign.create({
    data: {
      eventId,
      kind: 'UPLOAD',
      imageUrl: `https://res.cloudinary.com/${cloudName}/image/upload/v1700000000/dev/upload-design.png`,
      cloudinaryPublicId: 'dev/upload-design',
      width: 1200,
      height: 1500,
      altText: 'Ivory card with gold lettering',
      createdBy: userId,
      updatedBy: userId,
    },
  });

// A row of the retired template engine's kind, as one left in a database
// from before EG-64: what the code must treat as no design. Removed with
// the kind by the clean-up migration.
export const addLeftoverTemplateDesign = (eventId: string, userId: string, opts: { isArchived?: boolean } = {}) =>
  prisma.invitationDesign.create({
    data: {
      eventId, kind: 'TEMPLATE', templateId: 'classic', templateVersion: 1, overrides: { elements: {} },
      isArchived: opts.isArchived ?? false, createdBy: userId, updatedBy: userId,
    },
  });

export const removeDesigns = async (eventIds: string[]) => {
  const designs = await prisma.invitationDesign.findMany({ where: { eventId: { in: eventIds } }, select: { pngStoredFileId: true } });
  await prisma.invitationDesign.deleteMany({ where: { eventId: { in: eventIds } } });
  const fileIds = designs.map((d) => d.pngStoredFileId).filter((id): id is string => !!id);
  if (fileIds.length) await prisma.storedFile.deleteMany({ where: { id: { in: fileIds } } });
};
