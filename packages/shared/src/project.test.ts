import { describe, expect, it } from 'vitest';
import { PageRefSchema, ProjectPayloadSchema } from './project';

const pageRef = {
  id: '11111111-1111-4111-8111-111111111111',
  documentId: '22222222-2222-4222-8222-222222222222',
  sourcePageIndex: 0,
  rotation: 0 as const,
};

describe('PageRefSchema', () => {
  it('accepts a representative page ref', () => {
    expect(PageRefSchema.safeParse(pageRef).success).toBe(true);
  });

  it('accepts all four canonical rotations', () => {
    for (const rotation of [0, 90, 180, 270] as const) {
      expect(PageRefSchema.safeParse({ ...pageRef, rotation }).success).toBe(true);
    }
  });

  it('rejects a non-canonical rotation', () => {
    expect(PageRefSchema.safeParse({ ...pageRef, rotation: 45 }).success).toBe(false);
  });

  it('rejects a negative sourcePageIndex', () => {
    expect(PageRefSchema.safeParse({ ...pageRef, sourcePageIndex: -1 }).success).toBe(false);
  });
});

describe('ProjectPayloadSchema', () => {
  const minimalPayload = {
    name: 'My Project',
    pages: [pageRef],
    annotations: [],
  };

  it('accepts a minimal payload and defaults settings/docMetadata/schemaVersion', () => {
    const result = ProjectPayloadSchema.safeParse(minimalPayload);
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data.settings).toEqual({});
      expect(result.data.docMetadata).toEqual({});
      expect(result.data.schemaVersion).toBe(1);
    }
  });

  it('rejects an empty pages array', () => {
    const result = ProjectPayloadSchema.safeParse({ ...minimalPayload, pages: [] });
    expect(result.success).toBe(false);
  });

  it('rejects a schemaVersion other than 1', () => {
    const result = ProjectPayloadSchema.safeParse({ ...minimalPayload, schemaVersion: 2 });
    expect(result.success).toBe(false);
  });

  it('rejects an empty name', () => {
    const result = ProjectPayloadSchema.safeParse({ ...minimalPayload, name: '' });
    expect(result.success).toBe(false);
  });
});
