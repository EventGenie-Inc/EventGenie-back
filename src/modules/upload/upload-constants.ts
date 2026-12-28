// Deliberately dependency-free (no eventService import) — both
// upload.service.ts and event/event-cover-image.util.ts need these
// values, and event.service.ts imports the latter, so keeping them here
// avoids upload.service.ts <-> event.service.ts becoming a real import
// cycle (upload.service.ts already imports eventService the other way,
// for the SUPER_ADMIN tenant-resolution case).

// A cover is a single hero/banner image. 5MB comfortably covers an
// uncompressed phone-camera JPEG (commonly 3-8MB straight off a modern
// phone, though most sharing flows downscale before that point) while
// keeping per-event storage cost predictable. Memory Hub (Batch C —
// much higher volume, video included) will set its own limit rather
// than inherit this one.
export const EVENT_COVER_MAX_BYTES = 5 * 1024 * 1024;

export const EVENT_COVER_ALLOWED_FORMATS = 'jpg,png,webp';

// ─────────────────────────────────────────
//  VENDOR IMAGES (a vendor space's listing, a service's and a product's)
//
//  The cover's numbers: one photo of a business shown in a card. One image
//  on a listing, service or product (Ticket 16, Round 4; Levy), as an
//  event has one cover.
// ─────────────────────────────────────────
export const VENDOR_MEDIA_MAX_BYTES = 5 * 1024 * 1024;
export const VENDOR_MEDIA_ALLOWED_FORMATS = 'jpg,jpeg,png,webp';

// ─────────────────────────────────────────
//  INVITATION DESIGN (organiser's own uploaded design)
//
//  10MB — double a cover. An uploaded design is a finished graphic
//  exported from Canva/Photoshop, usually as PNG, and often at print
//  resolution (A5 at 300dpi is 1748x2480): a text-and-illustration PNG
//  at that size is commonly 2-6MB and a photo-heavy one can pass 8MB,
//  where a cover is typically a phone JPEG. Asking an organiser to
//  re-export smaller costs them more than one image per event costs us,
//  and guests never download the original: delivery goes through
//  Cloudinary's resizing (f_auto/q_auto/w_), as the gallery already does.
//  Above 10MB the file is almost certainly an unflattened or oversized
//  export the organiser should fix anyway.
// ─────────────────────────────────────────
export const INVITATION_DESIGN_MAX_BYTES = 10 * 1024 * 1024;

export const INVITATION_DESIGN_ALLOWED_FORMATS = 'jpg,png,webp';

// ─────────────────────────────────────────
//  CANVAS DESIGNS (the invitation design editor, EG-64)
//
//  DESIGN_ASSET: an image the organiser places inside a design. The
//  browser shrinks it to at most 1600px as WebP before uploading, so a real
//  one is a few hundred KB; 10MB is the ceiling for a browser that couldn't
//  (JPG and PNG are allowed for that reason, no SVG: an SVG file can carry
//  script).
//
//  DESIGN_RENDER: the rendered card, 1080 wide (1350 or 1920 high), for
//  email and share previews. A PNG of a text-and-shapes card is well under
//  1MB; one with a full-bleed photo is 2-4MB as PNG (a WebP of the same is
//  a few hundred KB, so the browser should prefer WebP). 5MB leaves room
//  for the photo case without letting a re-save every few minutes pile up
//  storage; anything above it isn't a 1080-wide card.
// ─────────────────────────────────────────
export const DESIGN_ASSET_MAX_BYTES = 10 * 1024 * 1024;
export const DESIGN_ASSET_ALLOWED_FORMATS = 'webp,jpg,png';

export const DESIGN_RENDER_MAX_BYTES = 5 * 1024 * 1024;
export const DESIGN_RENDER_ALLOWED_FORMATS = 'png,webp';

// A starter design's images and preview (STARTER_ASSET, STARTER_RENDER): the
// same files as a design's, so the same caps and formats.
export const STARTER_ASSET_MAX_BYTES = DESIGN_ASSET_MAX_BYTES;
export const STARTER_ASSET_ALLOWED_FORMATS = DESIGN_ASSET_ALLOWED_FORMATS;
export const STARTER_RENDER_MAX_BYTES = DESIGN_RENDER_MAX_BYTES;
export const STARTER_RENDER_ALLOWED_FORMATS = DESIGN_RENDER_ALLOWED_FORMATS;

// ─────────────────────────────────────────
//  MEMORY HUB
//
//  Image limit: 15MB — a bit more generous than a cover (10-15MB
//  comfortably covers a full-resolution HEIC/JPEG straight off a modern
//  phone, before any client-side compression), since Memory Hub is a
//  gallery of many guest-contributed originals, not one curated hero
//  image.
//
//  Video limit: 100MB — this is not a business choice, it's Cloudinary's
//  own documented ceiling for a single (non-chunked) upload; anything
//  larger requires their `upload_large` chunked-upload flow, a
//  genuinely different multi-request mechanism this batch does not
//  build (see the batch report). 100MB is still generous for a short
//  event clip — a few minutes of compressed 1080p phone video is
//  typically 20-60MB.
// ─────────────────────────────────────────
export const MEMORY_ITEM_IMAGE_MAX_BYTES = 15 * 1024 * 1024;
export const MEMORY_ITEM_VIDEO_MAX_BYTES = 100 * 1024 * 1024;

export const MEMORY_ITEM_IMAGE_ALLOWED_FORMATS = 'jpg,png,webp,heic';
export const MEMORY_ITEM_VIDEO_ALLOWED_FORMATS = 'mp4,mov,webm';

// The per-invite guest upload budget — same number as
// memoryHubGuestUploadLimiter's `max` (rate-limit.middleware.ts), which
// imports this rather than the reverse: memory-hub.service.ts's
// getGuestView reports it in limits.uploadRequestsPer5Min so the
// frontend reads the real budget instead of hardcoding it, and a
// service file has no business importing from shared/middleware.
export const MEMORY_HUB_GUEST_UPLOAD_REQUESTS_PER_5_MIN = 60;

// ─────────────────────────────────────────
//  GET STARTED GUIDE VIDEOS (Ticket 19)
//
//  GUIDE_VIDEO_MAX_MB: 100 by default. It can only lower the limit: 100 MB is
//  Cloudinary's ceiling for one (non-chunked) upload, and the Free plan's
//  for a video.
// ─────────────────────────────────────────
export const GUIDE_VIDEO_ALLOWED_FORMATS = 'mp4,mov,webm';
const GUIDE_VIDEO_CEILING_MB = 100;

export const guideVideoMaxBytes = (): number => {
  const mb = Number(process.env['GUIDE_VIDEO_MAX_MB']);
  return Math.floor((mb > 0 ? Math.min(mb, GUIDE_VIDEO_CEILING_MB) : GUIDE_VIDEO_CEILING_MB) * 1024 * 1024);
};

// ─────────────────────────────────────────
//  FEEDBACK LOGO (a company's logo, given with an event's feedback)
//
//  2MB: a logo is a small graphic, and a larger file is almost always a
//  print-resolution export the company can shrink. No SVG: an SVG file can
//  carry script, and these are the same formats as a cover.
// ─────────────────────────────────────────
export const FEEDBACK_LOGO_MAX_BYTES = 2 * 1024 * 1024;

export const FEEDBACK_LOGO_ALLOWED_FORMATS = 'jpg,png,webp';

// ─────────────────────────────────────────
//  GUEST DOCUMENTS (a file a guest uploads for a DOCUMENT question)
//
//  5MB (the plan's figure): a proof of payment is a one-page PDF or a phone screenshot, well
//  under 1MB; a bank statement export a little more. The same ceiling as
//  a cover and a guest import. The uploads come through this server (to
//  check what the file really is), so the cap also bounds the memory one
//  upload holds.
//
//  Per invite: 20 uploads in 5 minutes. A guest uploads one file per
//  DOCUMENT question and replaces one now and then; 20 leaves room for a
//  few questions and retries, and bounds a script holding one token.
//  Registration has no credential before it succeeds, so its uploads are
//  limited like registering itself: per IP and per event, the same numbers
//  (rate-limit.middleware.ts).
// ─────────────────────────────────────────
//
//  The size one document may be is the plan's (maxDocumentBytesPerFile,
//  5 MB on every tier at launch), checked by the service
//  (guest-document-allowance.util.ts). GUEST_DOCUMENT_CEILING_BYTES is the
//  fixed safety ceiling above it: what the upload route (multer) reads at
//  most, and the most a super admin may set a plan's limit to.
export const GUEST_DOCUMENT_CEILING_BYTES = 20 * 1024 * 1024;
export const GUEST_DOCUMENT_UPLOADS_PER_INVITE_PER_5_MIN = 20;

// ─────────────────────────────────────────
//  BUDGET PROOFS (EG-84: an invoice or a proof of payment)
//
//  10 MB: a scanned invoice of several pages, or a full-size phone photo of
//  a slip. PDF, JPG and PNG, each an image to Cloudinary, which reads the
//  file and so refuses one that only has the right name.
// ─────────────────────────────────────────
export const ACTIVITY_PROOF_MAX_BYTES = 10 * 1024 * 1024;
export const ACTIVITY_PROOF_ALLOWED_FORMATS = 'pdf,jpg,png';
