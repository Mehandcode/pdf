import { describe, expect, it } from 'vitest';
import { AnnotationSchema, PointsOrBoundsSchema, ToolIdSchema } from './annotations';

const baseAnnotation = {
  id: '11111111-1111-4111-8111-111111111111',
  page: 0,
  author: 'Ada Lovelace',
  timestamp: '2026-01-01T00:00:00.000Z',
  tool: 'pen' as const,
  pointsOrBounds: {
    type: 'points' as const,
    points: [
      { x: 10, y: 20 },
      { x: 30, y: 40 },
    ],
  },
  color: '#FF00AA',
  thickness: 2,
  opacity: 1,
  content: null,
};

describe('ToolIdSchema', () => {
  it('accepts all ten canonical tool ids', () => {
    const tools = [
      'pen',
      'highlighter',
      'text-highlight',
      'text-underline',
      'text-strikeout',
      'rect',
      'comment',
      'link',
      'signature',
      'line',
    ];
    expect(tools).toHaveLength(10);
    for (const tool of tools) {
      expect(ToolIdSchema.safeParse(tool).success).toBe(true);
    }
  });

  it('rejects an unknown tool id', () => {
    expect(ToolIdSchema.safeParse('eraser').success).toBe(false);
  });
});

describe('PointsOrBoundsSchema', () => {
  it('accepts a points payload with >= 2 points', () => {
    const result = PointsOrBoundsSchema.safeParse({
      type: 'points',
      points: [
        { x: 0, y: 0 },
        { x: 1, y: 1 },
      ],
    });
    expect(result.success).toBe(true);
  });

  it('rejects a points payload with a single point', () => {
    const result = PointsOrBoundsSchema.safeParse({
      type: 'points',
      points: [{ x: 0, y: 0 }],
    });
    expect(result.success).toBe(false);
  });

  it('accepts a bounds payload with positive width/height, lower-left origin', () => {
    const result = PointsOrBoundsSchema.safeParse({
      type: 'bounds',
      x: 10,
      y: 20,
      width: 100,
      height: 50,
    });
    expect(result.success).toBe(true);
  });

  it('rejects a bounds payload with non-positive width', () => {
    const result = PointsOrBoundsSchema.safeParse({
      type: 'bounds',
      x: 10,
      y: 20,
      width: 0,
      height: 50,
    });
    expect(result.success).toBe(false);
  });

  it('accepts a quads payload with >= 1 rect', () => {
    const result = PointsOrBoundsSchema.safeParse({
      type: 'quads',
      rects: [{ x: 0, y: 0, width: 10, height: 5 }],
    });
    expect(result.success).toBe(true);
  });

  it('rejects an unknown discriminant', () => {
    const result = PointsOrBoundsSchema.safeParse({ type: 'polygon', points: [] });
    expect(result.success).toBe(false);
  });
});

describe('AnnotationSchema', () => {
  it('accepts a representative pen annotation', () => {
    const result = AnnotationSchema.safeParse(baseAnnotation);
    expect(result.success).toBe(true);
  });

  it('accepts a filled rect annotation with fill:true', () => {
    const result = AnnotationSchema.safeParse({
      ...baseAnnotation,
      id: '22222222-2222-4222-8222-222222222222',
      tool: 'rect',
      pointsOrBounds: { type: 'bounds', x: 0, y: 0, width: 10, height: 10 },
      fill: true,
    });
    expect(result.success).toBe(true);
  });

  it('rejects a non-uuid id', () => {
    const result = AnnotationSchema.safeParse({ ...baseAnnotation, id: 'not-a-uuid' });
    expect(result.success).toBe(false);
  });

  it('rejects a negative page index', () => {
    const result = AnnotationSchema.safeParse({ ...baseAnnotation, page: -1 });
    expect(result.success).toBe(false);
  });

  it('rejects a color that is not a 6-digit hex', () => {
    const result = AnnotationSchema.safeParse({ ...baseAnnotation, color: 'red' });
    expect(result.success).toBe(false);
  });

  it('rejects thickness above 72pt', () => {
    const result = AnnotationSchema.safeParse({ ...baseAnnotation, thickness: 100 });
    expect(result.success).toBe(false);
  });

  it('rejects opacity outside [0,1]', () => {
    const result = AnnotationSchema.safeParse({ ...baseAnnotation, opacity: 1.5 });
    expect(result.success).toBe(false);
  });

  it('rejects an unknown tool id', () => {
    const result = AnnotationSchema.safeParse({ ...baseAnnotation, tool: 'eraser' });
    expect(result.success).toBe(false);
  });

  it('accepts null content and a comment with string content', () => {
    expect(AnnotationSchema.safeParse(baseAnnotation).success).toBe(true);
    const comment = AnnotationSchema.safeParse({
      ...baseAnnotation,
      id: '33333333-3333-4333-8333-333333333333',
      tool: 'comment',
      pointsOrBounds: { type: 'bounds', x: 0, y: 0, width: 10, height: 10 },
      content: 'a note',
    });
    expect(comment.success).toBe(true);
  });
});
