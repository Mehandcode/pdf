// useOcr hook-level tests (Task 9 fix review) — the guards that OcrRunButton.test.tsx's UI-level
// tests can't reach: the empty-list no-op, cancel-before-consume, the unmount abort, the
// project-switch write guard, chunked consume for >500 scanned pages, and the consumed-but-
// cancelled notice. Same mocking convention as OcrRunButton.test.tsx (pdf-engine + api client
// mocked; classifyPage left REAL so classification is driven by the fake extractPositionedText).
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import type { PageRef, ProjectDTO } from '@pdfsuite/shared';
import type { ImageDataLike, PositionedItem } from '@pdfsuite/pdf-engine';
import { useAnnotationsStore } from '../../stores/annotations';
import { useObjectsStore } from '../../stores/objects';
import { useProjectStore } from '../../stores/project';
import type { EngineContext } from '../../engine/EngineContext';
import { useOcr } from './useOcr';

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
const PROJECT_A = '11111111-1111-4111-8111-111111111111';
const PROJECT_B = '33333333-3333-4333-8333-333333333333';

function projectDto(id: string): ProjectDTO {
  return {
    id,
    name: 'P',
    pages: [],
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

/** classifyPage (real) calls a page born-digital at >=10 items covering >=0.5% of the page. */
function manyItems(): PositionedItem[] {
  return Array.from({ length: 12 }, (_, i) => ({ x: i * 60, y: 700, w: 50, h: 12, str: `word${i}` }));
}

function fakeImg(): ImageDataLike {
  return { width: 1, height: 1, data: new Uint8ClampedArray(4) };
}

function fakeEngine(): EngineContext {
  return {
    docs: {
      getPage: async (_documentId: string, sourcePageIndex: number) => ({ __idx: sourcePageIndex }),
      sizeOf: () => ({ width: 612, height: 792, intrinsicRotation: 0 as const }),
      asDocumentRegistry: () => ({ get: () => ({ bytes: new Uint8Array([1, 2, 3]) }), list: () => [] }),
    },
  } as unknown as EngineContext;
}

function setPages(pageCount: number): void {
  const pages: PageRef[] = Array.from({ length: pageCount }, (_, i) => ({
    id: `p${i}`,
    documentId: DOC_ID,
    sourcePageIndex: i,
    rotation: 0,
  }));
  useAnnotationsStore.setState({ pages, annotations: [] });
}

afterEach(() => {
  consumeMock.mockReset();
  extractPositionedTextMock.mockReset();
  renderPdfPageToImageDataMock.mockReset();
  runOcrMock.mockReset();
  buildTextObjectsFromOcrMock.mockReset();
  useAnnotationsStore.getState().reset();
  useObjectsStore.getState().reset();
  useProjectStore.getState().reset();
});

describe('useOcr — empty-list guard', () => {
  it('an empty pageIndexes list is a no-op: no detection, no consume, not running', async () => {
    setPages(3);
    const { result } = renderHook(() => useOcr());

    await act(async () => {
      await result.current.runPageOcr(fakeEngine(), []);
    });

    expect(extractPositionedTextMock).not.toHaveBeenCalled();
    expect(consumeMock).not.toHaveBeenCalled();
    expect(result.current.running).toBe(false);
    expect(useObjectsStore.getState().objects).toHaveLength(0);
  });
});

describe('useOcr — cancel guards the metered consume (fix review Important 2)', () => {
  it('cancel during detection: consume is never called and nothing is added (no notice — nothing was spent)', async () => {
    setPages(1);
    const { result } = renderHook(() => useOcr());
    // The cancel lands while detection is still running — before any quota could be consumed.
    extractPositionedTextMock.mockImplementation(async () => {
      result.current.cancel();
      return []; // scanned
    });

    await act(async () => {
      await result.current.runPageOcr(fakeEngine(), [0]);
    });

    expect(consumeMock).not.toHaveBeenCalled();
    expect(runOcrMock).not.toHaveBeenCalled();
    expect(useObjectsStore.getState().objects).toHaveLength(0);
    expect(result.current.notice).toBeNull();
  });

  it('cancel while consume is in flight: quota is spent but nothing is added, and a notice says so', async () => {
    setPages(1);
    const { result } = renderHook(() => useOcr());
    extractPositionedTextMock.mockResolvedValue([]); // scanned
    consumeMock.mockImplementation(async () => {
      result.current.cancel(); // abort lands before consume resolves
      return { allowed: true, remaining: -1 };
    });

    await act(async () => {
      await result.current.runPageOcr(fakeEngine(), [0]);
    });

    expect(consumeMock).toHaveBeenCalledTimes(1);
    expect(runOcrMock).not.toHaveBeenCalled();
    expect(useObjectsStore.getState().objects).toHaveLength(0);
    expect(result.current.notice).toContain('1 OCR page credit');
  });
});

describe('useOcr — unmount aborts the in-flight run (fix review Important 1a)', () => {
  it('a run orphaned by unmount never consumes or writes', async () => {
    setPages(1);
    let resolveExtract: ((items: PositionedItem[]) => void) | undefined;
    extractPositionedTextMock.mockReturnValue(
      new Promise<PositionedItem[]>((resolve) => {
        resolveExtract = resolve;
      }),
    );
    const { result, unmount } = renderHook(() => useOcr());

    let runPromise: Promise<void> | undefined;
    act(() => {
      runPromise = result.current.runPageOcr(fakeEngine(), [0]);
    });
    unmount(); // navigating away — the cleanup effect aborts the controller

    await act(async () => {
      resolveExtract?.([]); // detection resolves AFTER the unmount
      await runPromise;
    });

    expect(consumeMock).not.toHaveBeenCalled();
    expect(useObjectsStore.getState().objects).toHaveLength(0);
  });
});

describe('useOcr — project-switch write guard (fix review Important 1b)', () => {
  it('born-digital objects are NOT added when the project changed during detection', async () => {
    setPages(1);
    useProjectStore.setState({ current: projectDto(PROJECT_A) });
    extractPositionedTextMock.mockImplementation(async () => {
      // Project switches while detection is in flight (e.g. user opened another project).
      useProjectStore.setState({ current: projectDto(PROJECT_B) });
      return manyItems(); // born-digital
    });
    const { result } = renderHook(() => useOcr());

    await act(async () => {
      await result.current.runPageOcr(fakeEngine(), [0]);
    });

    expect(useObjectsStore.getState().objects).toHaveLength(0);
    expect(consumeMock).not.toHaveBeenCalled(); // zero scanned pages anyway
  });

  it('OCR results are NOT added when the project changed while Tesseract was recognizing', async () => {
    setPages(1);
    useProjectStore.setState({ current: projectDto(PROJECT_A) });
    extractPositionedTextMock.mockResolvedValue([]); // scanned
    consumeMock.mockResolvedValue({ allowed: true, remaining: -1 });
    renderPdfPageToImageDataMock.mockResolvedValue({ img: fakeImg(), widthPt: 612, heightPt: 792 });
    runOcrMock.mockImplementation(async () => {
      // The "fake worker resolves after the project id changes" scenario from the fix review.
      useProjectStore.setState({ current: projectDto(PROJECT_B) });
      return [];
    });
    buildTextObjectsFromOcrMock.mockReturnValue([
      { id: 'ocr-0', type: 'text', page: 0, bounds: { x: 0, y: 0, width: 10, height: 10 }, content: 'x', fontFamily: 'sans', fontSize: 10, bold: false, italic: false, color: '#111111', align: 'left', lineHeight: 1.2, opacity: 1, source: 'ocr', confidence: 0.9 },
    ]);
    const { result } = renderHook(() => useOcr());

    await act(async () => {
      await result.current.runPageOcr(fakeEngine(), [0]);
    });

    expect(useObjectsStore.getState().objects).toHaveLength(0);
  });
});

describe('useOcr — rotation-aware OCR rendering (rotation fix)', () => {
  it('renders a scanned page at its PageRef.rotation and threads the rendered effective rotation + raw (swapped) page dims into buildTextObjectsFromOcr', async () => {
    // A page the user rotated 90° in the organizer (PageRef.rotation), on top of whatever the
    // source PDF's own /Rotate is — renderPdfPageToImageData composes the two and reports the
    // EFFECTIVE rotation actually baked into the bitmap via `rendered.rotation`.
    const pages: PageRef[] = [{ id: 'p0', documentId: DOC_ID, sourcePageIndex: 0, rotation: 90 }];
    useAnnotationsStore.setState({ pages, annotations: [] });
    useProjectStore.setState({ current: projectDto(PROJECT_A) });
    extractPositionedTextMock.mockResolvedValue([]); // scanned
    consumeMock.mockResolvedValue({ allowed: true, remaining: -1 });
    // The effective rotation ended up 90 (swapped bitmap dims vs. the raw 612x792 page).
    renderPdfPageToImageDataMock.mockResolvedValue({ img: fakeImg(), widthPt: 792, heightPt: 612, rotation: 90 });
    runOcrMock.mockResolvedValue([]);
    buildTextObjectsFromOcrMock.mockReturnValue([]);
    const { result } = renderHook(() => useOcr());

    await act(async () => {
      await result.current.runPageOcr(fakeEngine(), [0]);
    });

    expect(renderPdfPageToImageDataMock).toHaveBeenCalledWith(expect.anything(), 0, expect.any(Number), 90);
    expect(buildTextObjectsFromOcrMock).toHaveBeenCalledWith(
      [],
      expect.objectContaining({
        page: 0,
        pageWidthPt: 612, // swapped back to the RAW (unrotated) page width
        pageHeightPt: 792,
        rotation: 90,
      }),
    );
  });
});

describe('useOcr — chunked consume for >500 scanned pages (fix review Important 3)', () => {
  it('1200 scanned pages consume as 500/500/200, all before any engine work', async () => {
    setPages(1200);
    extractPositionedTextMock.mockResolvedValue([]); // every page scanned
    consumeMock.mockResolvedValue({ allowed: true, remaining: -1 });
    renderPdfPageToImageDataMock.mockResolvedValue({ img: fakeImg(), widthPt: 612, heightPt: 792 });
    runOcrMock.mockResolvedValue([]);
    buildTextObjectsFromOcrMock.mockReturnValue([]);
    const { result } = renderHook(() => useOcr());

    await act(async () => {
      await result.current.runPageOcr(
        fakeEngine(),
        Array.from({ length: 1200 }, (_, i) => i),
      );
    });

    expect(consumeMock.mock.calls).toEqual([
      ['ocr', 500],
      ['ocr', 500],
      ['ocr', 200],
    ]);
    // ALL grant chunks are issued before the first engine (rasterize) call.
    const lastConsumeOrder = consumeMock.mock.invocationCallOrder[2];
    const firstRenderOrder = renderPdfPageToImageDataMock.mock.invocationCallOrder[0];
    expect(lastConsumeOrder).toBeLessThan(firstRenderOrder);
    expect(renderPdfPageToImageDataMock).toHaveBeenCalledTimes(1200);
  });

  it('cancel after the first chunk resolves stops the loop before the next chunk is requested (re-review finding 1)', async () => {
    setPages(1200);
    const { result } = renderHook(() => useOcr());
    extractPositionedTextMock.mockResolvedValue([]); // every page scanned
    renderPdfPageToImageDataMock.mockResolvedValue({ img: fakeImg(), widthPt: 612, heightPt: 792 });
    runOcrMock.mockResolvedValue([]);
    buildTextObjectsFromOcrMock.mockReturnValue([]);
    consumeMock.mockImplementation(async () => {
      // The abort lands right after the FIRST chunk's consume call resolves — before the loop
      // gets a chance to issue the second (of three) chunks for 1200 pages.
      if (consumeMock.mock.calls.length === 1) result.current.cancel();
      return { allowed: true, remaining: -1 };
    });

    await act(async () => {
      await result.current.runPageOcr(
        fakeEngine(),
        Array.from({ length: 1200 }, (_, i) => i),
      );
    });

    expect(consumeMock.mock.calls.length).toBeLessThan(3);
    expect(consumeMock.mock.calls).toEqual([['ocr', 500]]);
    expect(runOcrMock).not.toHaveBeenCalled();
    expect(useObjectsStore.getState().objects).toHaveLength(0);
    expect(result.current.notice).toContain('500 OCR page credit');
  });
});

describe('useOcr — detection loop aborts promptly (re-review item 3)', () => {
  it('stops issuing extractPositionedText calls once cancelled mid-detection', async () => {
    setPages(50);
    const { result } = renderHook(() => useOcr());
    extractPositionedTextMock.mockImplementation(async () => {
      if (extractPositionedTextMock.mock.calls.length === 1) result.current.cancel();
      return manyItems(); // born-digital, would otherwise proceed with no consume
    });

    await act(async () => {
      await result.current.runPageOcr(
        fakeEngine(),
        Array.from({ length: 50 }, (_, i) => i),
      );
    });

    expect(extractPositionedTextMock.mock.calls.length).toBeLessThan(50);
    expect(consumeMock).not.toHaveBeenCalled();
    expect(useObjectsStore.getState().objects).toHaveLength(0);
  });
});
