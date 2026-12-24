import prisma from '../../shared/prisma/prisma.client.js';
import { INVITE_TOKEN_USABLE } from '../registration-approval/registration-approval-gate.util.js';
import { ACTIVE_DESIGN } from '../invitation-design/design-kinds.js';

// ─────────────────────────────────────────
//  What a link preview may read: the EVENT behind a share link and its
//  design's card, never the invite's guest. Both lookups `select` only the
//  event's columns below, so no guest name, contact detail or answer can
//  reach a preview, whatever is added to the guest models later.
// ─────────────────────────────────────────
const PREVIEW_EVENT_SELECT = {
  id: true,
  name: true,
  hostName: true,
  status: true,
  visibility: true,
  isArchived: true,
  coverImageUrl: true,
  coverImagePublicId: true,
  // Live days, earliest first: the effective status (a finished event is
  // COMPLETED) and a public event's date and venue.
  eventDays: {
    where: { isArchived: false },
    orderBy: { date: 'asc' },
    select: { date: true, endTime: true, location: true, locationType: true },
  },
  invitationDesigns: {
    where: ACTIVE_DESIGN,
    take: 1,
    select: { kind: true, altText: true, envelopeColor: true, pngStoredFile: { select: { publicId: true, status: true } } },
  },
} as const;

export const sharePreviewRepository = {
  // A text's short link: the invite's code under the same `where` as POST
  // /api/rsvp/short-link (INVITE_TOKEN_USABLE), so a removed, pending or
  // declined guest's code, or an archived invite's, previews as unknown.
  findEventByShortCode: async (shortCode: string) =>
    (
      await prisma.invite.findUnique({
        where: { shortCode, ...INVITE_TOKEN_USABLE },
        select: { event: { select: PREVIEW_EVENT_SELECT } },
      })
    )?.event ?? null,

  // A public event's link: its share token, as the registration page's
  // lookup (eventRepository.findByShareToken) finds it.
  findEventByShareToken: (shareToken: string) =>
    prisma.event.findFirst({ where: { shareToken, isArchived: false }, select: PREVIEW_EVENT_SELECT }),
};

export type PreviewEvent = NonNullable<Awaited<ReturnType<typeof sharePreviewRepository.findEventByShareToken>>>;

// A vendor page's preview (Ticket 21): the space's name, description and
// cover picture only, read once vendor-page.service.ts has said the page is
// available.
export const findVendorPreview = (vendorSpaceId: string) =>
  prisma.vendorSpace.findUnique({
    where: { id: vendorSpaceId },
    select: { name: true, description: true, imageUrl: true, imagePublicId: true },
  });
