import { type InvitationDesignKind, type Prisma } from '@prisma/client';

// ─────────────────────────────────────────
//  THE KINDS OF DESIGN — an uploaded image (UPLOAD) and the editor's design
//  (CANVAS). Nothing else is read or written.
//
//  Until the clean-up migration (STEERING "Invitation designs": the pending
//  clean-up) the table may still hold rows of the retired template engine's
//  kind. Every read of an event's design goes through ACTIVE_DESIGN, which
//  matches only these kinds, so such a row is no design: guests get none,
//  the organiser sees none, duplication doesn't copy it and emails go
//  without it. A save archives it (archiveRetiredKinds) and writes a new
//  row, as for an event with no design.
// ─────────────────────────────────────────

export const DESIGN_KINDS = ['UPLOAD', 'CANVAS'] as const satisfies readonly InvitationDesignKind[];
export type DesignKind = (typeof DESIGN_KINDS)[number];

// An event's active design: not archived, and of a kind this server reads.
export const ACTIVE_DESIGN = { isArchived: false, kind: { in: [...DESIGN_KINDS] } } satisfies Prisma.InvitationDesignWhereInput;

// An active row of a retired kind: archived by the next save.
export const ACTIVE_RETIRED_KIND = { isArchived: false, kind: { notIn: [...DESIGN_KINDS] } } satisfies Prisma.InvitationDesignWhereInput;
