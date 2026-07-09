// CompressPdfDialog metering-order test (Task 5, 03-editor-expansion.md §4.4): Tidy is free and
// unmetered; Aggressive must consume('compress') BEFORE any engine work (exportPdf compose AND
// compressPdfAggressive) runs, and must block on LIMIT_EXCEEDED before touching the engine at all.
// The pdf-engine functions and the entitlements API are mocked here — this file is about the
// DIALOG's gating/ordering logic, not the engines themselves (compressPdf.test.ts covers those).
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import type { DocObject, PageRef, ProjectDTO } from '@pdfsuite/shared';
import { useAnnotationsStore } from '../../stores/annotations';
import { useObjectsStore } from '../../stores/objects';
import { useProjectStore } from '../../stores/project';
import type { EngineContext } from '../../engine/EngineContext';
import { CompressPdfDialog } from './CompressPdfDialog';

const consumeMock = vi.hoisted(() => vi.fn());
const exportPdfMock = vi.hoisted(() => vi.fn());
const compressPdfTidyMock = vi.hoisted(() => vi.fn());
const compressPdfAggressiveMock = vi.hoisted(() => vi.fn());
const getAssetContentMock = vi.hoisted(() => vi.fn());

vi.mock('../../api/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../api/client')>();
  return {
    ...actual,
    entitlementsApi: { ...actual.entitlementsApi, consume: consumeMock },
    projectsApi: { ...actual.projectsApi, getAssetContent: getAssetContentMock },
  };
});

vi.mock('@pdfsuite/pdf-engine', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@pdfsuite/pdf-engine')>();
  return {
    ...actual,
    exportPdf: exportPdfMock,
    compressPdfTidy: compressPdfTidyMock,
    compressPdfAggressive: compressPdfAggressiveMock,
    renderPdfPageToImageData: vi.fn(),
  };
});

const PROJECT_ID = '11111111-1111-4111-8111-111111111111';
const DOC_ID = '22222222-2222-4222-8222-222222222222';

function dto(pageCount = 1): ProjectDTO {
  const pages: PageRef[] = Array.from({ length: pageCount }, (_, i) => ({
    id: `p${i}`,
    documentId: DOC_ID,
    sourcePageIndex: i,
    rotation: 0,
  }));
  return {
    id: PROJECT_ID,
    name: 'Report',
    pages,
    annotations: [],
    objects: [],
    settings: {},
    docMetadata: {},
    schemaVersion: 1,
    documents: [
      { id: DOC_ID, role: 'primary', filename: 'a.pdf', sizeBytes: 10, pageCount, sha256: 'x', sourceType: 'pdf' },
    ],
    createdAt: '2026-07-01T00:00:00.000Z',
    updatedAt: '2026-07-01T00:00:00.000Z',
  };
}

function fakeEngine(): EngineContext {
  return { docs: { asDocumentRegistry: () => ({ get: () => undefined, list: () => [] }) } } as unknown as EngineContext;
}

// jsdom's Blob has no `.arrayBuffer()` (unlike real browsers), so a real `new Blob([...])` breaks
// the dialog's Blob->bytes conversion under this test environment. Duck-type just the method the
// dialog actually calls — production code only ever calls `.arrayBuffer()` on this value.
function fakeExportedBlob(bytes: Uint8Array): Blob {
  return { arrayBuffer: async () => bytes.buffer } as unknown as Blob;
}

function setup(objects: DocObject[] = []): void {
  const d = dto();
  useProjectStore.setState({ current: d });
  useAnnotationsStore.setState({ pages: d.pages, annotations: [] });
  useObjectsStore.setState({ objects });
  render(
    <MemoryRouter>
      <CompressPdfDialog engine={fakeEngine()} entitlements={null} onClose={vi.fn()} />
    </MemoryRouter>,
  );
}

afterEach(() => {
  cleanup();
  consumeMock.mockReset();
  exportPdfMock.mockReset();
  compressPdfTidyMock.mockReset();
  compressPdfAggressiveMock.mockReset();
  getAssetContentMock.mockReset();
  useProjectStore.getState().reset();
  useAnnotationsStore.getState().reset();
  useObjectsStore.getState().reset();
});

describe('CompressPdfDialog — metering order (Task 5)', () => {
  it('Tidy mode (default) never calls consume', async () => {
    exportPdfMock.mockResolvedValue(fakeExportedBlob(new Uint8Array([1, 2, 3])));
    compressPdfTidyMock.mockResolvedValue({ bytes: new Uint8Array([1]), beforeBytes: 1, afterBytes: 1 });
    setup();

    fireEvent.click(screen.getByTestId('compress-run'));
    await waitFor(() => expect(compressPdfTidyMock).toHaveBeenCalledTimes(1));

    expect(consumeMock).not.toHaveBeenCalled();
    expect(compressPdfAggressiveMock).not.toHaveBeenCalled();
  });

  it('Aggressive mode calls consume BEFORE exportPdf, and exportPdf before compressPdfAggressive', async () => {
    consumeMock.mockResolvedValue(undefined);
    exportPdfMock.mockResolvedValue(fakeExportedBlob(new Uint8Array([1, 2, 3])));
    compressPdfAggressiveMock.mockResolvedValue(new Uint8Array([1, 2, 3]));
    setup();

    fireEvent.click(screen.getByTestId('compress-mode-aggressive'));
    fireEvent.click(screen.getByTestId('compress-run'));

    await waitFor(() => expect(compressPdfAggressiveMock).toHaveBeenCalledTimes(1));
    expect(consumeMock).toHaveBeenCalledWith('compress');
    expect(exportPdfMock).toHaveBeenCalledTimes(1);
    // Strict ordering: consume < exportPdf < compressPdfAggressive.
    expect(consumeMock.mock.invocationCallOrder[0]).toBeLessThan(exportPdfMock.mock.invocationCallOrder[0]);
    expect(exportPdfMock.mock.invocationCallOrder[0]).toBeLessThan(compressPdfAggressiveMock.mock.invocationCallOrder[0]);
  });

  it('blocks on LIMIT_EXCEEDED before touching the engine, and shows the upsell', async () => {
    const { ApiError } = await import('../../api/client');
    consumeMock.mockRejectedValue(
      new ApiError('LIMIT_EXCEEDED', 'nope', 403, { limit: 3, used: 3, resetsAt: '2026-08-01T00:00:00.000Z' }),
    );
    setup();

    fireEvent.click(screen.getByTestId('compress-mode-aggressive'));
    fireEvent.click(screen.getByTestId('compress-run'));

    await waitFor(() => expect(screen.getByText(/aggressive compressions this month/)).toBeTruthy());
    expect(exportPdfMock).not.toHaveBeenCalled();
    expect(compressPdfAggressiveMock).not.toHaveBeenCalled();
  });

  it('does not re-consume on Download-adjacent retry after an engine failure (held grant reused)', async () => {
    consumeMock.mockResolvedValue(undefined);
    exportPdfMock.mockRejectedValueOnce(new Error('boom')).mockResolvedValue(fakeExportedBlob(new Uint8Array([1, 2, 3])));
    compressPdfAggressiveMock.mockResolvedValue(new Uint8Array([1, 2, 3]));
    setup();

    fireEvent.click(screen.getByTestId('compress-mode-aggressive'));
    fireEvent.click(screen.getByTestId('compress-run'));
    await waitFor(() => expect(consumeMock).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(screen.getByTestId('compress-retry')).toBeTruthy());

    fireEvent.click(screen.getByTestId('compress-retry'));
    await waitFor(() => expect(compressPdfAggressiveMock).toHaveBeenCalledTimes(1));
    expect(consumeMock).toHaveBeenCalledTimes(1); // not re-consumed
  });
});
