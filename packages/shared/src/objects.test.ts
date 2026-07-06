import { describe, expect, it } from 'vitest';
import { DocObjectSchema, ImageObjectSchema } from './objects';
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
