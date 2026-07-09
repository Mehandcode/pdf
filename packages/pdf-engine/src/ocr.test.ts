import { describe, expect, it, vi } from 'vitest';
import { TextObjectSchema } from '@pdfsuite/shared';
import { ExportError } from './errors';
import { buildTextObjectsFromOcr, runOcr, type OcrWorkerLike, type TesseractRecognizeResultLike } from './ocr';
import type { OcrWord } from './ocrGeometry';

function fakeResult(words: TesseractRecognizeResultLike['data']['words']): TesseractRecognizeResultLike {
  return { data: { words } };
}

function fakeWorker(result: TesseractRecognizeResultLike): OcrWorkerLike & { terminate: ReturnType<typeof vi.fn> } {
  const terminate = vi.fn(async () => {});
  return {
    recognize: async () => result,
    terminate,
  };
}

describe('runOcr', () => {
  it('maps tesseract word results (text/confidence/bbox) into OcrWord[]', async () => {
    const worker = fakeWorker(
      fakeResult([
        { text: 'Hello', confidence: 91.5, bbox: { x0: 0, y0: 0, x1: 40, y1: 20 } },
        { text: 'World', confidence: 88, bbox: { x0: 45, y0: 0, x1: 90, y1: 20 } },
      ]),
    );
    const words = await runOcr(
      { width: 100, height: 100, data: new Uint8ClampedArray(100 * 100 * 4) },
      { createWorker: async () => worker },
    );
    expect(words).toEqual<OcrWord[]>([
      { text: 'Hello', confidence: 91.5, bbox: { x0: 0, y0: 0, x1: 40, y1: 20 } },
      { text: 'World', confidence: 88, bbox: { x0: 45, y0: 0, x1: 90, y1: 20 } },
    ]);
  });

  it('always terminates the worker on successful completion', async () => {
    const worker = fakeWorker(fakeResult([]));
    await runOcr({ width: 1, height: 1, data: new Uint8ClampedArray(4) }, { createWorker: async () => worker });
    expect(worker.terminate).toHaveBeenCalledTimes(1);
  });

  it('terminates the worker even when recognize() throws', async () => {
    const terminate = vi.fn(async () => {});
    const worker: OcrWorkerLike = {
      recognize: async () => {
        throw new Error('ocr blew up');
      },
      terminate,
    };
    await expect(
      runOcr({ width: 1, height: 1, data: new Uint8ClampedArray(4) }, { createWorker: async () => worker }),
    ).rejects.toThrow('ocr blew up');
    expect(terminate).toHaveBeenCalledTimes(1);
  });

  it('reports pipeline progress around the recognize call', async () => {
    const worker = fakeWorker(fakeResult([]));
    const onProgress = vi.fn();
    await runOcr(
      { width: 1, height: 1, data: new Uint8ClampedArray(4) },
      { createWorker: async () => worker, onProgress },
    );
    expect(onProgress).toHaveBeenCalledWith({ done: 0, total: 1 });
    expect(onProgress).toHaveBeenCalledWith({ done: 1, total: 1 });
    expect(onProgress.mock.invocationCallOrder[0]).toBeLessThan(onProgress.mock.invocationCallOrder[1]);
  });

  it('rejects immediately without creating a worker if already aborted', async () => {
    const createWorker = vi.fn();
    const controller = new AbortController();
    controller.abort();
    await expect(
      runOcr(
        { width: 1, height: 1, data: new Uint8ClampedArray(4) },
        { createWorker, signal: controller.signal },
      ),
    ).rejects.toThrow(ExportError);
    expect(createWorker).not.toHaveBeenCalled();
  });

  it('terminates the worker and rejects with CANCELLED when aborted mid-recognize', async () => {
    const terminate = vi.fn(async () => {});
    let resolveRecognize!: (r: TesseractRecognizeResultLike) => void;
    const recognizePromise = new Promise<TesseractRecognizeResultLike>((resolve) => {
      resolveRecognize = resolve;
    });
    const worker: OcrWorkerLike = {
      recognize: async () => recognizePromise,
      terminate,
    };
    const controller = new AbortController();

    const runPromise = runOcr(
      { width: 1, height: 1, data: new Uint8ClampedArray(4) },
      { createWorker: async () => worker, signal: controller.signal },
    );

    // Give runOcr a tick to create the worker and enter recognize() before aborting.
    await Promise.resolve();
    await Promise.resolve();
    controller.abort();
    expect(terminate).toHaveBeenCalledTimes(1);

    // recognize() eventually resolves after the abort — runOcr must still surface CANCELLED.
    resolveRecognize(fakeResult([]));
    await expect(runPromise).rejects.toMatchObject({ code: 'CANCELLED' });
  });

  it('returns [] for an empty word list', async () => {
    const worker = fakeWorker(fakeResult([]));
    const words = await runOcr({ width: 1, height: 1, data: new Uint8ClampedArray(4) }, { createWorker: async () => worker });
    expect(words).toEqual([]);
  });
});

describe('buildTextObjectsFromOcr', () => {
  const words: OcrWord[] = [
    { text: 'Hello', confidence: 92, bbox: { x0: 0, y0: 100, x1: 50, y1: 120 } },
    { text: 'World', confidence: 60, bbox: { x0: 60, y0: 100, x1: 110, y1: 120 } },
  ];

  it('produces valid TextObjectSchema objects with source "ocr" and normalized confidence', () => {
    const objects = buildTextObjectsFromOcr(words, { page: 2, renderScale: 1, pageHeightPt: 792 });
    expect(objects).toHaveLength(1);
    const parsed = TextObjectSchema.parse(objects[0]);
    expect(parsed.type).toBe('text');
    expect(parsed.page).toBe(2);
    expect(parsed.source).toBe('ocr');
    expect(parsed.content).toBe('Hello World');
    expect(parsed.fontFamily).toBe('sans');
    expect(parsed.color).toBe('#111111');
    // min(92,60)=60 -> normalized to 0.6
    expect(parsed.confidence).toBeCloseTo(0.6, 6);
  });

  it('generates a distinct uuid per line', () => {
    const twoLineWords: OcrWord[] = [
      ...words,
      { text: 'Second', confidence: 80, bbox: { x0: 0, y0: 200, x1: 50, y1: 220 } },
      { text: 'line', confidence: 80, bbox: { x0: 55, y0: 200, x1: 90, y1: 220 } },
    ];
    const objects = buildTextObjectsFromOcr(twoLineWords, { page: 0, renderScale: 1, pageHeightPt: 792 });
    expect(objects).toHaveLength(2);
    expect(objects[0].id).not.toBe(objects[1].id);
    for (const o of objects) TextObjectSchema.parse(o);
  });

  it('returns [] for an empty word list', () => {
    expect(buildTextObjectsFromOcr([], { page: 0, renderScale: 1, pageHeightPt: 792 })).toEqual([]);
  });
});
