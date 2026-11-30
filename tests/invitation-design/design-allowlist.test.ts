import { describe, it, expect, vi, afterEach } from 'vitest';
import { readFileSync } from 'fs';
import { createHash } from 'crypto';
import { DESIGN_ALLOWLIST, parseDesignAllowlist } from '../../src/modules/invitation-design/design-allowlist.js';
import { createCanvasDocumentValidator, designImageContext } from '../../src/modules/invitation-design/canvas-document-validation.util.js';
import { createCanvasSvgCleaner } from '../../src/modules/invitation-design/canvas-svg-sanitiser.util.js';
import {
  CANVAS_DOCUMENT_MAX_BYTES,
  CANVAS_FONT_ALLOWLIST,
  CANVAS_FORMATS,
  CANVAS_MAX_ELEMENTS,
  CANVAS_MAX_IMAGES,
  CANVAS_MIN_TEXT_UNITS,
  CANVAS_PATH_MAX_BYTES,
  CANVAS_SVG_INPUT_MAX_BYTES,
  CANVAS_SVG_MAX_BYTES,
  CANVAS_WIDTH,
} from '../../src/modules/invitation-design/canvas-design.constants.js';
import { HttpError } from '../../src/shared/errors/http-error.js';
import { fabricImage, fabricPath, fabricRect, fabricText, PIN_SVG, svgAround } from './canvas-fixtures.js';

// ─────────────────────────────────────────
//  THE ALLOWLIST FILE (design-allowlist.json; STEERING "Invitation designs:
//  the allowlist file")
//
//  The document validator and the SVG cleaner build their configuration
//  from the file: a font or a cap changed in it changes what each accepts.
//  Each case reads the file as it is on disk, changes one thing in a copy,
//  and builds a validator and a cleaner from that copy; the last block
//  swaps the file itself under the real modules.
// ─────────────────────────────────────────

const FILE = new URL('../../src/modules/invitation-design/design-allowlist.json', import.meta.url);
// The file as JSON, edited freely by each case (then checked by the parser).
type FileJson = Record<string, any>;
const readFile = (): FileJson => JSON.parse(readFileSync(FILE, 'utf8')) as FileJson;
const withFile = (change: (file: FileJson) => void) => {
  const file = readFile();
  change(file);
  const allowlist = parseDesignAllowlist(file);
  return { validate: createCanvasDocumentValidator(allowlist), clean: createCanvasSvgCleaner(allowlist) };
};

const ctx = designImageContext('our-cloud', 'T1', 'E1');
const IMAGE = 'https://res.cloudinary.com/our-cloud/image/upload/v1700000000/dev/t/T1/e/E1/design-asset/0f8c2a3e-1b2c-4d5e-8f90-123456789abc.webp';
const doc = (...objects: unknown[]) => ({ version: '7.4.0', objects });
const cleanOpts = { format: '4:5' as const, allowedImageUrls: new Set([IMAGE]), hasRsvpButton: false };

const refusal = (fn: () => unknown): HttpError => {
  try {
    fn();
  } catch (err) {
    if (err instanceof HttpError) return err;
    throw err;
  }
  throw new Error('expected a refusal');
};

const TEXT_IN = (font: string) => svgAround(`<text font-family="${font}" style="font-family: ${font}; fill: #112233;">Hi</text>`);

describe('the file is what the code uses', () => {
  it('the constants are read from it', () => {
    const file = readFile();
    expect([...CANVAS_FONT_ALLOWLIST]).toEqual(file['fonts']);
    expect(CANVAS_WIDTH).toBe(file['formats'].width);
    expect(CANVAS_FORMATS).toEqual(file['formats'].heights);
    expect({
      elements: CANVAS_MAX_ELEMENTS,
      images: CANVAS_MAX_IMAGES,
      documentBytes: CANVAS_DOCUMENT_MAX_BYTES,
      svgBytes: CANVAS_SVG_MAX_BYTES,
      svgInputBytes: CANVAS_SVG_INPUT_MAX_BYTES,
      pathBytes: CANVAS_PATH_MAX_BYTES,
      minTextUnits: CANVAS_MIN_TEXT_UNITS,
    }).toEqual(Object.fromEntries(Object.entries(file['caps']).filter(([k]) => k !== '$comment')));
    expect(DESIGN_ALLOWLIST).toEqual(parseDesignAllowlist(file));
  });

  it('the unchanged file builds a validator and a cleaner that accept a real design', () => {
    const { validate, clean } = withFile(() => {});
    expect(validate(doc(fabricImage(IMAGE), fabricText(), fabricPath()), ctx).elementCount).toBe(3);
    expect(clean(TEXT_IN('Great Vibes'), cleanOpts).stripped).toEqual([]);
  });

  // For the frontend's byte-identical copy (cmp, and this hash).
  it('has a SHA-256 to compare the frontend copy with', () => {
    expect(createHash('sha256').update(readFileSync(FILE)).digest('hex')).toMatch(/^[0-9a-f]{64}$/);
  });
});

describe('a font changed in the file', () => {
  it('a font taken out is refused by the validator and stripped by the cleaner', () => {
    const before = withFile(() => {});
    expect(() => before.validate(doc(fabricText({ fontFamily: 'Great Vibes' })), ctx)).not.toThrow();

    const { validate, clean } = withFile((f) => { f['fonts'] = f['fonts'].filter((n: string) => n !== 'Great Vibes'); });
    const err = refusal(() => validate(doc(fabricText({ fontFamily: 'Great Vibes' })), ctx));
    expect(err.code).toBe('DESIGN_FONT_NOT_ALLOWED');
    expect(err.message).not.toContain('Great Vibes,');

    const cleaned = clean(TEXT_IN('Great Vibes'), cleanOpts);
    expect(cleaned.stripped).toEqual(['attribute:font-family', 'style:font-family']);
    expect(cleaned.svg).not.toContain('Great Vibes');
  });

  it('a font added is accepted by both', () => {
    const before = withFile(() => {});
    expect(refusal(() => before.validate(doc(fabricText({ fontFamily: 'Comic Neue' })), ctx)).code).toBe('DESIGN_FONT_NOT_ALLOWED');
    expect(before.clean(TEXT_IN('Comic Neue'), cleanOpts).stripped).toContain('attribute:font-family');

    const { validate, clean } = withFile((f) => { f['fonts'].push('Comic Neue'); });
    expect(() => validate(doc(fabricText({ fontFamily: 'Comic Neue' })), ctx)).not.toThrow();
    const cleaned = clean(TEXT_IN('Comic Neue'), cleanOpts);
    expect(cleaned.stripped).toEqual([]);
    expect(cleaned.svg).toContain('font-family="Comic Neue"');
  });
});

describe('a cap changed in the file', () => {
  it('elements', () => {
    const three = doc(fabricRect(), fabricRect(), fabricRect());
    expect(() => withFile(() => {}).validate(three, ctx)).not.toThrow();
    const err = refusal(() => withFile((f) => { f['caps'].elements = 2; }).validate(three, ctx));
    expect(err.code).toBe('DESIGN_TOO_MANY_ELEMENTS');
    expect(err.message).toMatch(/at most 2 elements/);
  });

  it('images', () => {
    const two = doc(fabricImage(IMAGE), fabricImage(IMAGE));
    expect(() => withFile(() => {}).validate(two, ctx)).not.toThrow();
    const err = refusal(() => withFile((f) => { f['caps'].images = 1; }).validate(two, ctx));
    expect(err.code).toBe('DESIGN_TOO_MANY_IMAGES');
    expect(err.message).toMatch(/at most 1 images/);
  });

  it('the document size', () => {
    const d = doc(fabricText());
    expect(() => withFile(() => {}).validate(d, ctx)).not.toThrow();
    expect(Buffer.byteLength(JSON.stringify(d))).toBeGreaterThan(512);
    const err = refusal(() => withFile((f) => { f['caps'].documentBytes = 512; }).validate(d, ctx));
    expect(err.code).toBe('DESIGN_DOCUMENT_TOO_LARGE');
    expect(err.message).toMatch(/the limit is 0\.5KB/);
  });

  it('the minimum text size', () => {
    const d = doc(fabricText({ fontSize: 40, scaleY: 1 }));
    expect(() => withFile(() => {}).validate(d, ctx)).not.toThrow();
    const err = refusal(() => withFile((f) => { f['caps'].minTextUnits = 48; }).validate(d, ctx));
    expect(err.code).toBe('DESIGN_TEXT_TOO_SMALL');
    expect(err.message).toMatch(/at least 48/);
  });

  it('the path size: the document refuses the drawing, the cleaner strips the d', () => {
    const before = withFile(() => {});
    expect(() => before.validate(doc(fabricPath()), ctx)).not.toThrow();
    expect(before.clean(svgAround(PIN_SVG), cleanOpts).stripped).toEqual([]);

    const small = withFile((f) => { f['caps'].pathBytes = 100; });
    expect(refusal(() => small.validate(doc(fabricPath()), ctx)).code).toBe('DESIGN_PATH_TOO_LARGE');
    const cleaned = small.clean(svgAround(PIN_SVG), cleanOpts);
    expect(cleaned.stripped).toEqual(['attribute:d']);
    expect(cleaned.svg).not.toContain(' d="');
  });

  it('the SVG size', () => {
    const svg = svgAround(`<rect x="0" y="0" width="10" height="10" fill="#112233"></rect>`.repeat(30));
    expect(() => withFile(() => {}).clean(svg, cleanOpts)).not.toThrow();
    const cleanedSmall = refusal(() => withFile((f) => { f['caps'].svgBytes = 1024; }).clean(svg, cleanOpts));
    expect(cleanedSmall.code).toBe('DESIGN_SVG_TOO_LARGE');
    const sentSmall = refusal(() => withFile((f) => { f['caps'].svgInputBytes = 1024; }).clean(svg, cleanOpts));
    expect(sentSmall.code).toBe('DESIGN_SVG_TOO_LARGE');
  });
});

describe('a broken file stops the app rather than loosening a check', () => {
  it.each([
    ['a rule the code does not implement', (f: FileJson) => { f['document'].commonKeys.left = 'anything'; }, /isn't one of valueRules.document|uses the rule 'anything'/],
    ['an SVG attribute with an unknown rule', (f: FileJson) => { f['svg'].attributes.onload = 'whatever'; }, /uses the rule 'whatever'/],
    ['a documented rule the code lacks', (f: FileJson) => { f['valueRules'].svg.cssUrl = 'url() anywhere'; }, /cssUrl/],
    ['a style property with an element-bound rule', (f: FileJson) => { f['svg'].styleProperties.d = 'pathData'; }, /can't use the rule 'pathData'/],
  ])('%s', (_label, change, message) => {
    expect(() => withFile(change)).toThrow(message);
  });

  it.each([
    ['a missing cap', (f: FileJson) => { delete f['caps'].images; }],
    ['a cap that is not a whole number', (f: FileJson) => { f['caps'].elements = '100'; }],
    ['an unknown section', (f: FileJson) => { f['extra'] = {}; }],
    ['a format the database does not allow', (f: FileJson) => { f['formats'].heights['1:1'] = 1080; }],
    ['no fonts', (f: FileJson) => { f['fonts'] = []; }],
  ])('%s', (_label, change) => {
    const file = readFile();
    change(file);
    expect(() => parseDesignAllowlist(file)).toThrow(/design-allowlist\.json/);
  });
});

// The real modules, with the file itself changed underneath them: what the
// app's own validator and cleaner (the ones the save routes call) accept.
describe('the app\'s validator and cleaner read the file', () => {
  afterEach(() => {
    vi.doUnmock('../../src/modules/invitation-design/design-allowlist.json');
    vi.resetModules();
  });

  it('a font and a cap changed in the file change what the save routes\' checks accept', async () => {
    const changed = readFile();
    changed['fonts'] = changed['fonts'].filter((n: string) => n !== 'Great Vibes');
    changed['caps'].elements = 2;
    vi.resetModules();
    vi.doMock('../../src/modules/invitation-design/design-allowlist.json', () => ({ default: changed }));
    const { assertValidCanvasDocument } = await import('../../src/modules/invitation-design/canvas-document-validation.util.js');
    const { cleanCanvasSvg } = await import('../../src/modules/invitation-design/canvas-svg-sanitiser.util.js');
    const { CANVAS_MAX_ELEMENTS: max } = await import('../../src/modules/invitation-design/canvas-design.constants.js');
    const { HttpError: FreshHttpError } = await import('../../src/shared/errors/http-error.js');

    const codeOf = (fn: () => unknown): string | undefined => {
      try {
        fn();
      } catch (err) {
        if (err instanceof FreshHttpError) return err.code;
        throw err;
      }
      return undefined;
    };

    expect(max).toBe(2);
    expect(codeOf(() => assertValidCanvasDocument(doc(fabricText({ fontFamily: 'Great Vibes' })), ctx))).toBe('DESIGN_FONT_NOT_ALLOWED');
    expect(codeOf(() => assertValidCanvasDocument(doc(fabricRect(), fabricRect(), fabricRect()), ctx))).toBe('DESIGN_TOO_MANY_ELEMENTS');
    expect(cleanCanvasSvg(TEXT_IN('Great Vibes'), cleanOpts).stripped).toEqual(['attribute:font-family', 'style:font-family']);
  });
});
