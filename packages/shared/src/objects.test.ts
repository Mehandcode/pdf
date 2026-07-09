import { describe, expect, it } from 'vitest';
import {
  BlurRegionSchema,
  DocObjectSchema,
  FontFamilySchema,
  ImageObjectSchema,
  RedactionRegionSchema,
  TextObjectSchema,
} from './objects';
import { ProjectPayloadSchema } from './project';

const imageObj = {
  id: '11111111-1111-4111-8111-111111111111',
  type: 'image' as const,
  page: 0,
  bounds: { x: 10, y: 20, width: 100, height: 50 },
  asset: {
    assetId: '22222222-2222-4222-8222-222222222222',
    sha256: 'abc',
    mime: 'image/png' as const,
    naturalWidth: 200,
    naturalHeight: 100,
  },
};

describe('ImageObjectSchema', () => {
  it('parses a minimal image object and applies defaults', () => {
    const parsed = ImageObjectSchema.parse(imageObj);
    expect(parsed.rotation).toBe(0);
    expect(parsed.opacity).toBe(1);
    expect(parsed.type).toBe('image');
  });

  it('rejects zero-size bounds', () => {
    expect(() => ImageObjectSchema.parse({ ...imageObj, bounds: { x: 0, y: 0, width: 0, height: 10 } })).toThrow();
  });

  it('is selected by the DocObject union discriminant', () => {
    expect(DocObjectSchema.parse(imageObj).type).toBe('image');
  });
});

describe('ProjectPayload.objects (additive, backward compatible)', () => {
  const base = {
    name: 'P',
    pages: [
      {
        id: '33333333-3333-4333-8333-333333333333',
        documentId: '44444444-4444-4444-8444-444444444444',
        sourcePageIndex: 0,
        rotation: 0 as const,
      },
    ],
    annotations: [],
  };

  it('defaults objects to [] when omitted (existing saved projects still parse)', () => {
    const parsed = ProjectPayloadSchema.parse(base);
    expect(parsed.objects).toEqual([]);
  });

  it('round-trips an image object', () => {
    const parsed = ProjectPayloadSchema.parse({ ...base, objects: [imageObj] });
    expect(parsed.objects).toHaveLength(1);
    expect(parsed.objects[0].type).toBe('image');
  });
});

describe('WS3 blur + redaction region schemas', () => {
  const base = { id: '55555555-5555-4555-8555-555555555555', page: 0, bounds: { x: 1, y: 2, width: 30, height: 10 } };

  it('parses a blur region', () => {
    const b = BlurRegionSchema.parse({ ...base, type: 'blur', radiusPt: 8 });
    expect(b.type).toBe('blur');
    expect(b.radiusPt).toBe(8);
  });

  it('redaction fill defaults to black', () => {
    const r = RedactionRegionSchema.parse({ ...base, type: 'redaction' });
    expect(r.fill).toBe('#000000');
  });

  it('the DocObject union discriminates blur / redaction / image by type', () => {
    expect(DocObjectSchema.parse({ ...base, type: 'blur', radiusPt: 4 }).type).toBe('blur');
    expect(DocObjectSchema.parse({ ...base, type: 'redaction' }).type).toBe('redaction');
  });

  it('an image object accepts an optional compression setting', () => {
    const img = ImageObjectSchema.parse({
      id: base.id,
      type: 'image',
      page: 0,
      bounds: base.bounds,
      asset: { assetId: '66666666-6666-4666-8666-666666666666', sha256: 's', mime: 'image/jpeg', naturalWidth: 4, naturalHeight: 4 },
      compression: { format: 'jpeg', quality: 0.6 },
    });
    expect(img.compression?.quality).toBe(0.6);
  });
});

describe('FontFamilySchema', () => {
  it('accepts sans/serif/mono only', () => {
    expect(FontFamilySchema.parse('sans')).toBe('sans');
    expect(FontFamilySchema.parse('serif')).toBe('serif');
    expect(FontFamilySchema.parse('mono')).toBe('mono');
    expect(() => FontFamilySchema.parse('cursive')).toThrow();
  });
});

describe('WS4 TextObjectSchema', () => {
  const textBase = {
    id: '77777777-7777-4777-8777-777777777777',
    type: 'text' as const,
    page: 0,
    bounds: { x: 10, y: 20, width: 200, height: 40 },
    content: 'Hello\nworld',
    fontFamily: 'sans' as const,
    fontSize: 14,
    color: '#112233',
    source: 'manual' as const,
  };

  it('parses a minimal text object and applies defaults', () => {
    const parsed = TextObjectSchema.parse(textBase);
    expect(parsed.bold).toBe(false);
    expect(parsed.italic).toBe(false);
    expect(parsed.align).toBe('left');
    expect(parsed.lineHeight).toBe(1.2);
    expect(parsed.opacity).toBe(1);
    expect(parsed.content).toBe('Hello\nworld');
  });

  it('round-trips through the DocObject union', () => {
    const parsed = DocObjectSchema.parse(textBase);
    expect(parsed.type).toBe('text');
  });

  it('round-trips through ProjectPayload.objects', () => {
    const base = {
      name: 'P',
      pages: [
        {
          id: '33333333-3333-4333-8333-333333333333',
          documentId: '44444444-4444-4444-8444-444444444444',
          sourcePageIndex: 0,
          rotation: 0 as const,
        },
      ],
      annotations: [],
    };
    const parsed = ProjectPayloadSchema.parse({ ...base, objects: [textBase] });
    expect(parsed.objects).toHaveLength(1);
    expect(parsed.objects[0].type).toBe('text');
  });

  it('accepts an OCR-sourced text object with confidence', () => {
    const parsed = TextObjectSchema.parse({ ...textBase, source: 'ocr', confidence: 0.87 });
    expect(parsed.source).toBe('ocr');
    expect(parsed.confidence).toBeCloseTo(0.87);
  });

  it('rejects an invalid hex color', () => {
    expect(() => TextObjectSchema.parse({ ...textBase, color: 'red' })).toThrow();
  });

  it('rejects fontSize out of [1,1600] range', () => {
    expect(() => TextObjectSchema.parse({ ...textBase, fontSize: 0 })).toThrow();
    expect(() => TextObjectSchema.parse({ ...textBase, fontSize: 1601 })).toThrow();
  });

  it('rejects lineHeight out of [0.8,4] range', () => {
    expect(() => TextObjectSchema.parse({ ...textBase, lineHeight: 0.5 })).toThrow();
    expect(() => TextObjectSchema.parse({ ...textBase, lineHeight: 5 })).toThrow();
  });

  it('rejects content over 20_000 chars', () => {
    expect(() => TextObjectSchema.parse({ ...textBase, content: 'a'.repeat(20_001) })).toThrow();
  });

  it('rejects an invalid align/source value', () => {
    expect(() => TextObjectSchema.parse({ ...textBase, align: 'justify' })).toThrow();
    expect(() => TextObjectSchema.parse({ ...textBase, source: 'typed' })).toThrow();
  });

  it('rejects confidence out of [0,1] range', () => {
    expect(() => TextObjectSchema.parse({ ...textBase, source: 'ocr', confidence: 1.5 })).toThrow();
  });
});
