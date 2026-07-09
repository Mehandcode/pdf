// ImageCompressPanel.test.tsx (WS3 — Task 4): the panel's data flow (fetch original -> live
// preview -> Apply -> store update) with `reencodeImage` and the asset API both mocked — the real
// createImageBitmap/OffscreenCanvas pipeline is browser-only and not exercised in jsdom (see
// packages/pdf-engine/src/imageCodec.ts).
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { ImageObject, ProjectDTO } from '@pdfsuite/shared';
import { useObjectsStore } from '../../stores/objects';
import { useProjectStore } from '../../stores/project';
import { formatBytes, ImageCompressPanel } from './ImageCompressPanel';

const getAssetContentMock = vi.hoisted(() => vi.fn());
const uploadAssetMock = vi.hoisted(() => vi.fn());
const reencodeImageMock = vi.hoisted(() => vi.fn());

vi.mock('../../api/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../api/client')>();
  return {
    ...actual,
    projectsApi: { ...actual.projectsApi, getAssetContent: getAssetContentMock, uploadAsset: uploadAssetMock },
  };
});

vi.mock('@pdfsuite/pdf-engine', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@pdfsuite/pdf-engine')>();
  return { ...actual, reencodeImage: reencodeImageMock };
});

const PROJECT_ID = '11111111-1111-4111-8111-111111111111';
const DOC_ID = '22222222-2222-4222-8222-222222222222';
const PAGE_ID = '33333333-3333-4333-8333-333333333333';
const ASSET_ID = '44444444-4444-4444-8444-444444444444';
const OBJECT_ID = '55555555-5555-4555-8555-555555555555';
const PROCESSED_ASSET_ID = '66666666-6666-4666-8666-666666666666';

function dto(): ProjectDTO {
  return {
    id: PROJECT_ID,
    name: 'Test project',
    pages: [{ id: PAGE_ID, documentId: DOC_ID, sourcePageIndex: 0, rotation: 0 }],
    annotations: [],
    objects: [],
    settings: {},
    docMetadata: {},
    schemaVersion: 1,
    documents: [{ id: DOC_ID, role: 'primary', filename: 'a.pdf', sizeBytes: 10, pageCount: 1, sha256: 'x', sourceType: 'pdf' }],
    createdAt: '2026-07-01T00:00:00.000Z',
    updatedAt: '2026-07-01T00:00:00.000Z',
  };
}

function imageObject(): ImageObject {
  return {
    id: OBJECT_ID,
    type: 'image',
    page: 0,
    bounds: { x: 0, y: 0, width: 100, height: 50 },
    rotation: 0,
    opacity: 1,
    asset: { assetId: ASSET_ID, sha256: 'orig-sha', mime: 'image/png', naturalWidth: 800, naturalHeight: 400 },
  };
}

afterEach(() => {
  cleanup();
  useObjectsStore.getState().reset();
  useProjectStore.getState().reset();
  getAssetContentMock.mockReset();
  uploadAssetMock.mockReset();
  reencodeImageMock.mockReset();
});

describe('formatBytes', () => {
  it('formats sub-KB counts in bytes', () => {
    expect(formatBytes(812)).toBe('812 B');
  });
  it('formats KB-range counts rounded to whole KB', () => {
    expect(formatBytes(128 * 1024)).toBe('128 KB');
  });
  it('formats MB-range counts to one decimal', () => {
    expect(formatBytes(1.4 * 1024 * 1024)).toBe('1.4 MB');
  });
});

describe('ImageCompressPanel', () => {
  it('shows a before/after byte readout once the original loads and the preview re-encodes', async () => {
    useProjectStore.getState().setCurrent(dto());
    getAssetContentMock.mockResolvedValue(new Uint8Array(128 * 1024).buffer);
    reencodeImageMock.mockResolvedValue({ bytes: new Uint8Array(34 * 1024), mime: 'image/jpeg', width: 800, height: 400 });

    render(<ImageCompressPanel object={imageObject()} />);

    await waitFor(() => expect(screen.getByTestId('image-compress-readout').textContent).toBe('128 KB → 34 KB'));
  });

  it('Apply fetches the original, re-encodes, uploads a new asset, and issues exactly one store update carrying processedAssetId + compression', async () => {
    useProjectStore.getState().setCurrent(dto());
    useObjectsStore.getState().hydrate([imageObject()]);
    getAssetContentMock.mockResolvedValue(new Uint8Array(128 * 1024).buffer);
    reencodeImageMock.mockResolvedValue({ bytes: new Uint8Array(34 * 1024), mime: 'image/jpeg', width: 800, height: 400 });
    uploadAssetMock.mockResolvedValue({
      asset: { id: PROCESSED_ASSET_ID, mime: 'image/jpeg', sizeBytes: 34 * 1024, sha256: 'processed-sha', width: 800, height: 400 },
    });

    render(<ImageCompressPanel object={imageObject()} />);
    await waitFor(() => expect(screen.getByTestId('image-compress-readout').textContent).toBe('128 KB → 34 KB'));

    expect(useObjectsStore.getState().undoStack).toHaveLength(0);
    fireEvent.click(screen.getByTestId('image-compress-apply'));

    await waitFor(() => expect(uploadAssetMock).toHaveBeenCalledTimes(1));
    // Exactly one store mutation for the whole Apply flow.
    expect(useObjectsStore.getState().undoStack).toHaveLength(1);

    const updated = useObjectsStore.getState().objects.find((o) => o.id === OBJECT_ID);
    if (!updated || updated.type !== 'image') throw new Error('expected the image object to survive the update');
    expect(updated.processedAssetId).toBe(PROCESSED_ASSET_ID);
    expect(updated.compression).toEqual({ format: 'jpeg', quality: 0.8, maxDim: undefined });
  });

  it('Apply while a newer preview is still in flight re-encodes at the CURRENT settings instead of persisting stale preview bytes', async () => {
    useProjectStore.getState().setCurrent(dto());
    useObjectsStore.getState().hydrate([imageObject()]);
    getAssetContentMock.mockResolvedValue(new Uint8Array(1000).buffer);
    uploadAssetMock.mockResolvedValue({
      asset: { id: PROCESSED_ASSET_ID, mime: 'image/jpeg', sizeBytes: 50, sha256: 'processed-sha', width: 800, height: 400 },
    });

    // Per-call deferred control over reencodeImage so a preview can be left in flight.
    type Result = { bytes: Uint8Array; mime: string; width: number; height: number };
    const pending: { quality: number; resolve(r: Result): void }[] = [];
    reencodeImageMock.mockImplementation(
      (_bytes: Uint8Array, _mime: string, opts: { quality: number }) =>
        new Promise<Result>((resolve) => pending.push({ quality: opts.quality, resolve })),
    );

    render(<ImageCompressPanel object={imageObject()} />);

    // First preview (default quality 0.8) — resolve it so its bytes are cached.
    await waitFor(() => expect(pending).toHaveLength(1));
    expect(pending[0].quality).toBe(0.8);
    pending[0].resolve({ bytes: new Uint8Array(80), mime: 'image/jpeg', width: 800, height: 400 });
    await waitFor(() => expect(screen.getByTestId('image-compress-readout').textContent).toContain('→'));

    // Drag quality to 0.5 → a second preview starts and is left IN FLIGHT.
    fireEvent.change(screen.getByLabelText('Quality'), { target: { value: '0.5' } });
    await waitFor(() => expect(pending).toHaveLength(2));
    expect(pending[1].quality).toBe(0.5);

    // Apply now: the cached bytes are for quality 0.8 but the recorded compression will say 0.5 —
    // Apply must NOT reuse them; it must re-encode at the current settings.
    fireEvent.click(screen.getByTestId('image-compress-apply'));
    await waitFor(() => expect(pending).toHaveLength(3));
    expect(pending[2].quality).toBe(0.5);
    pending[2].resolve({ bytes: new Uint8Array(50), mime: 'image/jpeg', width: 800, height: 400 });

    await waitFor(() => expect(uploadAssetMock).toHaveBeenCalledTimes(1));
    const file = uploadAssetMock.mock.calls[0][1] as File;
    expect(file.size).toBe(50); // the 0.5-quality bytes, not the stale 80-byte 0.8-quality preview

    const updated = useObjectsStore.getState().objects.find((o) => o.id === OBJECT_ID);
    if (!updated || updated.type !== 'image') throw new Error('expected the image object to survive the update');
    expect(updated.compression).toEqual({ format: 'jpeg', quality: 0.5, maxDim: undefined });
  });

  it('Revert clears processedAssetId and compression', () => {
    useProjectStore.getState().setCurrent(dto());
    getAssetContentMock.mockResolvedValue(new Uint8Array(10).buffer);
    reencodeImageMock.mockResolvedValue({ bytes: new Uint8Array(5), mime: 'image/jpeg', width: 800, height: 400 });
    const withProcessed: ImageObject = {
      ...imageObject(),
      processedAssetId: PROCESSED_ASSET_ID,
      compression: { format: 'jpeg', quality: 0.5 },
    };
    useObjectsStore.getState().hydrate([withProcessed]);

    render(<ImageCompressPanel object={withProcessed} />);
    fireEvent.click(screen.getByTestId('image-compress-revert'));

    const updated = useObjectsStore.getState().objects.find((o) => o.id === OBJECT_ID);
    if (!updated || updated.type !== 'image') throw new Error('expected the image object to survive the update');
    expect(updated.processedAssetId).toBeUndefined();
    expect(updated.compression).toBeUndefined();
  });
});
