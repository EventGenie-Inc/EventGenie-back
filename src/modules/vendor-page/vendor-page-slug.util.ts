// ─────────────────────────────────────────
//  A VENDOR PAGE'S NAME (Ticket 21; Levy, 24 Dec)
//
//  The readable part of go.e-velope.co.za/v/<name>: lowercase letters,
//  digits and single hyphens between them (no hyphen first, last or twice
//  in a row), 3 to 60 characters. What a person types is trimmed and
//  lowercased first, so "Platinum-Visuals" is platinum-visuals; anything
//  else (a space, an accent, an underscore) is refused, never rewritten.
//  The database holds the same shape (a CHECK on both tables).
//
//  Some names are e-velope's own and never a vendor's (RESERVED_PAGE_SLUGS).
//  A suggestion is made from the vendor's name (slugBaseFromName), then
//  -2, -3 and so on while taken (vendor-page.service.ts).
// ─────────────────────────────────────────

export const PAGE_SLUG_MIN_LENGTH = 3;
export const PAGE_SLUG_MAX_LENGTH = 60;

const SLUG_SHAPE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

// e-velope's own names, and words a visitor could take for e-velope
// speaking. Compared after normalising.
export const RESERVED_PAGE_SLUGS: ReadonlySet<string> = new Set([
  'admin',
  'administrator',
  'api',
  'app',
  'apps',
  'www',
  'go',
  'e-velope',
  'evelope',
  'envelope',
  'e-velope-co-za',
  'help',
  'support',
  'about',
  'contact',
  'login',
  'logout',
  'signin',
  'sign-in',
  'signup',
  'sign-up',
  'register',
  'account',
  'settings',
  'dashboard',
  'billing',
  'pricing',
  'plans',
  'vendor',
  'vendors',
  'event',
  'events',
  'public',
  'static',
  'assets',
  'cdn',
  'mail',
  'email',
  'blog',
  'news',
  'status',
  'staging',
  'dev',
  'test',
  'root',
  'system',
  'official',
  'security',
  'privacy',
  'terms',
  'legal',
  'null',
  'undefined',
  'new',
  'edit',
]);

// What a person typed, trimmed and lowercased; null when it isn't text.
export const normalisePageSlug = (raw: unknown): string | null => (typeof raw === 'string' ? raw.trim().toLowerCase() : null);

export type PageSlugProblem = 'INVALID' | 'RESERVED';

// Why a normalised name can't be a page's, or null when its shape is fine
// (whether it is free is the service's to say).
export const pageSlugProblem = (slug: string): PageSlugProblem | null => {
  if (slug.length < PAGE_SLUG_MIN_LENGTH || slug.length > PAGE_SLUG_MAX_LENGTH || !SLUG_SHAPE.test(slug)) return 'INVALID';
  if (RESERVED_PAGE_SLUGS.has(slug)) return 'RESERVED';
  return null;
};

export const isPageSlugShaped = (slug: string): boolean => pageSlugProblem(slug) !== 'INVALID';

// The vendor's name as a slug: accents dropped (é → e), "&" as "and",
// every run of anything else one hyphen, cut to the longest length. Too
// short to stand alone ("AB", or a name with no Latin letters): with
// "-events" after it, or "vendor-page" for nothing at all.
export const slugBaseFromName = (name: string): string => {
  const plain = name
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  const cut = plain.slice(0, PAGE_SLUG_MAX_LENGTH).replace(/-+$/, '');
  if (cut.length >= PAGE_SLUG_MIN_LENGTH) return cut;
  return cut ? `${cut}-events` : 'vendor-page';
};

// The nth suggestion: the base itself, then base-2, base-3, … with the
// base shortened so the whole stays within the longest length.
export const slugCandidate = (base: string, n: number): string => {
  if (n <= 1) return base;
  const suffix = `-${n}`;
  return `${base.slice(0, PAGE_SLUG_MAX_LENGTH - suffix.length).replace(/-+$/, '')}${suffix}`;
};
