// OcrRunButton — run-flow tests (Task 9, WS4). Mirrors CompressPdfDialog.test.tsx's mocking
// convention: `@pdfsuite/pdf-engine`'s functions are mocked so this file is about the metering
// ORDER/gating logic (detect-before-consume, scanned-count-only, LIMIT_EXCEEDED discards
// everything), not the engines themselves. `classifyPage` is left REAL (not mocked) — tests drive
// born-digital vs scanned classification through the fake `extractPositionedText` results, the
// same signal the real code path uses. Real tesseract.js is never imported: `runOcr` is mocked
// directly, so `ocrAssets.ts#createTesseractWorker` (and its dynamic `import('tesseract.js')`) is
// never reached at all — this file stays fast and hermetic per the task brief.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import type { EntitlementsDTO, PageRef } from '@pdfsuite/shared';
import type { ImageDataLike, PositionedItem } from '@pdfsuite/pdf-engine';
import { useAnnotationsStore } from '../../stores/annotations';
import { useObjectsStore } from '../../stores/objects';
import type { EngineContext } from '../../engine/EngineContext';
import { OcrRunButton } from './OcrRunButton';

const consumeMock = vi.hoisted(() => vi.fn());
const extractPositionedTextMock = vi.hoisted(() => vi.fn());
const renderPdfPageToImageDataMock = vi.hoisted(() => vi.fn());
const runOcrMock = vi.hoisted(() => vi.fn());
const buildTextObjectsFromOcrMock = vi.hoisted(() => vi.fn());

vi.mock('../../api/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../api/client')>();
  return {
    ...actual,
    entitlementsApi: { ...actual.entitlementsApi, consume: consumeMock },
  };
});

vi.mock('@pdfsuite/pdf-engine', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@pdfsuite/pdf-engine')>();
  return {
    ...actual,
    extractPositionedText: extractPositionedTextMock,
    renderPdfPageToImageData: renderPdfPageToImageDataMock,
    runOcr: runOcrMock,
    buildTextObjectsFromOcr: buildTextObjectsFromOcrMock,
  };
});

const DOC_ID = '22222222-2222-4222-8222-222222222222';

/** classifyPage (real, not mocked) needs >=10 items covering >=0.5% of the page area to call a
 * page born-digital — this comfortably clears both thresholds against the 612x792pt fake page. */
function manyItems(): PositionedItem[] {
  return Array.from({ length: 12 }, (_, i) => ({ x: i * 60, y: 700, w: 50, h: 12, str: `word${i}` }));
}

function fakeImg(): ImageDataLike {
  return { width: 1, height: 1, data: new Uint8ClampedArray(4) };
}

function fakeEngine(): EngineContext {
  return {
    docs: {
      // Distinguishable per source page index so the extractPositionedText mock can branch on it.
      getPage: async (_documentId: string, sourcePageIndex: number) => ({ __idx: sourcePageIndex }),
      sizeOf: () => ({ width: 612, height: 792, intrinsicRotation: 0 as const }),
      asDocumentRegistry: () => ({ get: () => ({ bytes: new Uint8Array([1, 2, 3]) }), list: () => [] }),
    },
  } as unknown as EngineContext;
}

function entitlementsFixture(over: Partial<EntitlementsDTO['limits'] & EntitlementsDTO['usage']> = {}): EntitlementsDTO {
  return {
    plan: 'free',
    status: 'active',
    currentPeriodEnd: null,
    cancelAtPeriodEnd: false,
    limits: {
      maxPdfBytes: 1,
      maxPages: 1,
      maxProjects: 1,
      exportsPerMonth: 5,
      comparisonsPerMonth: 3,
      compressionsPerMonth: 3,
      ocrPagesPerMonth: over.ocrPagesPerMonth ?? 10,
      maxAnnotationsPerProject: 1,
      maxSavePayloadBytes: 1,
      allowedTools: [],
      autosave: false,
      premiumFeatures: [],
    },
    usage: {
      projects: 0,
      exportsThisPeriod: 0,
      comparisonsThisPeriod: 0,
      compressionsThisPeriod: 0,
      ocrPagesThisPeriod: over.ocrPagesThisPeriod ?? 0,
    },
  };
}

function setup(pageCount: number, entitlements: EntitlementsDTO | null = null): void {
  const pages: PageRef[] = Array.from({ length: pageCount }, (_, i) => ({
    id: `p${i}`,
    documentId: DOC_ID,
    sourcePageIndex: i,
    rotation: 0,
  }));
  useAnnotationsStore.setState({ pages, annotations: [] });
  render(
    <MemoryRouter>
      <OcrRunButton engine={fakeEngine()} entitlements={entitlements} />
    </MemoryRouter>,
  );
}

afterEach(() => {
  cleanup();
  consumeMock.mockReset();
  extractPositionedTextMock.mockReset();
  renderPdfPageToImageDataMock.mockReset();
  runOcrMock.mockReset();
  buildTextObjectsFromOcrMock.mockReset();
  useAnnotationsStore.getState().reset();
  useObjectsStore.getState().reset();
});

describe('OcrRunButton — metering order (Task 9)', () => {
  it('consume is called with the scanned-page count only — born-digital pages are free and not counted', async () => {
    consumeMock.mockResolvedValue({ allowed: true, remaining: -1 });
    // pages: 0=scanned, 1=born-digital, 2=scanned
    extractPositionedTextMock.mockImplementation(async (page: { __idx: number }) => (page.__idx === 1 ? manyItems() : []));
    renderPdfPageToImageDataMock.mockResolvedValue({ img: fakeImg(), widthPt: 612, heightPt: 792 });
    runOcrMock.mockResolvedValue([]);
    buildTextObjectsFromOcrMock.mockImplementation((_words: unknown, opts: { page: number }) => [
      { id: `ocr-${opts.page}`, type: 'text', page: opts.page, bounds: { x: 0, y: 0, width: 10, height: 10 }, content: 'x', fontFamily: 'sans', fontSize: 10, bold: false, italic: false, color: '#111111', align: 'left', lineHeight: 1.2, opacity: 1, source: 'ocr', confidence: 0.9 },
    ]);
    setup(3);

    fireEvent.click(screen.getByTestId('ocr-run-all'));

    await waitFor(() => expect(consumeMock).toHaveBeenCalledTimes(1));
    expect(consumeMock).toHaveBeenCalledWith('ocr', 2);
    await waitFor(() => expect(useObjectsStore.getState().objects.length).toBeGreaterThan(0));
  });

  it('an all-born-digital run adds text objects and skips consume entirely', async () => {
    extractPositionedTextMock.mockResolvedValue(manyItems());
    setup(2);

    fireEvent.click(screen.getByTestId('ocr-run-all'));

    await waitFor(() => expect(useObjectsStore.getState().objects.length).toBeGreaterThan(0));
    expect(consumeMock).not.toHaveBeenCalled();
    expect(runOcrMock).not.toHaveBeenCalled();
    // One line-clustered text object per born-digital page (all 12 items sit on the same line).
    expect(useObjectsStore.getState().objects).toHaveLength(2);
    for (const obj of useObjectsStore.getState().objects) {
      expect(obj.type).toBe('text');
      if (obj.type === 'text') expect(obj.source).toBe('manual');
    }
  });

  it('a zero-page run (empty project) never calls consume', async () => {
    setup(0);
    fireEvent.click(screen.getByTestId('ocr-run-all'));
    await new Promise((r) => setTimeout(r, 0));
    expect(consumeMock).not.toHaveBeenCalled();
    expect(useObjectsStore.getState().objects).toHaveLength(0);
  });

  it('LIMIT_EXCEEDED shows the upsell and adds nothing — including born-digital objects from the same run', async () => {
    const { ApiError } = await import('../../api/client');
    consumeMock.mockRejectedValue(new ApiError('LIMIT_EXCEEDED', 'nope', 403, { limit: 10, used: 10, resetsAt: '2026-08-01T00:00:00.000Z' }));
    // page 0 born-digital, page 1 scanned — consume is still reached (>=1 scanned page) and fails.
    extractPositionedTextMock.mockImplementation(async (page: { __idx: number }) => (page.__idx === 0 ? manyItems() : []));
    setup(2);

    fireEvent.click(screen.getByTestId('ocr-run-all'));

    await waitFor(() => expect(screen.getByTestId('ocr-upsell')).toBeTruthy());
    expect(screen.getByTestId('ocr-upsell').textContent).toContain('10/10');
    expect(useObjectsStore.getState().objects).toHaveLength(0);
    expect(runOcrMock).not.toHaveBeenCalled();
  });

  it('PLAN_REQUIRED also shows the upsell', async () => {
    const { ApiError } = await import('../../api/client');
    consumeMock.mockRejectedValue(new ApiError('PLAN_REQUIRED', 'nope', 402, { limit: 0, used: 0, resetsAt: null }));
    extractPositionedTextMock.mockResolvedValue([]); // scanned
    setup(1);

    fireEvent.click(screen.getByTestId('ocr-run-page'));

    await waitFor(() => expect(screen.getByTestId('ocr-upsell')).toBeTruthy());
    expect(useObjectsStore.getState().objects).toHaveLength(0);
  });
});

describe('OcrRunButton — running state (Task 9)', () => {
  it('disables both OCR buttons while running, with a tooltip, and re-enables after', async () => {
    consumeMock.mockResolvedValue({ allowed: true, remaining: -1 });
    extractPositionedTextMock.mockResolvedValue([]); // scanned
    renderPdfPageToImageDataMock.mockResolvedValue({ img: fakeImg(), widthPt: 612, heightPt: 792 });
    runOcrMock.mockResolvedValue([]);
    buildTextObjectsFromOcrMock.mockReturnValue([]);
    setup(1);

    fireEvent.click(screen.getByTestId('ocr-run-page'));

    const runPageBtn = screen.getByTestId('ocr-run-page') as HTMLButtonElement;
    const runAllBtn = screen.getByTestId('ocr-run-all') as HTMLButtonElement;
    expect(runPageBtn.disabled).toBe(true);
    expect(runAllBtn.disabled).toBe(true);
    expect(runPageBtn.title).toContain('already running');

    await waitFor(() => expect((screen.getByTestId('ocr-run-page') as HTMLButtonElement).disabled).toBe(false));
  });
});

describe('OcrRunButton — meter display (Task 9)', () => {
  it('shows the ocrPagesThisPeriod/ocrPagesPerMonth meter', () => {
    setup(1, entitlementsFixture({ ocrPagesPerMonth: 10, ocrPagesThisPeriod: 3 }));
    expect(screen.getByTestId('ocr-meter').textContent).toContain('7 of 10');
  });

  it('shows "Unlimited" for premium (ocrPagesPerMonth: -1)', () => {
    setup(1, entitlementsFixture({ ocrPagesPerMonth: -1, ocrPagesThisPeriod: 40 }));
    expect(screen.getByTestId('ocr-meter').textContent).toContain('Unlimited');
  });

  it('renders no meter while entitlements are still loading (null)', () => {
    setup(1, null);
    expect(screen.queryByTestId('ocr-meter')).toBeNull();
  });
});
