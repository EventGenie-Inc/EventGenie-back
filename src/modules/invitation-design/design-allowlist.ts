import allowlistFile from './design-allowlist.json' with { type: 'json' };

// ─────────────────────────────────────────
//  THE DESIGN ALLOWLIST — what a CANVAS design may contain, read from
//  design-allowlist.json (STEERING "Invitation designs: the allowlist
//  file"). The frontend keeps a byte-identical copy of that file.
//
//  The document validator (canvas-document-validation.util.ts) and the SVG
//  cleaner (canvas-svg-sanitiser.util.ts) build their configuration from
//  it; the value rules that need code (colours, transforms, path data,
//  URLs) are implemented there and only NAMED in the file. This module
//  checks the file's shape, so a broken file stops the app at load rather
//  than loosening a check.
// ─────────────────────────────────────────

// The format names are pinned in code as well as in the file: the
// database's CHECK on InvitationDesign.format (and InvitationStarter's)
// allows exactly these, so a new one needs a migration first.
export const CANVAS_FORMAT_NAMES = ['4:5', '9:16'] as const;
export type CanvasFormat = (typeof CANVAS_FORMAT_NAMES)[number];

// A document key's rule: a named rule (valueRules.document), or one of three
// shapes with their own parameters.
export type DocumentKeyRule =
  | string
  | { number: readonly [number, number] }
  | { oneOf: readonly unknown[] }
  | { plainText: number };

export type KeyRules = Readonly<Record<string, DocumentKeyRule>>;

export interface DesignCaps {
  elements: number;
  images: number;
  documentBytes: number;
  svgBytes: number;
  svgInputBytes: number;
  pathBytes: number;
  minTextUnits: number;
}

export interface DesignAllowlist {
  formats: { width: number; heights: Readonly<Record<CanvasFormat, number>> };
  fonts: readonly string[];
  caps: DesignCaps;
  document: {
    topLevelKeys: readonly string[];
    commonKeys: KeyRules;
    elements: Readonly<Record<string, KeyRules>>;
    rsvpButton: { type: string; role: string; maxParts: number; partTypes: readonly string[]; keys: KeyRules };
  };
  svg: {
    elements: readonly string[];
    forbiddenElements: readonly string[];
    attributes: Readonly<Record<string, string>>;
    styleProperties: Readonly<Record<string, string>>;
  };
  valueRules: { document: Readonly<Record<string, string>>; svg: Readonly<Record<string, string>> };
}

type Obj = Record<string, unknown>;

const fail = (where: string, what: string): never => {
  throw new Error(`design-allowlist.json: ${where} ${what}`);
};

const isObj = (value: unknown): value is Obj => typeof value === 'object' && value !== null && !Array.isArray(value);

// An object with exactly these keys (plus a '$comment', which is documentation).
const section = (value: unknown, where: string, keys: readonly string[]): Obj => {
  if (!isObj(value)) return fail(where, 'must be an object');
  const actual = Object.keys(value).filter((k) => k !== '$comment');
  const unknown = actual.filter((k) => !keys.includes(k));
  const missing = keys.filter((k) => !(k in value));
  if (unknown.length || missing.length) {
    fail(where, `must have exactly ${keys.join(', ')} (unknown: ${unknown.join(', ') || 'none'}; missing: ${missing.join(', ') || 'none'})`);
  }
  return value;
};

const positiveInt = (value: unknown, where: string): number =>
  typeof value === 'number' && Number.isInteger(value) && value > 0 ? value : fail(where, 'must be a whole number above 0');

const stringList = (value: unknown, where: string): string[] => {
  if (!Array.isArray(value) || value.length === 0 || value.some((v) => typeof v !== 'string' || v.length === 0)) {
    return fail(where, 'must be a non-empty list of names');
  }
  if (new Set(value).size !== value.length) fail(where, 'must not repeat a name');
  return value as string[];
};

const stringMap = (value: unknown, where: string): Record<string, string> => {
  if (!isObj(value)) return fail(where, 'must be an object');
  const out: Record<string, string> = {};
  for (const [key, rule] of Object.entries(value)) {
    if (key === '$comment') continue;
    if (typeof rule !== 'string' || rule.length === 0) fail(`${where}.${key}`, 'must name a rule');
    out[key] = rule as string;
  }
  return out;
};

const keyRule = (value: unknown, where: string): DocumentKeyRule => {
  if (typeof value === 'string' && value.length > 0) return value;
  if (isObj(value) && Object.keys(value).length === 1) {
    const { number, oneOf, plainText } = value;
    if (Array.isArray(number) && number.length === 2 && number.every((n) => typeof n === 'number' && Number.isFinite(n)) && number[0] <= number[1]) {
      return { number: [number[0] as number, number[1] as number] };
    }
    if (Array.isArray(oneOf) && oneOf.length > 0) return { oneOf };
    if (plainText !== undefined) return { plainText: positiveInt(plainText, `${where}.plainText`) };
  }
  return fail(where, 'must be a rule name, { number: [min, max] }, { oneOf: [...] } or { plainText: maxCharacters }');
};

const keyRules = (value: unknown, where: string): KeyRules => {
  if (!isObj(value)) return fail(where, 'must be an object');
  return Object.fromEntries(Object.entries(value).filter(([k]) => k !== '$comment').map(([k, rule]) => [k, keyRule(rule, `${where}.${k}`)]));
};

export const parseDesignAllowlist = (raw: unknown): DesignAllowlist => {
  const top = section(raw, 'the file', ['allowlistVersion', 'formats', 'fonts', 'caps', 'document', 'svg', 'valueRules']);
  positiveInt(top['allowlistVersion'], 'allowlistVersion');

  const formats = section(top['formats'], 'formats', ['width', 'heights']);
  const heights = section(formats['heights'], 'formats.heights', CANVAS_FORMAT_NAMES);
  const parsedHeights = Object.fromEntries(CANVAS_FORMAT_NAMES.map((f) => [f, positiveInt(heights[f], `formats.heights.${f}`)])) as Record<CanvasFormat, number>;

  const caps = section(top['caps'], 'caps', ['elements', 'images', 'documentBytes', 'svgBytes', 'svgInputBytes', 'pathBytes', 'minTextUnits']);
  const parsedCaps = Object.fromEntries(
    Object.entries(caps).filter(([k]) => k !== '$comment').map(([k, v]) => [k, positiveInt(v, `caps.${k}`)])
  ) as unknown as DesignCaps;

  const doc = section(top['document'], 'document', ['topLevelKeys', 'commonKeys', 'elements', 'rsvpButton']);
  const elements = doc['elements'];
  if (!isObj(elements)) fail('document.elements', 'must be an object');
  const parsedElements = Object.fromEntries(
    Object.entries(elements as Obj).filter(([k]) => k !== '$comment').map(([type, keys]) => [type, keyRules(keys, `document.elements.${type}`)])
  );
  const rsvp = section(doc['rsvpButton'], 'document.rsvpButton', ['type', 'role', 'maxParts', 'partTypes', 'keys']);
  if (typeof rsvp['type'] !== 'string' || typeof rsvp['role'] !== 'string') fail('document.rsvpButton', 'needs a type and a role');
  const partTypes = stringList(rsvp['partTypes'], 'document.rsvpButton.partTypes');
  for (const t of partTypes) if (!(t in parsedElements)) fail('document.rsvpButton.partTypes', `names '${t}', which isn't in document.elements`);
  if (!partTypes.includes('Textbox')) fail('document.rsvpButton.partTypes', 'must include Textbox (the label)');

  const svg = section(top['svg'], 'svg', ['elements', 'forbiddenElements', 'attributes', 'styleProperties']);
  const valueRules = section(top['valueRules'], 'valueRules', ['document', 'svg']);

  return {
    formats: { width: positiveInt(formats['width'], 'formats.width'), heights: parsedHeights },
    fonts: stringList(top['fonts'], 'fonts'),
    caps: parsedCaps,
    document: {
      topLevelKeys: stringList(doc['topLevelKeys'], 'document.topLevelKeys'),
      commonKeys: keyRules(doc['commonKeys'], 'document.commonKeys'),
      elements: parsedElements,
      rsvpButton: {
        type: rsvp['type'] as string,
        role: rsvp['role'] as string,
        maxParts: positiveInt(rsvp['maxParts'], 'document.rsvpButton.maxParts'),
        partTypes,
        keys: keyRules(rsvp['keys'], 'document.rsvpButton.keys'),
      },
    },
    svg: {
      elements: stringList(svg['elements'], 'svg.elements'),
      forbiddenElements: stringList(svg['forbiddenElements'], 'svg.forbiddenElements'),
      attributes: stringMap(svg['attributes'], 'svg.attributes'),
      styleProperties: stringMap(svg['styleProperties'], 'svg.styleProperties'),
    },
    valueRules: {
      document: stringMap(valueRules['document'], 'valueRules.document'),
      svg: stringMap(valueRules['svg'], 'valueRules.svg'),
    },
  };
};

// Every rule name a configuration uses must be one the code implements AND
// one the file documents, and every documented one must be implemented: a
// typo, or a rule added on one side only, stops the app at load.
export const assertRulesImplemented = (
  area: 'document' | 'svg',
  documented: Readonly<Record<string, string>>,
  implemented: ReadonlySet<string>,
  used: Iterable<string>
): void => {
  for (const name of Object.keys(documented)) {
    if (!implemented.has(name)) fail(`valueRules.${area}.${name}`, "is documented but the code doesn't implement it");
  }
  for (const name of implemented) {
    if (!(name in documented)) fail(`valueRules.${area}`, `doesn't document the rule '${name}'`);
  }
  for (const name of used) {
    if (!implemented.has(name)) fail(area, `uses the rule '${name}', which isn't one of valueRules.${area}`);
  }
};

export const DESIGN_ALLOWLIST: DesignAllowlist = parseDesignAllowlist(allowlistFile);
