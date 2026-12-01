import { resolveEffectiveStatus } from '../event/event-status.util.js';
import { isFeatureEnabled } from '../../shared/features/feature-flags.js';
import { formatGuestDate } from '../../shared/utils/guest-date.util.js';
import { frontendUrl } from '../../shared/utils/frontend-url.util.js';
import { ONLINE_VENUE_LABEL } from '../event-day/event-day-venue.util.js';
import { isShortCodeShaped } from '../invite/invite-short-code.service.js';
import { cloudinaryCloudName, cloudinaryJpegUrl, usableCardFile } from '../invitation-design/design-card-image.util.js';
import { isCloudinaryDeliveryUrlFor } from '../upload/upload-folders.js';
import {
  PUBLIC_EVENT_LINK_PATH,
  SHORT_LINK_PATH,
  frontendPublicEventTarget,
  frontendShortLinkTarget,
  shareBaseUrl,
} from '../../shared/utils/share-url.util.js';
import { sharePreviewRepository, type PreviewEvent } from './share-preview.repository.js';
import { type SharePreview, type SharePreviewImage } from './share-preview.types.js';

// ─────────────────────────────────────────
//  LINK PREVIEWS — what WhatsApp, iMessage, Google Messages and social
//  media show for a shared link (STEERING "Link previews").
//
//  The image, first that exists:
//    1. the design's rendered card (CANVAS, its file ATTACHED, while
//       invitationDesigns is on), padded (never cropped) onto 1200 × 630
//       in the design's envelope colour, so the whole portrait card shows;
//    2. the event's cover image (one of ours on Cloudinary), cropped to
//       fill 1200 × 630 with automatic focus;
//    3. the e-velope default (the frontend's /brand/e-velope-og-image.png,
//       1200 × 630).
//  Cloudinary images are JPEG with automatic quality, so they stay well
//  under the ~300 KB WhatsApp ignores images above.
//
//  The title is the event's name. The description: "<host> invites you"
//  for an invitation ("You're invited" without a host of its own); for a
//  public event, its first day's date and venue.
//
//  NEVER a guest's name, contact details or answers, on any link: the
//  lookups read the event only (share-preview.repository.ts). A cancelled,
//  archived, draft or unknown link (and a public event's link that is no
//  longer public, or with publicEvents off) is the default preview with a
//  neutral title, identical for every one of them, so a preview says
//  nothing about which applies; the person is still sent on to exactly
//  where the frontend link takes them today, which answers as it does now.
//  Neither the code nor the token is ever in an image URL.
// ─────────────────────────────────────────

export const PREVIEW_WIDTH = 1200;
export const PREVIEW_HEIGHT = 630;
export const CARD_PREVIEW_TRANSFORM = (hex: string) => `c_pad,w_${PREVIEW_WIDTH},h_${PREVIEW_HEIGHT},b_rgb:${hex},f_jpg,q_auto`;
export const COVER_PREVIEW_TRANSFORM = `c_fill,g_auto,w_${PREVIEW_WIDTH},h_${PREVIEW_HEIGHT},f_jpg,q_auto`;
export const DEFAULT_PREVIEW_PATH = '/brand/e-velope-og-image.png';

export const DEFAULT_PREVIEW_TITLE = 'e-velope | Make it Memorable';
export const DEFAULT_PREVIEW_DESCRIPTION = 'An invitation your guests actually open and answer in a tap.';
export const DEFAULT_PREVIEW_ALT = 'The e-velope logo';

const HEX_COLOUR = /^#([0-9A-Fa-f]{6})$/;
const COVER_EXTENSIONS = ['jpg', 'jpeg', 'png', 'webp', 'gif', 'avif', 'heic', 'heif'] as const;

export const defaultPreviewImage = (): SharePreviewImage => ({
  url: frontendUrl(DEFAULT_PREVIEW_PATH),
  type: 'image/png',
  width: PREVIEW_WIDTH,
  height: PREVIEW_HEIGHT,
  alt: DEFAULT_PREVIEW_ALT,
});

const cardImage = (event: PreviewEvent): SharePreviewImage | null => {
  if (!isFeatureEnabled('invitationDesigns')) return null;
  const design = event.invitationDesigns[0];
  if (design?.kind !== 'CANVAS') return null;
  const card = usableCardFile(design.pngStoredFile);
  if (!card) return null;
  const hex = HEX_COLOUR.exec(design.envelopeColor ?? '')?.[1]?.toUpperCase() ?? 'FFFFFF';
  const url = cloudinaryJpegUrl(card.publicId, CARD_PREVIEW_TRANSFORM(hex));
  return url
    ? { url, type: 'image/jpeg', width: PREVIEW_WIDTH, height: PREVIEW_HEIGHT, alt: design.altText?.trim() || `Invitation to ${event.name}` }
    : null;
};

// Only a cover that is one of ours: its URL is exactly its public id's
// delivery URL in this account. An externally hosted cover (an old pasted
// link) can't be resized, so it is left out rather than sent as is.
const coverImage = (event: PreviewEvent): SharePreviewImage | null => {
  const cloudName = cloudinaryCloudName();
  const publicId = event.coverImagePublicId;
  if (!cloudName || !publicId) return null;
  if (!isCloudinaryDeliveryUrlFor(event.coverImageUrl, { cloudName, resourceType: 'image', publicId, extensions: COVER_EXTENSIONS })) return null;
  const url = cloudinaryJpegUrl(publicId, COVER_PREVIEW_TRANSFORM);
  return url ? { url, type: 'image/jpeg', width: PREVIEW_WIDTH, height: PREVIEW_HEIGHT, alt: event.name } : null;
};

const imageFor = (event: PreviewEvent): SharePreviewImage => cardImage(event) ?? coverImage(event) ?? defaultPreviewImage();

// Shown only for an event still going ahead (or finished): never a
// cancelled, draft or archived one.
const isPreviewable = (event: PreviewEvent): boolean => {
  if (event.isArchived) return false;
  const status = resolveEffectiveStatus(event);
  return status === 'PUBLISHED' || status === 'COMPLETED';
};

const sameName = (a: string, b: string): boolean => a.trim().toLowerCase() === b.trim().toLowerCase();

const invitationLine = (event: PreviewEvent): string => {
  const host = event.hostName?.trim();
  return host && !sameName(host, event.name) ? `${host} invites you` : "You're invited";
};

// A public event's first live day: its date, and its venue (or "Online").
const publicEventLine = (event: PreviewEvent): string => {
  const first = event.eventDays[0];
  if (!first) return invitationLine(event);
  const venue = first.locationType === 'ONLINE' ? ONLINE_VENUE_LABEL : first.location?.trim();
  return [formatGuestDate(first.date), venue].filter((p): p is string => !!p).join(' · ');
};

// The link as it was shared, for og:url: on the share host when one is set,
// else the frontend address the link stands for.
const sharedUrl = (path: string, fallback: string): string => {
  const base = shareBaseUrl();
  return base ? `${base}${path}` : fallback;
};

const fallbackPreview = (url: string, redirectTo: string): SharePreview => ({
  title: DEFAULT_PREVIEW_TITLE,
  description: DEFAULT_PREVIEW_DESCRIPTION,
  image: defaultPreviewImage(),
  url,
  redirectTo,
  found: false,
});

export const sharePreviewService = {
  // GET /r/:code (a text's short link).
  forShortCode: async (code: string): Promise<SharePreview> => {
    const redirectTo = frontendShortLinkTarget(code);
    const url = sharedUrl(`${SHORT_LINK_PATH}/${encodeURIComponent(code)}`, redirectTo);
    const event = isShortCodeShaped(code) ? await sharePreviewRepository.findEventByShortCode(code) : null;
    if (!event || !isPreviewable(event)) return fallbackPreview(url, redirectTo);
    return { title: event.name, description: invitationLine(event), image: imageFor(event), url, redirectTo, found: true };
  },

  // GET /e/:shareToken (a public event's link).
  forPublicEvent: async (shareToken: string): Promise<SharePreview> => {
    const redirectTo = frontendPublicEventTarget(shareToken);
    const url = sharedUrl(`${PUBLIC_EVENT_LINK_PATH}/${encodeURIComponent(shareToken)}`, redirectTo);
    const event = isFeatureEnabled('publicEvents') ? await sharePreviewRepository.findEventByShareToken(shareToken) : null;
    if (!event || event.visibility !== 'PUBLIC' || !isPreviewable(event)) return fallbackPreview(url, redirectTo);
    return { title: event.name, description: publicEventLine(event), image: imageFor(event), url, redirectTo, found: true };
  },

  // Answered without a lookup: rate-limited, or the lookup failed.
  fallback: fallbackPreview,
};
