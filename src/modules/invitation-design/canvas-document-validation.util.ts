import { HttpError } from '../../shared/errors/http-error.js';
import { designAssetFolder, isSignedPublicIdInFolder } from '../upload/upload-folders.js';
import { CANVAS_ERROR_CODES as CODES } from './canvas-design.constants.js';
import { assertRulesImplemented, DESIGN_ALLOWLIST, type DesignAllowlist, type DocumentKeyRule, type KeyRules } from './design-allowlist.js';
import { isFabricPathData } from './canvas-path.util.js';

// ─────────────────────────────────────────
//  THE DESIGN DOCUMENT — an allowlist over Fabric.js's own JSON
//
//  The browser sends `canvas.toObject(['egId', 'egLabel', 'egSource',
//  'egRole'])` from Fabric 7.4: { version, objects: [...], background?,
//  backgroundImage? }. Every key of every object is on a list, every
//  value has a fixed type and range, and anything else is a 422 naming it,
//  never dropped: the document is stored as sent and loaded back into the
//  editor, so what is stored must be exactly what was checked.
//
//  The lists, the ranges, the fonts and the caps are design-allowlist.json's
//  (`document`, `fonts`, `caps`): createCanvasDocumentValidator builds the
//  checks from it. The rules that need code (colours, Fabric's version, the
//  editor's ids, dash arrays, path data, image URLs, the RSVP button's parts)
//  are here, by the names the file gives them (valueRules.document).
//
//  Element types (Fabric's class name, `type`) and what they are here:
//    Textbox  text
//    Image    image (also the canvas's backgroundImage)
//    Rect     rect
//    Circle   circle
//    Line     line
//    Path     path: an icon or illustration, its `path` only standard
//             path commands and numbers (canvas-path.util.ts), at most
//             caps.pathBytes serialised
//    Group    only with egRole 'rsvpButton': the RSVP button, a styled
//             group of shapes and one label, which the guest page turns
//             into the real RSVP link. At most one. No other group.
//  Anything else (Polygon, IText, Text, Triangle, Ellipse, a plain Group,
//  ActiveSelection...) is DESIGN_ELEMENT_NOT_ALLOWED.
//
//  Fabric writes every default property on every object, so its full set is
//  listed, each pinned to a harmless value where the editor doesn't use it
//  (shadow null, filters empty, compositing source-over, no per-character
//  styles, no text on a path). This module never reads a key it hasn't
//  checked.
// ─────────────────────────────────────────

type Obj = Record<string, unknown>;
type Check = (value: unknown, where: string, key: string) => void;

const HEX = /^#[0-9A-Fa-f]{6}$/;
// Fabric's own default fill on objects that never paint one (an image, a
// line, a group). Accepted only as that untouched default on those types.
const FABRIC_DEFAULT_FILL = 'rgb(0,0,0)';
const FABRIC_VERSION = /^\d{1,3}\.\d{1,3}\.\d{1,3}$/;
// egId: the editor's element id; egLabel: the layer name it shows;
// egSource: which event detail a text was filled from ('hostName', 'date').
const EG_ID = /^[A-Za-z0-9_-]{1,40}$/;
const EG_SOURCE = /^[A-Za-z][A-Za-z0-9]{0,39}$/;
// Every control character except a line break and a tab.
// eslint-disable-next-line no-control-regex
const CONTROL_CHARS = /[\u0000-\u0008\u000b-\u001f\u007f]/;

const invalid = (code: string, message: string): HttpError => new HttpError(422, message, code);
const documentInvalid = (message: string): HttpError => invalid(CODES.DOCUMENT_INVALID, message);

const isObj = (value: unknown): value is Obj => typeof value === 'object' && value !== null && !Array.isArray(value);

// ── Value checks ──────────────────────────

const num = (min: number, max: number): Check => (value, where, key) => {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max) {
    throw documentInvalid(`${where}: '${key}' must be a number between ${min} and ${max}.`);
  }
};
const bool: Check = (value, where, key) => {
  if (typeof value !== 'boolean') throw documentInvalid(`${where}: '${key}' must be true or false.`);
};
const oneOf = (...allowed: readonly unknown[]): Check => (value, where, key) => {
  if (!allowed.includes(value)) {
    throw documentInvalid(`${where}: '${key}' must be one of ${allowed.map((a) => JSON.stringify(a)).join(', ')}.`);
  }
};
const isNull: Check = (value, where, key) => {
  if (value !== null) throw documentInvalid(`${where}: '${key}' isn't supported, so it must be null.`);
};
const emptyArray: Check = (value, where, key) => {
  if (!Array.isArray(value) || value.length > 0) throw documentInvalid(`${where}: '${key}' isn't supported, so it must be empty.`);
};
const colourWith = (opts: { empty?: boolean; fabricDefault?: boolean }): Check => (value, where, key) => {
  if (typeof value === 'string' && HEX.test(value)) return;
  if (opts.empty && (value === '' || value === null)) return;
  if (opts.fabricDefault && value === FABRIC_DEFAULT_FILL) return;
  throw invalid(CODES.COLOUR_INVALID, `${where}: '${key}' must be a colour like #1F2937 (a # and six hex digits).`);
};
const pattern = (re: RegExp, what: string): Check => (value, where, key) => {
  if (typeof value !== 'string' || !re.test(value)) throw documentInvalid(`${where}: '${key}' must be ${what}.`);
};
const plainText = (maxChars: number): Check => (value, where, key) => {
  if (typeof value !== 'string' || CONTROL_CHARS.test(value)) throw documentInvalid(`${where}: '${key}' must be plain text.`);
  if ([...value].length > maxChars) throw documentInvalid(`${where}: '${key}' is too long. Keep it to ${maxChars} characters or fewer.`);
};
const dashArray: Check = (value, where, key) => {
  if (value === null) return;
  if (!Array.isArray(value) || value.length > 8 || value.some((n) => typeof n !== 'number' || !Number.isFinite(n) || n < 0 || n > 1000)) {
    throw documentInvalid(`${where}: '${key}' must be null or up to 8 dash lengths.`);
  }
};
// Per-character styles would carry fonts and sizes past every check here:
// Fabric writes an empty array (or object) when there are none.
const noCharacterStyles: Check = (value, where, key) => {
  const empty = (Array.isArray(value) && value.length === 0) || (isObj(value) && Object.keys(value).length === 0);
  if (!empty) throw documentInvalid(`${where}: '${key}' (per-character styling) isn't supported, so it must be empty.`);
};
const fabricLayoutManager: Check = (value, where, key) => {
  if (!isObj(value) || Object.keys(value).length !== 2 || value['type'] !== 'layoutManager' || value['strategy'] !== 'fit-content') {
    throw documentInvalid(`${where}: '${key}' must be Fabric's default { type: 'layoutManager', strategy: 'fit-content' }.`);
  }
};

// The named rules (design-allowlist.json's valueRules.document), for one
// allowlist: the font list and the path cap are the file's.
const namedRules = (allowlist: DesignAllowlist): Record<string, Check> => {
  const fonts = allowlist.fonts;
  const pathMaxBytes = allowlist.caps.pathBytes;
  return {
    boolean: bool,
    null: isNull,
    emptyArray,
    colour: colourWith({}),
    colourOrNone: colourWith({ empty: true }),
    unpaintedFill: colourWith({ empty: true, fabricDefault: true }),
    fabricVersion: pattern(FABRIC_VERSION, "Fabric's version, like 7.4.0"),
    egId: pattern(EG_ID, 'letters, numbers, - and _ (at most 40)'),
    egSource: pattern(EG_SOURCE, 'an event detail name like hostName'),
    dashArray,
    noCharacterStyles,
    font: (value, where) => {
      if (typeof value !== 'string' || !fonts.includes(value)) {
        throw invalid(CODES.FONT_NOT_ALLOWED, `${where}: '${String(value)}' isn't one of the available fonts. Choose from: ${fonts.join(', ')}.`);
      }
    },
    // Fabric's Path drawing. Size first, so a huge drawing is never walked.
    pathData: (value, where, key) => {
      const bytes = Buffer.byteLength(JSON.stringify(value) ?? '', 'utf8');
      if (bytes > pathMaxBytes) {
        throw invalid(
          CODES.PATH_TOO_LARGE,
          `${where} is too detailed to save (${Math.ceil(bytes / 1024)}KB; a shape can be at most ${pathMaxBytes / 1024}KB). Simplify it, or use an image.`
        );
      }
      if (!isFabricPathData(value)) {
        throw invalid(CODES.PATH_INVALID, `${where}: '${key}' must be a drawing made only of path commands (M, L, H, V, C, S, Q, T, A, Z) and numbers.`);
      }
    },
    // Checked by the validator itself (it must be one of the owner's
    // images); listed so it isn't refused as unknown.
    imageSource: () => undefined,
    // Checked by the validator itself, part by part.
    rsvpButtonParts: () => undefined,
    fabricLayoutManager,
  };
};

// One key's rule from the file, as a check.
const toCheck = (rule: DocumentKeyRule, named: Record<string, Check>): Check => {
  if (typeof rule === 'string') return named[rule]!;
  if ('number' in rule) return num(rule.number[0], rule.number[1]);
  if ('oneOf' in rule) return oneOf(...rule.oneOf);
  return plainText(rule.plainText);
};

const toChecks = (rules: KeyRules, named: Record<string, Check>): Record<string, Check> =>
  Object.fromEntries(Object.entries(rules).map(([key, rule]) => [key, toCheck(rule, named)]));

const ruleNames = (rules: KeyRules): string[] => Object.values(rules).filter((r): r is string => typeof r === 'string');

// ── Images ────────────────────────────────

// Where a document's images may come from: our Cloudinary account and ONE
// folder, its owner's. An event's design: that event's design-asset folder
// (designImageContext). A starter design: that starter's own asset folder
// (invitation-starter.service.ts). The only thing that differs between the
// two; every other rule is the same.
export interface CanvasImageContext {
  cloudName: string;
  assetFolder: string;
}

export const designImageContext = (cloudName: string, tenantId: string, eventId: string): CanvasImageContext =>
  ({ cloudName, assetFolder: designAssetFolder(tenantId, eventId) });

const escapeRegExp = (value: string): string => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// The public id of one of the owner's images, from its Cloudinary delivery
// URL (`https://res.cloudinary.com/<our cloud>/image/upload/v<n>/<assetFolder>/
// <uuid>.<ext>`), or null for any other URL: another account, another
// folder (another event's, a starter's, or the reverse), a transformation, a
// query string, a data: or javascript: URL.
export const canvasImagePublicIdFromUrl = (url: unknown, ctx: CanvasImageContext): string | null => {
  if (typeof url !== 'string') return null;
  const match = new RegExp(
    `^https://res\\.cloudinary\\.com/${escapeRegExp(ctx.cloudName)}/image/upload/(?:v\\d+/)?([^?#\\s]+)\\.(?:webp|jpg|jpeg|png)$`
  ).exec(url);
  const publicId = match?.[1];
  return publicId && isSignedPublicIdInFolder(publicId, ctx.assetFolder) ? publicId : null;
};

// A Cloudinary image delivery URL's public id (any account, any folder),
// or null: for a STORED document, whose URLs were checked when it was saved.
export const cloudinaryImagePublicId = (url: string): string | null =>
  /^https:\/\/res\.cloudinary\.com\/[^/]+\/image\/upload\/(?:v\d+\/)?([^?#\s]+)\.[A-Za-z0-9]+$/.exec(url)?.[1] ?? null;

// Every image URL a stored document uses, once each (its images, and its
// background image). Reads a document already checked when it was saved:
// for copying its files (event-duplicate.service.ts).
export const canvasImageSources = (document: unknown): string[] => {
  if (!isObj(document)) return [];
  const sources = new Set<string>();
  const add = (obj: unknown): void => {
    if (isObj(obj) && obj['type'] === 'Image' && typeof obj['src'] === 'string') sources.add(obj['src']);
  };
  if (Array.isArray(document['objects'])) document['objects'].forEach(add);
  add(document['backgroundImage']);
  return [...sources];
};

// ── The document ──────────────────────────

export interface CheckedCanvasDocument {
  document: Obj;
  hasRsvpButton: boolean;
  // Every image URL the document uses, once each, and their public ids.
  imageUrls: string[];
  imagePublicIds: string[];
  elementCount: number;
  imageCount: number;
}

export type CanvasDocumentValidator = (raw: unknown, ctx: CanvasImageContext) => CheckedCanvasDocument;

const describe = (index: number | 'background', type: unknown): string =>
  index === 'background' ? 'The background image' : `Element ${index + 1}${typeof type === 'string' ? ` (${type})` : ''}`;

// The validator for one allowlist (the app's is design-allowlist.json's,
// below). Throws at build time if the allowlist names a rule this module
// doesn't implement.
export const createCanvasDocumentValidator = (allowlist: DesignAllowlist): CanvasDocumentValidator => {
  const named = namedRules(allowlist);
  const { document: rules, caps } = allowlist;
  assertRulesImplemented('document', allowlist.valueRules.document, new Set(Object.keys(named)), [
    ...ruleNames(rules.commonKeys),
    ...Object.values(rules.elements).flatMap(ruleNames),
    ...ruleNames(rules.rsvpButton.keys),
  ]);

  const common = toChecks(rules.commonKeys, named);
  const keysByType: Record<string, Record<string, Check>> = Object.fromEntries(
    Object.entries(rules.elements).map(([type, own]) => [type, { ...common, ...toChecks(own, named) }])
  );
  const rsvpButtonKeys: Record<string, Check> = { ...common, ...toChecks(rules.rsvpButton.keys, named) };
  const { type: GROUP, role: RSVP_ROLE, maxParts: RSVP_BUTTON_MAX_CHILDREN } = rules.rsvpButton;
  // Inside the RSVP button: shapes (an icon included) and its label, never an
  // image or a group.
  const rsvpChildTypes = new Set(rules.rsvpButton.partTypes);
  const documentKeys = new Set(rules.topLevelKeys);
  const imageKeys = keysByType['Image'];

  return (raw, ctx) => {
    if (!isObj(raw)) throw documentInvalid('The design must be sent as the editor\'s document: { version, objects: [...] }.');

    // Size first: bounds the work every check below can be made to do.
    const bytes = Buffer.byteLength(JSON.stringify(raw), 'utf8');
    if (bytes > caps.documentBytes) {
      throw invalid(
        CODES.DOCUMENT_TOO_LARGE,
        `This design is too large to save (${Math.ceil(bytes / 1024)}KB; the limit is ${caps.documentBytes / 1024}KB). ` +
        'Remove some elements, and add images by uploading them rather than pasting them in.'
      );
    }

    const unknownTop = Object.keys(raw).filter((k) => !documentKeys.has(k));
    if (unknownTop.length > 0) throw documentInvalid(`The design has settings that can't be saved: ${unknownTop.map((k) => `'${k}'`).join(', ')}.`);
    named['fabricVersion']!(raw['version'], 'The design', 'version');
    if (raw['background'] !== undefined) named['colour']!(raw['background'], 'The design', 'background');
    if (!Array.isArray(raw['objects'])) throw documentInvalid("The design's 'objects' must be a list.");

    const imageUrls = new Set<string>();
    const imagePublicIds = new Set<string>();
    let elementCount = 0;
    let imageCount = 0;
    let rsvpButtons = 0;

    const countElement = (): void => {
      elementCount += 1;
      if (elementCount > caps.elements) {
        throw invalid(CODES.TOO_MANY_ELEMENTS, `A design can have at most ${caps.elements} elements. Remove some and save again.`);
      }
    };

    const checkKeys = (obj: Obj, allowed: Record<string, Check>, where: string): void => {
      const unknown = Object.keys(obj).filter((k) => !Object.prototype.hasOwnProperty.call(allowed, k) && k !== 'type');
      if (unknown.length > 0) {
        throw documentInvalid(`${where} has ${unknown.length === 1 ? 'a setting' : 'settings'} that can't be saved: ${unknown.map((k) => `'${k}'`).join(', ')}.`);
      }
      for (const [key, value] of Object.entries(obj)) {
        if (key !== 'type') allowed[key]!(value, where, key);
      }
    };

    const checkImage = (obj: Obj, where: string): void => {
      imageCount += 1;
      if (imageCount > caps.images) {
        throw invalid(CODES.TOO_MANY_IMAGES, `A design can have at most ${caps.images} images. Remove one and save again.`);
      }
      const publicId = canvasImagePublicIdFromUrl(obj['src'], ctx);
      if (!publicId) {
        throw invalid(
          CODES.IMAGE_SOURCE_NOT_ALLOWED,
          `${where} isn't an image uploaded for this event's design. Upload it from the design editor and place it again.`
        );
      }
      imageUrls.add(obj['src'] as string);
      imagePublicIds.add(publicId);
    };

    // The size a text is drawn at, in canvas units: never under the minimum.
    const checkTextSize = (obj: Obj, where: string, parentScaleY: number): void => {
      const drawn = (obj['fontSize'] as number) * ((obj['scaleY'] as number | undefined) ?? 1) * parentScaleY;
      if (drawn < caps.minTextUnits) {
        throw invalid(
          CODES.TEXT_TOO_SMALL,
          `${where} is too small to read on a phone (${Math.round(drawn * 10) / 10}). Text must be at least ${caps.minTextUnits}.`
        );
      }
    };

    const checkElement = (value: unknown, where: string, inRsvpButton: { scaleY: number } | null): void => {
      if (!isObj(value)) throw documentInvalid(`${where} must be an object.`);
      countElement();
      const type = value['type'];

      if (type === GROUP) {
        if (inRsvpButton) throw invalid(CODES.ELEMENT_NOT_ALLOWED, `${where}: the RSVP button can't contain a group.`);
        if (value['egRole'] !== RSVP_ROLE) {
          throw invalid(CODES.ELEMENT_NOT_ALLOWED, `${where}: groups aren't supported, except the RSVP button.`);
        }
        rsvpButtons += 1;
        if (rsvpButtons > 1) throw invalid(CODES.RSVP_BUTTON_DUPLICATE, 'A design can have only one RSVP button. Remove the extra one and save again.');
        checkKeys(value, rsvpButtonKeys, where);
        const children = value['objects'];
        if (!Array.isArray(children) || children.length === 0 || children.length > RSVP_BUTTON_MAX_CHILDREN) {
          throw documentInvalid(`${where}: the RSVP button must hold between 1 and ${RSVP_BUTTON_MAX_CHILDREN} shapes and its label.`);
        }
        if (!children.some((c) => isObj(c) && c['type'] === 'Textbox')) {
          throw documentInvalid(`${where}: the RSVP button needs a label.`);
        }
        const scaleY = (value['scaleY'] as number | undefined) ?? 1;
        children.forEach((child, i) => checkElement(child, `${where}, part ${i + 1}`, { scaleY }));
        return;
      }

      const allowed = typeof type === 'string' && Object.prototype.hasOwnProperty.call(keysByType, type) ? keysByType[type] : undefined;
      if (!allowed || (inRsvpButton && !rsvpChildTypes.has(type as string))) {
        throw invalid(
          CODES.ELEMENT_NOT_ALLOWED,
          `${where}: '${typeof type === 'string' ? type.slice(0, 40) : String(type)}' isn't an element a design can have. ` +
          'Use text, images, rectangles, circles, lines and the RSVP button.'
        );
      }
      if (value['egRole'] !== undefined) throw documentInvalid(`${where}: only the RSVP button has a role.`);
      checkKeys(value, allowed, where);
      if (type === 'Textbox') {
        if (typeof value['fontSize'] !== 'number') throw documentInvalid(`${where}: 'fontSize' is required.`);
        if (typeof value['fontFamily'] !== 'string') throw invalid(CODES.FONT_NOT_ALLOWED, `${where}: a font is required.`);
        checkTextSize(value, where, inRsvpButton?.scaleY ?? 1);
      }
      if (type === 'Image') checkImage(value, where);
      if (type === 'Path' && value['path'] === undefined) throw invalid(CODES.PATH_INVALID, `${where}: a shape needs its drawing ('path').`);
    };

    (raw['objects'] as unknown[]).forEach((obj, i) => checkElement(obj, describe(i, isObj(obj) ? obj['type'] : undefined), null));

    if (raw['backgroundImage'] !== undefined && raw['backgroundImage'] !== null) {
      const bg = raw['backgroundImage'];
      if (!isObj(bg) || bg['type'] !== 'Image' || !imageKeys) throw invalid(CODES.ELEMENT_NOT_ALLOWED, 'The background must be a colour or an image.');
      countElement();
      checkKeys(bg, imageKeys, describe('background', 'Image'));
      checkImage(bg, describe('background', 'Image'));
    }

    return {
      document: raw,
      hasRsvpButton: rsvpButtons === 1,
      imageUrls: [...imageUrls],
      imagePublicIds: [...imagePublicIds],
      elementCount,
      imageCount,
    };
  };
};

// The app's validator: design-allowlist.json's rules.
export const assertValidCanvasDocument: CanvasDocumentValidator = createCanvasDocumentValidator(DESIGN_ALLOWLIST);
