import { HttpError } from '../../shared/errors/http-error.js';
import { GUIDE_ERROR_CODES as CODES } from './guide.types.js';

// ─────────────────────────────────────────
//  The guide's bodies (super admin). An unknown key is a 422, never ignored;
//  a blank description is none.
// ─────────────────────────────────────────

export const FOLDER_NAME_MAX_CHARS = 80;
export const VIDEO_TITLE_MAX_CHARS = 120;
export const GUIDE_DESCRIPTION_MAX_CHARS = 1000;
const MAX_DURATION_SECONDS = 24 * 60 * 60;

// eslint-disable-next-line no-control-regex
const CONTROL_CHARS = /[\u0000-\u001f\u007f]/;
// The same, but a description may have lines.
// eslint-disable-next-line no-control-regex
const CONTROL_CHARS_BUT_LINES = /[\u0000-\u0009\u000b\u000c\u000e-\u001f\u007f]/;

const invalid = (message: string): HttpError => new HttpError(422, message, CODES.FIELD_INVALID);

const fieldsOf = (body: unknown, allowed: readonly string[]): Record<string, unknown> => {
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw invalid(`Send an object with any of: ${allowed.join(', ')}.`);
  const unknown = Object.keys(body).filter((k) => !allowed.includes(k));
  if (unknown.length > 0) throw invalid(`These can't be set here: ${unknown.join(', ')}.`);
  return body as Record<string, unknown>;
};

const parseLine = (value: unknown, what: string, max: number): string => {
  const text = typeof value === 'string' ? value.trim() : '';
  if (!text || [...text].length > max || CONTROL_CHARS.test(text)) throw invalid(`The ${what} must be 1 to ${max} characters, on one line.`);
  return text;
};

const parseDescription = (value: unknown): string | null => {
  if (value === null) return null;
  if (typeof value !== 'string') throw invalid('The description must be text.');
  const text = value.trim();
  if ([...text].length > GUIDE_DESCRIPTION_MAX_CHARS || CONTROL_CHARS_BUT_LINES.test(text)) {
    throw invalid(`The description must be at most ${GUIDE_DESCRIPTION_MAX_CHARS} characters of plain text.`);
  }
  return text || null;
};

const parsePublished = (value: unknown): boolean => {
  if (typeof value !== 'boolean') throw invalid('isPublished must be true or false.');
  return value;
};

const parseId = (value: unknown, field: string): string => {
  if (typeof value !== 'string' || !value) throw invalid(`${field} is required.`);
  return value;
};

const common = (raw: Record<string, unknown>) => ({
  ...(raw['description'] !== undefined && { description: parseDescription(raw['description']) }),
  ...(raw['isPublished'] !== undefined && { isPublished: parsePublished(raw['isPublished']) }),
});

export interface FolderInput {
  name?: string;
  description?: string | null;
  isPublished?: boolean;
}

export interface VideoInput {
  folderId?: string;
  title?: string;
  description?: string | null;
  isPublished?: boolean;
}

const FOLDER_KEYS = ['name', 'description', 'isPublished'] as const;
const VIDEO_KEYS = ['folderId', 'title', 'description', 'isPublished'] as const;

const notEmpty = <T extends object>(input: T): T => {
  if (Object.keys(input).length === 0) throw invalid('Send at least one thing to change.');
  return input;
};

export const parseNewFolder = (body: unknown): FolderInput & { name: string } => {
  const raw = fieldsOf(body, FOLDER_KEYS);
  return { name: parseLine(raw['name'], 'folder name', FOLDER_NAME_MAX_CHARS), ...common(raw) };
};

export const parseFolderChanges = (body: unknown): FolderInput => {
  const raw = fieldsOf(body, FOLDER_KEYS);
  return notEmpty({ ...(raw['name'] !== undefined && { name: parseLine(raw['name'], 'folder name', FOLDER_NAME_MAX_CHARS) }), ...common(raw) });
};

export const parseNewVideo = (
  body: unknown
): VideoInput & { folderId: string; title: string; publicId: string; durationSeconds: number | null } => {
  const raw = fieldsOf(body, [...VIDEO_KEYS, 'publicId', 'durationSeconds']);
  const duration = raw['durationSeconds'] ?? null;
  if (duration !== null && (typeof duration !== 'number' || !(duration > 0) || duration > MAX_DURATION_SECONDS)) {
    throw invalid('durationSeconds must be a number of seconds.');
  }
  return {
    folderId: parseId(raw['folderId'], 'folderId'),
    publicId: parseId(raw['publicId'], 'publicId'),
    title: parseLine(raw['title'], 'title', VIDEO_TITLE_MAX_CHARS),
    durationSeconds: duration as number | null,
    ...common(raw),
  };
};

export const parseVideoChanges = (body: unknown): VideoInput => {
  const raw = fieldsOf(body, VIDEO_KEYS);
  return notEmpty({
    ...(raw['folderId'] !== undefined && { folderId: parseId(raw['folderId'], 'folderId') }),
    ...(raw['title'] !== undefined && { title: parseLine(raw['title'], 'title', VIDEO_TITLE_MAX_CHARS) }),
    ...common(raw),
  });
};

// Every id there is, each once, first to last.
export const parseOrder = (body: unknown, field: 'folderIds' | 'videoIds', existing: string[]): string[] => {
  const ids = body && typeof body === 'object' ? (body as Record<string, unknown>)[field] : undefined;
  const ok =
    Array.isArray(ids) &&
    ids.length === existing.length &&
    new Set(ids).size === ids.length &&
    existing.every((id) => ids.includes(id));
  if (!ok) {
    const which = field === 'folderIds' ? 'every folder' : 'every video in the folder';
    throw new HttpError(422, `Send ${field}: ${which}, each once, in the order to show them.`, CODES.ORDER_INVALID);
  }
  return ids as string[];
};
