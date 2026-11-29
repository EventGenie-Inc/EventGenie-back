import { type StoredFileStatus } from '@prisma/client';
import { requireCloudinaryConfig } from '../../shared/cloudinary/cloudinary.client.js';
import { CANVAS_FORMATS, CANVAS_WIDTH, isCanvasFormat } from './canvas-design.constants.js';

// ─────────────────────────────────────────
//  THE RENDERED CARD OUTSIDE THE GUEST PAGE
//
//  A CANVAS design's rendered card (pngStoredFileId, DESIGN_RENDER) is what
//  emails and link previews show: never the SVG (email clients and preview
//  tools don't draw SVG). Both deliver it through a Cloudinary
//  transformation as a JPEG, built from the file's own public id in this
//  account's cloud, never from a URL a client sent.
//
//  A card counts only while its file is ATTACHED: a file requested for
//  deletion, deleted, or gone (pngStoredFileId set null) is a missing card,
//  and the email or preview goes without it.
// ─────────────────────────────────────────

export interface CardFile {
  publicId: string;
  status: StoredFileStatus;
}

// This account's cloud, or null when Cloudinary isn't configured.
export const cloudinaryCloudName = (): string | null => {
  try {
    return requireCloudinaryConfig().cloudName;
  } catch {
    return null;
  }
};

// The file when it can still be delivered, else null.
export const usableCardFile = (file: CardFile | null | undefined): CardFile | null =>
  file && file.status === 'ATTACHED' ? file : null;

// A Cloudinary image delivered as a JPEG through `transform` (comma-joined
// parameters, one component). `.jpg` and f_jpg together, so the format
// never depends on the stored file's own extension. Null without a cloud.
export const cloudinaryJpegUrl = (publicId: string, transform: string): string | null => {
  const cloud = cloudinaryCloudName();
  return cloud ? `https://res.cloudinary.com/${cloud}/image/upload/${transform}/${publicId}.jpg` : null;
};

// The card's own pixel size, by its format (1080 wide).
export const cardSize = (format: string | null | undefined): { width: number; height: number } | null =>
  isCanvasFormat(format) ? { width: CANVAS_WIDTH, height: CANVAS_FORMATS[format] } : null;
