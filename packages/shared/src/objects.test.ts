import { describe, expect, it } from 'vitest';
import { BlurRegionSchema, DocObjectSchema, ImageObjectSchema, RedactionRegionSchema } from './objects';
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
