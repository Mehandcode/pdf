// ExportDialog redaction confirm gate (WS3, Task 3 §4.4): "N region(s) will be permanently
// redacted" must appear BEFORE the export grant is consumed, and only when the current selection
// scope actually contains redaction objects. The pdf-engine export pipeline and the entitlements
// API are both mocked here — this file is about the DIALOG's gating logic, not the bake itself
// (that's exportPdf.redaction.test.ts's job).
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import type { DocObject, PageRef, ProjectDTO } from '@pdfsuite/shared';
import { useAnnotationsStore } from '../../stores/annotations';
import { useObjectsStore } from '../../stores/objects';
import { useProjectStore } from '../../stores/project';
import { useViewerStore } from '../../stores/viewer';
import type { EngineContext } from '../../engine/EngineContext';
import { ExportDialog } from './ExportDialog';

const consumeMock = vi.hoisted(() => vi.fn());
const exportPdfMock = vi.hoisted(() => vi.fn());
const getAssetContentMock = vi.hoisted(() => vi.fn());

vi.mock('../../api/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../api/client')>();
  return {
    ...actual,
    entitlementsApi: { consume: consumeMock },
    projectsApi: { ...actual.projectsApi, getAssetContent: getAssetContentMock },
  };
});

vi.mock('@pdfsuite/pdf-engine', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@pdfsuite/pdf-engine')>();
  return {
    ...actual,
    exportPdf: exportPdfMock,
    renderPdfPageToImageData: vi.fn(),
  };
});

const PROJECT_ID = '11111111-1111-4111-8111-111111111111';
const DOC_ID = '22222222-2222-4222-8222-222222222222';

function dto(pageCount: number): ProjectDTO {
  const pages: PageRef[] = Array.from({ length: pageCount }, (_, i) => ({
    id: `p${i}`,
    documentId: DOC_ID,
    sourcePageIndex: i,
    rotation: 0,
  }));
  return {
    id: PROJECT_ID,
    name: 'Redacted report',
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

afterEach(() => {
  cleanup();
  consumeMock.mockReset();
  exportPdfMock.mockReset();
  getAssetContentMock.mockReset();
  useProjectStore.getState().reset();
  useAnnotationsStore.getState().reset();
  useObjectsStore.getState().reset();
  useViewerStore.getState().reset();
});

function setup(objects: DocObject[], pageCount = 1): void {
  const d = dto(pageCount);
  useProjectStore.setState({ current: d });
  useAnnotationsStore.setState({ pages: d.pages, annotations: [] });
  useObjectsStore.setState({ objects });
  render(
    <MemoryRouter>
      <ExportDialog engine={fakeEngine()} entitlements={null} onClose={vi.fn()} />
    </MemoryRouter>,
  );
}

describe('ExportDialog — redaction confirm gate (WS3)', () => {
  it('goes straight to granting (no confirm step) when there are no redaction objects', () => {
    consumeMock.mockResolvedValue(undefined);
    setup([]);
    fireEvent.click(screen.getByTestId('export-generate'));
    expect(screen.queryByTestId('export-redaction-confirm')).toBeNull();
    expect(consumeMock).toHaveBeenCalledWith('export');
  });

  it('shows "1 region will be permanently redacted" and does NOT consume yet, for a single in-scope redaction', () => {
    consumeMock.mockResolvedValue(undefined);
    const objects: DocObject[] = [
      { id: 'r1', type: 'redaction', page: 0, bounds: { x: 0, y: 0, width: 10, height: 10 }, fill: '#000000' },
    ];
    setup(objects);
    fireEvent.click(screen.getByTestId('export-generate'));
    expect(screen.getByTestId('export-redaction-confirm').textContent).toContain('1 region');
    expect(consumeMock).not.toHaveBeenCalled();
  });

  it('pluralizes the count for multiple redactions', () => {
    consumeMock.mockResolvedValue(undefined);
    const objects: DocObject[] = [
      { id: 'r1', type: 'redaction', page: 0, bounds: { x: 0, y: 0, width: 10, height: 10 }, fill: '#000000' },
      { id: 'r2', type: 'redaction', page: 0, bounds: { x: 20, y: 20, width: 10, height: 10 }, fill: '#000000' },
    ];
    setup(objects);
    fireEvent.click(screen.getByTestId('export-generate'));
    expect(screen.getByTestId('export-redaction-confirm').textContent).toContain('2 regions');
  });

  it('only consumes/exports after the user confirms', () => {
    consumeMock.mockResolvedValue(undefined);
    exportPdfMock.mockResolvedValue(new Blob(['x'], { type: 'application/pdf' }));
    const objects: DocObject[] = [
      { id: 'r1', type: 'redaction', page: 0, bounds: { x: 0, y: 0, width: 10, height: 10 }, fill: '#000000' },
    ];
    setup(objects);
    fireEvent.click(screen.getByTestId('export-generate'));
    expect(consumeMock).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTestId('export-redaction-confirm-continue'));
    expect(consumeMock).toHaveBeenCalledWith('export');
  });

  it('excludes redaction objects outside the selected page range from the count', () => {
    consumeMock.mockResolvedValue(undefined);
    const objects: DocObject[] = [
      { id: 'r1', type: 'redaction', page: 1, bounds: { x: 0, y: 0, width: 10, height: 10 }, fill: '#000000' },
    ];
    setup(objects, 2);
    // Select only page 1 (index 0) via the "Custom range" option — the redaction lives on page 2.
    fireEvent.click(screen.getByLabelText('Custom range'));
    fireEvent.change(screen.getByTestId('export-range-input'), { target: { value: '1' } });
    fireEvent.click(screen.getByTestId('export-generate'));
    expect(screen.queryByTestId('export-redaction-confirm')).toBeNull();
    expect(consumeMock).toHaveBeenCalledWith('export');
  });
});

describe('ExportDialog — processed-asset mime (Task 4)', () => {
  const ORIGINAL_ASSET = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  const PROCESSED_ASSET = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';

  function pngImage(withProcessed: boolean): DocObject {
    return {
      id: 'i1',
      type: 'image',
      page: 0,
      bounds: { x: 0, y: 0, width: 100, height: 50 },
      rotation: 0,
      opacity: 1,
      asset: { assetId: ORIGINAL_ASSET, sha256: 's', mime: 'image/png', naturalWidth: 100, naturalHeight: 50 },
      ...(withProcessed ? { processedAssetId: PROCESSED_ASSET, compression: { format: 'jpeg' as const, quality: 0.6 } } : {}),
    };
  }

  it('passes image/jpeg for a compressed derivative of a PNG-sourced image (mime from compression.format, not asset.mime)', async () => {
    consumeMock.mockResolvedValue(undefined);
    getAssetContentMock.mockResolvedValue(new Uint8Array([1, 2, 3]).buffer);
    exportPdfMock.mockResolvedValue(new Blob(['x'], { type: 'application/pdf' }));
    setup([pngImage(true)]);

    fireEvent.click(screen.getByTestId('export-generate'));
    await waitFor(() => expect(exportPdfMock).toHaveBeenCalledTimes(1));

    expect(getAssetContentMock).toHaveBeenCalledWith(PROJECT_ID, PROCESSED_ASSET);
    const { assets } = exportPdfMock.mock.calls[0][0] as { assets: { get(id: string): { mime: string } | undefined } };
    expect(assets.get(PROCESSED_ASSET)?.mime).toBe('image/jpeg');
  });

  it('still uses the original asset mime when no processed derivative exists', async () => {
    consumeMock.mockResolvedValue(undefined);
    getAssetContentMock.mockResolvedValue(new Uint8Array([1, 2, 3]).buffer);
    exportPdfMock.mockResolvedValue(new Blob(['x'], { type: 'application/pdf' }));
    setup([pngImage(false)]);

    fireEvent.click(screen.getByTestId('export-generate'));
    await waitFor(() => expect(exportPdfMock).toHaveBeenCalledTimes(1));

    expect(getAssetContentMock).toHaveBeenCalledWith(PROJECT_ID, ORIGINAL_ASSET);
    const { assets } = exportPdfMock.mock.calls[0][0] as { assets: { get(id: string): { mime: string } | undefined } };
    expect(assets.get(ORIGINAL_ASSET)?.mime).toBe('image/png');
  });
});

describe('ExportDialog — DOCX blocked while redactions exist (WS3)', () => {
  function docxRadio(): HTMLInputElement {
    return screen.getByTestId('export-format-docx') as HTMLInputElement;
  }

  it('disables the DOCX option and shows the explanation when a redaction object is in scope', () => {
    const objects: DocObject[] = [
      { id: 'r1', type: 'redaction', page: 0, bounds: { x: 0, y: 0, width: 10, height: 10 }, fill: '#000000' },
    ];
    setup(objects);
    expect(docxRadio().disabled).toBe(true);
    expect(screen.getByTestId('export-docx-blocked').textContent).toContain('DOCX export is unavailable');
  });

  it('keeps DOCX enabled (no copy) when there are no redactions', () => {
    setup([]);
    expect(docxRadio().disabled).toBe(false);
    expect(screen.queryByTestId('export-docx-blocked')).toBeNull();
  });

  it('blur objects do NOT block DOCX (blur is cosmetic)', () => {
    const objects: DocObject[] = [
      { id: 'b1', type: 'blur', page: 0, bounds: { x: 0, y: 0, width: 10, height: 10 }, radiusPt: 4 },
    ];
    setup(objects);
    expect(docxRadio().disabled).toBe(false);
    expect(screen.queryByTestId('export-docx-blocked')).toBeNull();
  });

  it('redactions outside the selected range do not block DOCX', () => {
    const objects: DocObject[] = [
      { id: 'r1', type: 'redaction', page: 1, bounds: { x: 0, y: 0, width: 10, height: 10 }, fill: '#000000' },
    ];
    setup(objects, 2);
    fireEvent.click(screen.getByLabelText('Custom range'));
    fireEvent.change(screen.getByTestId('export-range-input'), { target: { value: '1' } });
    expect(docxRadio().disabled).toBe(false);
    expect(screen.queryByTestId('export-docx-blocked')).toBeNull();
  });

  it('prevents submission if DOCX is somehow selected while redactions are in scope', () => {
    // Select DOCX first (allowed — no redactions in the custom scope yet), then widen the scope to
    // include the redaction page: the format radio disables AND Generate must refuse to run.
    consumeMock.mockResolvedValue(undefined);
    const objects: DocObject[] = [
      { id: 'r1', type: 'redaction', page: 1, bounds: { x: 0, y: 0, width: 10, height: 10 }, fill: '#000000' },
    ];
    setup(objects, 2);
    fireEvent.click(screen.getByLabelText('Custom range'));
    fireEvent.change(screen.getByTestId('export-range-input'), { target: { value: '1' } });
    fireEvent.click(docxRadio()); // DOCX legitimately selectable in this scope
    fireEvent.change(screen.getByTestId('export-range-input'), { target: { value: '1-2' } }); // now includes the redaction page
    expect(docxRadio().disabled).toBe(true);
    const generate = screen.getByTestId('export-generate') as HTMLButtonElement;
    expect(generate.disabled).toBe(true);
    fireEvent.click(generate);
    expect(consumeMock).not.toHaveBeenCalled();
  });
});
