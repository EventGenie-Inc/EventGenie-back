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
  VENDOR_PAGE_LINK_PATH,
  frontendPublicEventTarget,
  frontendShortLinkTarget,
  frontendVendorPageTarget,
  shareBaseUrl,
  vendorPageLinkFor,
} from '../../shared/utils/share-url.util.js';
import { vendorPageService } from '../vendor-page/vendor-page.service.js';
import { findVendorPreview, sharePreviewRepository, type PreviewEvent } from './share-preview.repository.js';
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
// link) can't be resized, so it is left out rather than sent as is. Shared
// by an event's cover and a vendor's picture (Ticket 21).
const cloudinaryCoverImage = (imageUrl: string | null, publicId: string | null, alt: string): SharePreviewImage | null => {
  const cloudName = cloudinaryCloudName();
  if (!cloudName || !publicId) return null;
  if (!isCloudinaryDeliveryUrlFor(imageUrl, { cloudName, resourceType: 'image', publicId, extensions: COVER_EXTENSIONS })) return null;
  const url = cloudinaryJpegUrl(publicId, COVER_PREVIEW_TRANSFORM);
  return url ? { url, type: 'image/jpeg', width: PREVIEW_WIDTH, height: PREVIEW_HEIGHT, alt } : null;
};

const coverImage = (event: PreviewEvent): SharePreviewImage | null =>
  cloudinaryCoverImage(event.coverImageUrl, event.coverImagePublicId, event.name);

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

// A vendor page's description (Ticket 21): the vendor's own, on one line,
// cut at a word to about VENDOR_DESCRIPTION_MAX characters; without one,
// "<name> on e-velope".
export const VENDOR_DESCRIPTION_MAX = 160;

export const vendorPreviewDescription = (name: string, description: string | null): string => {
  const text = (description ?? '').replace(/\s+/g, ' ').trim();
  if (!text) return `${name.trim()} on e-velope`;
  if (text.length <= VENDOR_DESCRIPTION_MAX) return text;
  const cut = text.slice(0, VENDOR_DESCRIPTION_MAX - 1);
  const atWord = cut.lastIndexOf(' ') > VENDOR_DESCRIPTION_MAX / 2 ? cut.slice(0, cut.lastIndexOf(' ')) : cut;
  return `${atWord.replace(/[\s.,;:!?-]+$/, '')}…`;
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
    return {
      title: event.name,
      description: publicEventLine(event),
      image: imageFor(event),
      url,
      redirectTo,
      found: true,
      counts: { subjectType: 'EVENT', subjectId: event.id },
    };
  },

  // GET /v/:name (a vendor's public page, Ticket 21). Available (by
  // vendor-page.service.ts's one rule, the public API's): the vendor's
  // name, description and picture (else the e-velope default), og:url and
  // the canonical link the page's CURRENT link, and on to the app's page
  // under its current name, so an earlier name leads to the current one.
  // Unavailable, for any reason: the default preview, identical to every
  // other link that names nothing, sent on to the app's page for the name
  // as given (which says "This site is currently unavailable.").
  forVendorPage: async (name: string): Promise<SharePreview> => {
    const outcome = await vendorPageService.resolvePublicPage(name);
    const vendor = outcome.kind === 'UNAVAILABLE' ? null : await findVendorPreview(outcome.spaceId);
    if (outcome.kind === 'UNAVAILABLE' || !vendor) {
      return fallbackPreview(sharedUrl(`${VENDOR_PAGE_LINK_PATH}/${encodeURIComponent(name)}`, frontendVendorPageTarget(name)), frontendVendorPageTarget(name));
    }
    const url = vendorPageLinkFor(outcome.slug);
    return {
      title: vendor.name,
      description: vendorPreviewDescription(vendor.name, vendor.description),
      image: cloudinaryCoverImage(vendor.imageUrl, vendor.imagePublicId, vendor.name) ?? defaultPreviewImage(),
      url,
      canonicalUrl: url,
      redirectTo: frontendVendorPageTarget(outcome.slug),
      found: true,
      counts: { subjectType: 'VENDOR', subjectId: outcome.spaceId },
    };
  },

  // Answered without a lookup: rate-limited, or the lookup failed.
  fallback: fallbackPreview,
};
