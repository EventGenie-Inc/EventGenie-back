import { CANVAS_FORMAT_NAMES, DESIGN_ALLOWLIST, type CanvasFormat } from './design-allowlist.js';

// ─────────────────────────────────────────
//  CANVAS DESIGNS — the organiser's own invitation, made in the browser's
//  editor (Fabric.js) and saved as three things: the design document (the
//  editor's JSON, the organiser's only), an SVG of the card (cleaned here,
//  what guests see) and a rendered PNG (email and share previews).
//
//  STEERING "Invitation designs". What a design may contain (formats,
//  fonts, caps, element keys, SVG elements and attributes) is in
//  design-allowlist.json, which the frontend copies byte for byte; the
//  names below are read from it for the code that only needs a number.
// ─────────────────────────────────────────

export { CANVAS_FORMAT_NAMES, type CanvasFormat };

// Both formats are 1080 canvas units wide; the height is the format's.
export const CANVAS_WIDTH = DESIGN_ALLOWLIST.formats.width;
export const CANVAS_FORMATS: Readonly<Record<CanvasFormat, number>> = DESIGN_ALLOWLIST.formats.heights;

export const isCanvasFormat = (value: unknown): value is CanvasFormat =>
  typeof value === 'string' && (CANVAS_FORMAT_NAMES as readonly string[]).includes(value);

// The only families a CANVAS design may use, self-hosted by the frontend
// (all SIL Open Font License), spelled as Google Fonts spells them.
// Removing one breaks re-saving every design that uses it.
export const CANVAS_FONT_ALLOWLIST: readonly string[] = DESIGN_ALLOWLIST.fonts;

// ─────────────────────────────────────────
//  LIMITS (the file's caps, plus the body fields', which aren't design content)
// ─────────────────────────────────────────

export const CANVAS_MIN_TEXT_UNITS = DESIGN_ALLOWLIST.caps.minTextUnits;
export const CANVAS_MAX_ELEMENTS = DESIGN_ALLOWLIST.caps.elements;
export const CANVAS_MAX_IMAGES = DESIGN_ALLOWLIST.caps.images;
// The document as sent, serialised. Images are URLs, never embedded data.
export const CANVAS_DOCUMENT_MAX_BYTES = DESIGN_ALLOWLIST.caps.documentBytes;
// The cleaned SVG, as stored and served.
export const CANVAS_SVG_MAX_BYTES = DESIGN_ALLOWLIST.caps.svgBytes;
// The SVG as the browser sends it, before cleaning: refused unread above
// this, so cleaning never parses something enormous.
export const CANVAS_SVG_INPUT_MAX_BYTES = DESIGN_ALLOWLIST.caps.svgInputBytes;
// One path's drawing (an icon, an illustration), serialised: its document
// `path` as JSON, and its SVG `d`. Larger belongs in an image.
export const CANVAS_PATH_MAX_BYTES = DESIGN_ALLOWLIST.caps.pathBytes;

export const CANVAS_ALT_TEXT_MAX_CHARS = 300;
export const CANVAS_DOCUMENT_VERSION_MAX = 1000;

// ─────────────────────────────────────────
//  ERROR CODES (HttpError.code). Every refusal of a CANVAS save is 422 with
//  one of these, except the plan's (403) and the storage ones
//  (UPLOAD_NOT_FOUND and friends).
// ─────────────────────────────────────────
export const CANVAS_ERROR_CODES = {
  // 403: the plan has no invitationDesignsEnabled (saving, or an upload signature).
  NOT_ON_PLAN: 'INVITATION_DESIGNS_NOT_ON_PLAN',
  // A body field: format, documentVersion, colours, alt text, unknown keys.
  FIELD_INVALID: 'DESIGN_FIELD_INVALID',
  // The document's shape: an unknown key, a value of the wrong type or range.
  DOCUMENT_INVALID: 'DESIGN_DOCUMENT_INVALID',
  DOCUMENT_TOO_LARGE: 'DESIGN_DOCUMENT_TOO_LARGE',
  ELEMENT_NOT_ALLOWED: 'DESIGN_ELEMENT_NOT_ALLOWED',
  FONT_NOT_ALLOWED: 'DESIGN_FONT_NOT_ALLOWED',
  IMAGE_SOURCE_NOT_ALLOWED: 'DESIGN_IMAGE_SOURCE_NOT_ALLOWED',
  TEXT_TOO_SMALL: 'DESIGN_TEXT_TOO_SMALL',
  COLOUR_INVALID: 'DESIGN_COLOUR_INVALID',
  TOO_MANY_ELEMENTS: 'DESIGN_TOO_MANY_ELEMENTS',
  TOO_MANY_IMAGES: 'DESIGN_TOO_MANY_IMAGES',
  RSVP_BUTTON_DUPLICATE: 'DESIGN_RSVP_BUTTON_DUPLICATE',
  // A path's drawing: anything but path commands and numbers, or over
  // CANVAS_PATH_MAX_BYTES.
  PATH_INVALID: 'DESIGN_PATH_INVALID',
  PATH_TOO_LARGE: 'DESIGN_PATH_TOO_LARGE',
  // The SVG: not one <svg> we can read, the wrong viewBox, too large after
  // cleaning, or its RSVP marker not matching the document.
  SVG_INVALID: 'DESIGN_SVG_INVALID',
  SVG_VIEWBOX_MISMATCH: 'DESIGN_SVG_VIEWBOX_MISMATCH',
  SVG_TOO_LARGE: 'DESIGN_SVG_TOO_LARGE',
  SVG_RSVP_MISMATCH: 'DESIGN_SVG_RSVP_MISMATCH',
  // The rendered card: not PNG or WebP, or not 1080 x the format's height.
  // (Too large is DESIGN_RENDER_TOO_LARGE.)
  RENDER_INVALID: 'DESIGN_RENDER_INVALID',
  RENDER_TOO_LARGE: 'DESIGN_RENDER_TOO_LARGE',
  // An upload signature for something the route doesn't sign.
  UPLOAD_PURPOSE_INVALID: 'DESIGN_UPLOAD_PURPOSE_INVALID',
  // A save of the retired template engine's kind (TEMPLATE), any plan
  // (invitation-design-validation.util.ts).
  KIND_RETIRED: 'DESIGN_KIND_RETIRED',
} as const;
