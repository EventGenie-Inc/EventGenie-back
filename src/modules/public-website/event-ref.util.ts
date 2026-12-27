import { randomInt } from 'crypto';
import { slugify } from '../../shared/utils/slug.util.js';

// ─────────────────────────────────────────
//  AN EVENT'S ADDRESS ON THE WEBSITE (Ticket 19; Levy, 27 Dec)
//
//  /upcoming-events/<ref>, the ref being <name>-<websiteId>, for example
//  jazz-night-pretoria-k7f2q. The id alone finds the event (Event.websiteId);
//  the name is for people and search engines, and follows the event's own, so
//  an address from before a rename still finds it.
// ─────────────────────────────────────────

export const EVENT_PAGE_PATH = '/upcoming-events';

// No vowels, so an id never spells a word, and no 0, 1 or l to misread.
const ID_CHARS = '23456789bcdfghjkmnpqrstvwxyz';
const ID_LENGTH = 5;
const NAME_MAX_LENGTH = 60;
const REF = new RegExp(`^(?:.*-)?([${ID_CHARS}]{${ID_LENGTH}})$`);

export const newWebsiteId = (): string => Array.from({ length: ID_LENGTH }, () => ID_CHARS[randomInt(ID_CHARS.length)]).join('');

export const eventRef = (name: string, websiteId: string): string => `${slugify(name, NAME_MAX_LENGTH) || 'event'}-${websiteId}`;

export const eventWebsitePath = (name: string, websiteId: string): string => `${EVENT_PAGE_PATH}/${eventRef(name, websiteId)}`;

// The id a ref ends with, whatever comes before it; null when it has none.
export const websiteIdOf = (ref: string): string | null => REF.exec(ref.trim().toLowerCase())?.[1] ?? null;
