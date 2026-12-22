import { type InvitationDesignKind, type Prisma, type StoredFileStatus } from '@prisma/client';
import { isFeatureEnabled } from '../../shared/features/feature-flags.js';
import { ACTIVE_DESIGN } from '../invitation-design/design-kinds.js';
import { cloudinaryJpegUrl, usableCardFile } from '../invitation-design/design-card-image.util.js';

// ─────────────────────────────────────────
//  AN EVENT CARD'S PICTURE (Ticket 16, Round 1; Levy, 22 Dec)
//
//  Every card in the organisation's event list, active or archived, shows a
//  picture: the event's cover image; else its invitation design's card (an
//  UPLOAD's own image, or a CANVAS design's rendered card while its file is
//  ATTACHED, as emails and link previews use it); else nothing here, and
//  the frontend shows its default card. Designs count only while the
//  invitationDesigns feature is on, as everywhere else.
//
//  Each event in the list carries cardImageUrl (null: the default card) and
//  cardImageSource ('COVER', 'INVITATION_DESIGN' or null). The design itself
//  is never sent with the list.
// ─────────────────────────────────────────

export type EventCardImageSource = 'COVER' | 'INVITATION_DESIGN';

// A card is small: the rendered card as a JPEG at most 800px wide, never
// enlarged, built from its public id in this account's cloud.
export const EVENT_CARD_TRANSFORM = 'f_jpg,q_auto,w_800,c_limit';

// What the list reads of an event's active design.
export const CARD_DESIGN_INCLUDE = {
  invitationDesigns: {
    where: ACTIVE_DESIGN,
    orderBy: { createdAt: 'desc' },
    take: 1,
    select: { kind: true, imageUrl: true, pngStoredFile: { select: { publicId: true, status: true } } },
  },
} as const satisfies Prisma.EventInclude;

export interface CardDesign {
  kind: InvitationDesignKind;
  imageUrl: string | null;
  pngStoredFile: { publicId: string; status: StoredFileStatus } | null;
}

const designCardUrl = (design: CardDesign | undefined): string | null => {
  if (!design || !isFeatureEnabled('invitationDesigns')) return null;
  if (design.kind === 'UPLOAD') return design.imageUrl?.trim() || null;
  if (design.kind === 'CANVAS') {
    const card = usableCardFile(design.pngStoredFile);
    return card ? cloudinaryJpegUrl(card.publicId, EVENT_CARD_TRANSFORM) : null;
  }
  return null;
};

export const eventCardImage = (
  event: { coverImageUrl: string | null },
  design: CardDesign | undefined
): { cardImageUrl: string | null; cardImageSource: EventCardImageSource | null } => {
  const cover = event.coverImageUrl?.trim();
  if (cover) return { cardImageUrl: cover, cardImageSource: 'COVER' };
  const fromDesign = designCardUrl(design);
  return fromDesign ? { cardImageUrl: fromDesign, cardImageSource: 'INVITATION_DESIGN' } : { cardImageUrl: null, cardImageSource: null };
};

// The event with its card's picture, and without the design it was read from.
export const withCardImage = <T extends { coverImageUrl: string | null; invitationDesigns: CardDesign[] }>(event: T) => {
  const { invitationDesigns, ...rest } = event;
  return { ...rest, ...eventCardImage(event, invitationDesigns[0]) };
};
