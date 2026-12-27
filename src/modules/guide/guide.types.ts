import { type GuidePosterUrls, type GuideVideoUrls } from '../../shared/cloudinary/guide-video-delivery.util.js';

export const GUIDE_ERROR_CODES = {
  FIELD_INVALID: 'GUIDE_FIELD_INVALID',
  FOLDER_NOT_FOUND: 'GUIDE_FOLDER_NOT_FOUND',
  VIDEO_NOT_FOUND: 'GUIDE_VIDEO_NOT_FOUND',
  FOLDER_NOT_EMPTY: 'GUIDE_FOLDER_NOT_EMPTY',
  ORDER_INVALID: 'GUIDE_ORDER_INVALID',
  VIDEO_TOO_LARGE: 'GUIDE_VIDEO_TOO_LARGE',
} as const;

export interface AdminGuideVideo extends GuideVideoUrls {
  id: string;
  folderId: string;
  title: string;
  description: string | null;
  sortOrder: number;
  isPublished: boolean;
  publicId: string;
  bytes: number | null;
  durationSeconds: number | null;
  width: number | null;
  height: number | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface AdminGuideFolder {
  id: string;
  name: string;
  description: string | null;
  sortOrder: number;
  isPublished: boolean;
  createdAt: Date;
  updatedAt: Date;
  videos: AdminGuideVideo[];
}

// GET /public/v1/guide: an allowlist.
export interface PublicGuideVideo extends GuideVideoUrls, GuidePosterUrls {
  id: string;
  title: string;
  description: string | null;
  durationSeconds: number | null;
  width: number | null;
  height: number | null;
}

export interface PublicGuideFolder {
  id: string;
  name: string;
  description: string | null;
  videos: PublicGuideVideo[];
}
