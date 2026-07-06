// Save / Save As / 409-conflict flows (01-frontend-pdf-engine.md §12.3) against a mocked fetch.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Annotation, PageRef, ProjectDTO } from '@pdfsuite/shared';
import { useProjectStore } from './project';
import { useAnnotationsStore } from './annotations';
import { useViewerStore } from './viewer';

const PROJECT_ID = '11111111-1111-4111-8111-111111111111';
const DOC_ID = '22222222-2222-4222-8222-222222222222';
const PAGE_ID = '33333333-3333-4333-8333-333333333333';

function pageRef(): PageRef {
  return { id: PAGE_ID, documentId: DOC_ID, sourcePageIndex: 0, rotation: 0 };
}

function annotation(): Annotation {
  return {
    id: '44444444-4444-4444-8444-444444444444',
    page: 0,
    author: 'Tess',
    timestamp: '2026-07-04T10:00:00.000Z',
    tool: 'pen',
    pointsOrBounds: { type: 'points', points: [{ x: 1, y: 2 }, { x: 3, y: 4 }] },
    color: '#1a1a1e',
    thickness: 2,
    opacity: 1,
    content: null,
  };
}

function dto(updatedAt: string): ProjectDTO {
  return {
    id: PROJECT_ID,
    name: 'Test project',
    pages: [pageRef()],
    annotations: [],
    objects: [],
    settings: { custom: 'kept' },
    docMetadata: {},
    schemaVersion: 1,
    documents: [
      { id: DOC_ID, role: 'primary', filename: 'a.pdf', sizeBytes: 10, pageCount: 1, sha256: 'x', sourceType: 'pdf' },
    ],
    createdAt: '2026-07-01T00:00:00.000Z',
    updatedAt,
  };
}

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

describe('projectStore save flows', () => {
  const fetchMock = vi.fn<typeof fetch>();

  beforeEach(() => {
    vi.stubGlobal('fetch', fetchMock);
    fetchMock.mockReset();
    useProjectStore.getState().reset();
    useAnnotationsStore.getState().reset();
    useViewerStore.getState().reset();
    useProjectStore.getState().setCurrent(dto('2026-07-04T09:00:00.000Z'));
    useAnnotationsStore.getState().hydrate([pageRef()], [annotation()]);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('buildPayload assembles pages/annotations from the annotations store and pins viewer settings', () => {
    useViewerStore.getState().setZoomMode({ kind: 'percent', value: 150 });
    useViewerStore.getState().setCurrentPage(0);
    useViewerStore.getState().setSidebarOpen(true);
    const payload = useProjectStore.getState().buildPayload();
    expect(payload.pages).toHaveLength(1);
    expect(payload.annotations).toHaveLength(1);
    expect(payload.name).toBe('Test project');
    expect(payload.settings).toMatchObject({
      custom: 'kept', // unknown keys preserved round-trip (§12.5)
      zoomMode: { kind: 'percent', value: 150 },
      lastPage: 0,
      sidebarOpen: true,
    });
  });

  it('save() PUTs with baseUpdatedAt and clears dirty on 200', async () => {
    useProjectStore.getState().markDirty('annotations');
    fetchMock.mockResolvedValueOnce(jsonResponse(200, dto('2026-07-04T10:30:00.000Z')));

    const result = await useProjectStore.getState().save();

    expect(result).toBe('saved');
    const [url, init] = fetchMock.mock.calls[0];
    expect(String(url)).toBe(`/api/projects/${PROJECT_ID}`);
    expect(init?.method).toBe('PUT');
    const body = JSON.parse(String(init?.body)) as { baseUpdatedAt: string; annotations: unknown[] };
    expect(body.baseUpdatedAt).toBe('2026-07-04T09:00:00.000Z');
    expect(body.annotations).toHaveLength(1);
    const s = useProjectStore.getState();
    expect(s.dirty).toBe(false);
    expect(s.saveState).toBe('idle');
    expect(s.current?.updatedAt).toBe('2026-07-04T10:30:00.000Z');
  });

  it('save() enters conflict state on 409 and keeps dirty', async () => {
    useProjectStore.getState().markDirty('annotations');
    fetchMock.mockResolvedValueOnce(
      jsonResponse(409, { error: { code: 'CONFLICT', message: 'Project was modified.' } }),
    );

    const result = await useProjectStore.getState().save();

    expect(result).toBe('conflict');
    expect(useProjectStore.getState().saveState).toBe('conflict');
    expect(useProjectStore.getState().dirty).toBe(true);
  });

  it('overwrite() refetches the fresh updatedAt then re-PUTs', async () => {
    fetchMock
      .mockResolvedValueOnce(jsonResponse(200, dto('2026-07-04T11:00:00.000Z'))) // GET fresh
      .mockResolvedValueOnce(jsonResponse(200, dto('2026-07-04T11:05:00.000Z'))); // PUT

    const result = await useProjectStore.getState().overwrite();

    expect(result).toBe('saved');
    expect(fetchMock).toHaveBeenCalledTimes(2);
    const [, putInit] = fetchMock.mock.calls[1];
    const body = JSON.parse(String(putInit?.body)) as { baseUpdatedAt: string };
    expect(body.baseUpdatedAt).toBe('2026-07-04T11:00:00.000Z');
    expect(useProjectStore.getState().current?.updatedAt).toBe('2026-07-04T11:05:00.000Z');
    expect(useProjectStore.getState().saveState).toBe('idle');
  });

  it('save() surfaces non-conflict failures as error state', async () => {
    fetchMock.mockResolvedValueOnce(
      jsonResponse(413, { error: { code: 'PAYLOAD_TOO_LARGE', message: 'Payload exceeds plan limit.' } }),
    );

    const result = await useProjectStore.getState().save();

    expect(result).toBe('error');
    expect(useProjectStore.getState().saveState).toBe('error');
    expect(useProjectStore.getState().saveError).toBe('Payload exceeds plan limit.');
  });

  it('saveAs() POSTs to /copy and returns the new project', async () => {
    const copy = { ...dto('2026-07-04T12:00:00.000Z'), id: '55555555-5555-4555-8555-555555555555', name: 'Copy' };
    fetchMock.mockResolvedValueOnce(jsonResponse(200, copy));

    const result = await useProjectStore.getState().saveAs('Copy');

    expect(result.id).toBe(copy.id);
    const [url, init] = fetchMock.mock.calls[0];
    expect(String(url)).toBe(`/api/projects/${PROJECT_ID}/copy`);
    expect(init?.method).toBe('POST');
    expect(JSON.parse(String(init?.body))).toEqual({ name: 'Copy' });
  });
});
