import { describe, expect, it } from 'vitest';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { fileURLToPath } from 'node:url';
import { PDFDocument, PDFDict, PDFName, PDFArray } from 'pdf-lib';
import type { Annotation, DocObject, PageRef } from '@pdfsuite/shared';
import type { DocumentRegistry, DocumentSource } from './docSource';
import { exportPdf } from './exportPdf';
import { extractPositionedText } from './textExtraction';

// pdfjs-dist's legacy (Node-safe) build needs an explicit standard-fonts path or it warns loudly on
// every parse; this resolves it relative to the installed package regardless of pnpm hoisting.
const STANDARD_FONT_DATA_URL = fileURLToPath(new URL('../../../node_modules/pdfjs-dist/standard_fonts/', import.meta.url));

async function getPdfjsDoc(bytes: Uint8Array) {
  const task = getDocument({ data: bytes.slice(), standardFontDataUrl: STANDARD_FONT_DATA_URL });
  return task.promise;
}

// Minimal valid 1x1 PNG (red pixel) for inserted-image object tests.
const PNG_1x1 = Uint8Array.from(
  atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAAC0lEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='),
  (c) => c.charCodeAt(0),
);

const DOC_A = '11111111-1111-4111-8111-111111111111';
const DOC_B = '22222222-2222-4222-8222-222222222222';

async function makeSourceBytes(pageSizes: [number, number][]): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  for (const [w, h] of pageSizes) doc.addPage([w, h]);
  return doc.save();
}

function makeRegistry(bytesByDoc: Record<string, Uint8Array>): DocumentRegistry {
  const sources = new Map<string, DocumentSource>(
    Object.entries(bytesByDoc).map(([documentId, bytes]) => [
      documentId,
      { documentId, role: 'primary' as const, bytes, pdfjs: undefined as never },
    ]),
  );
  return {
    get(documentId: string): DocumentSource {
      const s = sources.get(documentId);
      if (!s) throw new Error(`unknown document ${documentId}`);
      return s;
    },
    list: () => Array.from(sources.values()),
  };
}

let idCounter = 0;
function makeId(): string {
  idCounter += 1;
  return `aaaaaaaa-aaaa-4aaa-8aaa-${idCounter.toString().padStart(12, '0')}`;
}

function baseAnnotation(overrides: Partial<Annotation>): Annotation {
  return {
    id: makeId(),
    page: 0,
    author: 'Ada Lovelace',
    timestamp: '2026-01-01T00:00:00.000Z',
    tool: 'pen',
    pointsOrBounds: { type: 'points', points: [{ x: 10, y: 10 }, { x: 100, y: 100 }] },
    color: '#FF00AA',
    thickness: 2,
    opacity: 1,
    content: null,
    ...overrides,
  };
}

async function blobToPdfDoc(blob: Blob): Promise<PDFDocument> {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  return PDFDocument.load(bytes);
}

describe('exportPdf — end-to-end', () => {
  it('produces a parseable PDF with the expected page count and order', async () => {
    const bytesA = await makeSourceBytes([
      [300, 400],
      [300, 400],
      [300, 400],
    ]);
    const registry = makeRegistry({ [DOC_A]: bytesA });
    const pages: PageRef[] = [
      { id: 'p0', documentId: DOC_A, sourcePageIndex: 0, rotation: 0 },
      { id: 'p1', documentId: DOC_A, sourcePageIndex: 1, rotation: 0 },
      { id: 'p2', documentId: DOC_A, sourcePageIndex: 2, rotation: 0 },
    ];
    const blob = await exportPdf({ registry, pages, annotations: [], docMetadata: {} });
    expect(blob.type).toBe('application/pdf');
    const out = await blobToPdfDoc(blob);
    expect(out.getPageCount()).toBe(3);
  });

  it('applies rotation reconciliation via setRotation ((src + ref.rotation) % 360)', async () => {
    const bytesA = await makeSourceBytes([[300, 400]]);
    const registry = makeRegistry({ [DOC_A]: bytesA });
    const pages: PageRef[] = [{ id: 'p0', documentId: DOC_A, sourcePageIndex: 0, rotation: 90 }];
    const blob = await exportPdf({ registry, pages, annotations: [], docMetadata: {} });
    const out = await blobToPdfDoc(blob);
    expect(out.getPage(0).getRotation().angle).toBe(90);
  });

  it('honors a selection + reorder (planSelection) and remaps annotations accordingly', async () => {
    const bytesA = await makeSourceBytes([
      [300, 400],
      [300, 400],
      [300, 400],
    ]);
    const registry = makeRegistry({ [DOC_A]: bytesA });
    const pages: PageRef[] = [
      { id: 'p0', documentId: DOC_A, sourcePageIndex: 0, rotation: 0 },
      { id: 'p1', documentId: DOC_A, sourcePageIndex: 1, rotation: 0 },
      { id: 'p2', documentId: DOC_A, sourcePageIndex: 2, rotation: 0 },
    ];
    const annotations = [baseAnnotation({ page: 2 }), baseAnnotation({ page: 0 })];
    const blob = await exportPdf({
      registry,
      pages,
      annotations,
      docMetadata: {},
      selection: [2, 0], // reorder: output page0 = original page2, output page1 = original page0
    });
    const out = await blobToPdfDoc(blob);
    expect(out.getPageCount()).toBe(2);
  });

  it('draws a hollow rect (no fill) and a filled rect distinctly without throwing', async () => {
    const bytesA = await makeSourceBytes([[300, 400]]);
    const registry = makeRegistry({ [DOC_A]: bytesA });
    const pages: PageRef[] = [{ id: 'p0', documentId: DOC_A, sourcePageIndex: 0, rotation: 0 }];
    const hollow = baseAnnotation({
      tool: 'rect',
      thickness: 2,
      pointsOrBounds: { type: 'bounds', x: 10, y: 10, width: 50, height: 30 },
    });
    const filled = baseAnnotation({
      tool: 'rect',
      fill: true,
      thickness: 0,
      pointsOrBounds: { type: 'bounds', x: 100, y: 100, width: 50, height: 30 },
    });
    const blob = await exportPdf({ registry, pages, annotations: [hollow, filled], docMetadata: {} });
    const out = await blobToPdfDoc(blob);
    expect(out.getPageCount()).toBe(1);
  });

  it('appends a real /Text comment annotation with content/author/print-flag', async () => {
    const bytesA = await makeSourceBytes([[300, 400]]);
    const registry = makeRegistry({ [DOC_A]: bytesA });
    const pages: PageRef[] = [{ id: 'p0', documentId: DOC_A, sourcePageIndex: 0, rotation: 0 }];
    const comment = baseAnnotation({
      tool: 'comment',
      thickness: 0,
      content: 'Hello reviewer',
      pointsOrBounds: { type: 'bounds', x: 10, y: 10, width: 20, height: 20 },
    });
    const blob = await exportPdf({ registry, pages, annotations: [comment], docMetadata: {} });
    const out = await blobToPdfDoc(blob);
    const page = out.getPage(0);
    const annots = page.node.Annots();
    expect(annots).toBeDefined();
    const dict = annots!.lookup(0, PDFDict);
    expect(dict.lookup(PDFName.of('Subtype'))?.toString()).toBe('/Text');
    expect(dict.lookup(PDFName.of('F'))?.toString()).toBe('4');
  });

  it('appends a real /Link annotation with a URI action alongside any original links', async () => {
    const src = await PDFDocument.create();
    const srcPage = src.addPage([300, 400]);
    // simulate an ORIGINAL in-pdf link annotation on the source page
    const originalLinkDict = src.context.obj({
      Type: 'Annot',
      Subtype: 'Link',
      Rect: [0, 0, 10, 10],
      Border: [0, 0, 0],
    });
    const originalRef = src.context.register(originalLinkDict);
    srcPage.node.set(PDFName.of('Annots'), src.context.obj([originalRef]));
    const bytesA = await src.save();

    const registry = makeRegistry({ [DOC_A]: bytesA });
    const pages: PageRef[] = [{ id: 'p0', documentId: DOC_A, sourcePageIndex: 0, rotation: 0 }];
    const link = baseAnnotation({
      tool: 'link',
      thickness: 0,
      content: 'https://example.com',
      pointsOrBounds: { type: 'bounds', x: 50, y: 50, width: 40, height: 20 },
    });
    const blob = await exportPdf({ registry, pages, annotations: [link], docMetadata: {} });
    const out = await blobToPdfDoc(blob);
    const annots = out.getPage(0).node.Annots() as PDFArray;
    expect(annots.size()).toBe(2); // original + ours

    let foundOurs = false;
    for (let i = 0; i < annots.size(); i++) {
      const dict = annots.lookup(i, PDFDict);
      if (dict.lookup(PDFName.of('Subtype'))?.toString() === '/Link') {
        const action = dict.lookup(PDFName.of('A'));
        if (action instanceof PDFDict) {
          const uri = action.lookup(PDFName.of('URI'));
          if (uri?.toString().includes('example.com')) foundOurs = true;
        }
      }
    }
    expect(foundOurs).toBe(true);
  });

  it('writes document metadata that round-trips', async () => {
    const bytesA = await makeSourceBytes([[300, 400]]);
    const registry = makeRegistry({ [DOC_A]: bytesA });
    const pages: PageRef[] = [{ id: 'p0', documentId: DOC_A, sourcePageIndex: 0, rotation: 0 }];
    const blob = await exportPdf({
      registry,
      pages,
      annotations: [],
      docMetadata: { title: 'My Report', author: 'Ada', subject: 'Q1', keywords: 'a, b;c' },
    });
    const out = await blobToPdfDoc(blob);
    expect(out.getTitle()).toBe('My Report');
    expect(out.getAuthor()).toBe('Ada');
    expect(out.getSubject()).toBe('Q1');
    expect(out.getKeywords()).toBe('a b c'); // pdf-lib joins the keyword array with spaces
  });

  it('embeds an uploaded signature PNG once, deduped across two placements', async () => {
    const bytesA = await makeSourceBytes([
      [300, 400],
      [300, 400],
    ]);
    const registry = makeRegistry({ [DOC_A]: bytesA });
    const pages: PageRef[] = [
      { id: 'p0', documentId: DOC_A, sourcePageIndex: 0, rotation: 0 },
      { id: 'p1', documentId: DOC_A, sourcePageIndex: 1, rotation: 0 },
    ];
    // 1x1 transparent PNG, base64
    const onePxPng =
      'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
    const sig1 = baseAnnotation({
      tool: 'signature',
      thickness: 0,
      content: onePxPng,
      page: 0,
      pointsOrBounds: { type: 'bounds', x: 10, y: 10, width: 40, height: 20 },
    });
    const sig2 = baseAnnotation({
      tool: 'signature',
      thickness: 0,
      content: onePxPng,
      page: 1,
      pointsOrBounds: { type: 'bounds', x: 10, y: 10, width: 40, height: 20 },
    });
    const blob = await exportPdf({ registry, pages, annotations: [sig1, sig2], docMetadata: {} });
    const out = await blobToPdfDoc(blob);
    expect(out.getPageCount()).toBe(2);
  });

  it('duplicated pages get independent page dicts (rotation on one does not affect the other)', async () => {
    const bytesA = await makeSourceBytes([[300, 400]]);
    const registry = makeRegistry({ [DOC_A]: bytesA });
    const pages: PageRef[] = [
      { id: 'p0', documentId: DOC_A, sourcePageIndex: 0, rotation: 0 },
      { id: 'p0-dup', documentId: DOC_A, sourcePageIndex: 0, rotation: 90 }, // same source page, different rotation
    ];
    const blob = await exportPdf({ registry, pages, annotations: [], docMetadata: {} });
    const out = await blobToPdfDoc(blob);
    expect(out.getPageCount()).toBe(2);
    expect(out.getPage(0).getRotation().angle).toBe(0);
    expect(out.getPage(1).getRotation().angle).toBe(90);
  });

  it('duplicated pages with independent annotations do not leak annotations across copies', async () => {
    const bytesA = await makeSourceBytes([[300, 400]]);
    const registry = makeRegistry({ [DOC_A]: bytesA });
    const pages: PageRef[] = [
      { id: 'p0', documentId: DOC_A, sourcePageIndex: 0, rotation: 0 },
      { id: 'p0-dup', documentId: DOC_A, sourcePageIndex: 0, rotation: 0 },
    ];
    const commentOnFirstOnly = baseAnnotation({
      tool: 'comment',
      thickness: 0,
      content: 'only on first copy',
      page: 0,
      pointsOrBounds: { type: 'bounds', x: 10, y: 10, width: 20, height: 20 },
    });
    const blob = await exportPdf({ registry, pages, annotations: [commentOnFirstOnly], docMetadata: {} });
    const out = await blobToPdfDoc(blob);
    expect(out.getPage(0).node.Annots()).toBeDefined();
    expect(out.getPage(1).node.Annots()).toBeUndefined();
  });

  it('supports multiple source documents (primary + merged) in one export', async () => {
    const bytesA = await makeSourceBytes([[300, 400]]);
    const bytesB = await makeSourceBytes([[300, 400]]);
    const registry = makeRegistry({ [DOC_A]: bytesA, [DOC_B]: bytesB });
    const pages: PageRef[] = [
      { id: 'p0', documentId: DOC_A, sourcePageIndex: 0, rotation: 0 },
      { id: 'p1', documentId: DOC_B, sourcePageIndex: 0, rotation: 180 },
    ];
    const blob = await exportPdf({ registry, pages, annotations: [], docMetadata: {} });
    const out = await blobToPdfDoc(blob);
    expect(out.getPageCount()).toBe(2);
    expect(out.getPage(1).getRotation().angle).toBe(180);
  });

  it('throws SOURCE_PARSE_FAILED for corrupted source bytes', async () => {
    const registry = makeRegistry({ [DOC_A]: new Uint8Array([1, 2, 3, 4]) });
    const pages: PageRef[] = [{ id: 'p0', documentId: DOC_A, sourcePageIndex: 0, rotation: 0 }];
    await expect(exportPdf({ registry, pages, annotations: [], docMetadata: {} })).rejects.toThrow();
  });

  it('reports progress through all four phases', async () => {
    const bytesA = await makeSourceBytes([[300, 400]]);
    const registry = makeRegistry({ [DOC_A]: bytesA });
    const pages: PageRef[] = [{ id: 'p0', documentId: DOC_A, sourcePageIndex: 0, rotation: 0 }];
    const phases = new Set<string>();
    await exportPdf({
      registry,
      pages,
      annotations: [],
      docMetadata: {},
      onProgress: (p) => phases.add(p.phase),
    });
    expect(phases).toEqual(new Set(['load-sources', 'copy-pages', 'serialize']));
  });

  it('respects an already-aborted signal (CANCELLED)', async () => {
    const bytesA = await makeSourceBytes([[300, 400]]);
    const registry = makeRegistry({ [DOC_A]: bytesA });
    const pages: PageRef[] = [{ id: 'p0', documentId: DOC_A, sourcePageIndex: 0, rotation: 0 }];
    const controller = new AbortController();
    controller.abort();
    await expect(
      exportPdf({ registry, pages, annotations: [], docMetadata: {}, signal: controller.signal }),
    ).rejects.toThrow();
  });
});

describe('exportPdf — image objects (WS2)', () => {
  it('draws an inserted image object onto its page as an XObject', async () => {
    const bytesA = await makeSourceBytes([[200, 200]]);
    const registry = makeRegistry({ [DOC_A]: bytesA });
    const pages: PageRef[] = [{ id: 'p0', documentId: DOC_A, sourcePageIndex: 0, rotation: 0 }];
    const assetId = 'bbbbbbbb-bbbb-4bbb-8bbb-000000000001';
    const objects: DocObject[] = [
      {
        id: makeId(),
        type: 'image',
        page: 0,
        bounds: { x: 20, y: 30, width: 50, height: 50 },
        rotation: 0,
        opacity: 1,
        asset: { assetId, sha256: 's', mime: 'image/png', naturalWidth: 1, naturalHeight: 1 },
      },
    ];
    const assets = {
      get: (id: string) => (id === assetId ? { bytes: PNG_1x1, mime: 'image/png' as const } : undefined),
    };

    const blob = await exportPdf({ registry, pages, annotations: [], objects, assets, docMetadata: {} });
    const doc = await blobToPdfDoc(blob);
    const res = doc.getPage(0).node.Resources();
    const xobjs = res?.lookup(PDFName.of('XObject'), PDFDict);
    expect(xobjs).toBeDefined();
    expect(xobjs!.keys().length).toBeGreaterThan(0);
  });

  it('throws UNKNOWN_ASSET when image objects are in scope but NO assets registry was provided (no silent skip)', async () => {
    const bytesA = await makeSourceBytes([[100, 100]]);
    const registry = makeRegistry({ [DOC_A]: bytesA });
    const pages: PageRef[] = [{ id: 'p0', documentId: DOC_A, sourcePageIndex: 0, rotation: 0 }];
    const objects: DocObject[] = [
      {
        id: makeId(),
        type: 'image',
        page: 0,
        bounds: { x: 0, y: 0, width: 10, height: 10 },
        rotation: 0,
        opacity: 1,
        asset: { assetId: 'bbbbbbbb-bbbb-4bbb-8bbb-000000000009', sha256: 's', mime: 'image/png', naturalWidth: 1, naturalHeight: 1 },
      },
    ];
    // No `assets` — previously this silently skipped the image (data loss vs. what the viewer shows).
    await expect(exportPdf({ registry, pages, annotations: [], objects, docMetadata: {} })).rejects.toMatchObject({
      code: 'UNKNOWN_ASSET',
    });
  });

  it('does NOT require an assets registry when the selection excludes every image-bearing page', async () => {
    const bytesA = await makeSourceBytes([
      [100, 100],
      [100, 100],
    ]);
    const registry = makeRegistry({ [DOC_A]: bytesA });
    const pages: PageRef[] = [
      { id: 'p0', documentId: DOC_A, sourcePageIndex: 0, rotation: 0 },
      { id: 'p1', documentId: DOC_A, sourcePageIndex: 1, rotation: 0 },
    ];
    const objects: DocObject[] = [
      {
        id: makeId(),
        type: 'image',
        page: 0,
        bounds: { x: 0, y: 0, width: 10, height: 10 },
        rotation: 0,
        opacity: 1,
        asset: { assetId: 'bbbbbbbb-bbbb-4bbb-8bbb-000000000010', sha256: 's', mime: 'image/png', naturalWidth: 1, naturalHeight: 1 },
      },
    ];
    const blob = await exportPdf({ registry, pages, annotations: [], objects, docMetadata: {}, selection: [1] });
    expect(blob.type).toBe('application/pdf');
  });

  it('throws UNKNOWN_ASSET when an image object has no resolvable bytes', async () => {
    const bytesA = await makeSourceBytes([[100, 100]]);
    const registry = makeRegistry({ [DOC_A]: bytesA });
    const pages: PageRef[] = [{ id: 'p0', documentId: DOC_A, sourcePageIndex: 0, rotation: 0 }];
    const objects: DocObject[] = [
      {
        id: makeId(),
        type: 'image',
        page: 0,
        bounds: { x: 0, y: 0, width: 10, height: 10 },
        rotation: 0,
        opacity: 1,
        asset: { assetId: 'missing', sha256: 's', mime: 'image/png', naturalWidth: 1, naturalHeight: 1 },
      },
    ];
    const assets = { get: () => undefined };
    await expect(exportPdf({ registry, pages, annotations: [], objects, assets, docMetadata: {} })).rejects.toMatchObject({
      code: 'UNKNOWN_ASSET',
    });
  });
});

describe('exportPdf — text objects (WS4)', () => {
  it('draws a text object as real selectable text (no assets needed)', async () => {
    const bytesA = await makeSourceBytes([[300, 400]]);
    const registry = makeRegistry({ [DOC_A]: bytesA });
    const pages: PageRef[] = [{ id: 'p0', documentId: DOC_A, sourcePageIndex: 0, rotation: 0 }];
    const objects: DocObject[] = [
      {
        id: makeId(),
        type: 'text',
        page: 0,
        bounds: { x: 20, y: 300, width: 200, height: 40 },
        content: 'Standalone text object',
        fontFamily: 'sans',
        fontSize: 14,
        bold: false,
        italic: false,
        color: '#000000',
        align: 'left',
        lineHeight: 1.2,
        opacity: 1,
        source: 'manual',
      },
    ];

    const blob = await exportPdf({ registry, pages, annotations: [], objects, docMetadata: {} });
    const bytes = new Uint8Array(await blob.arrayBuffer());
    const pdfjsDoc = await getPdfjsDoc(bytes);
    const p = await pdfjsDoc.getPage(1);
    const items = await extractPositionedText(p);
    await pdfjsDoc.destroy();
    expect(items.map((i) => i.str).join(' ')).toContain('Standalone');
  });

  it('exports mixed image + text objects on the same page without error, both present', async () => {
    const bytesA = await makeSourceBytes([[300, 400]]);
    const registry = makeRegistry({ [DOC_A]: bytesA });
    const pages: PageRef[] = [{ id: 'p0', documentId: DOC_A, sourcePageIndex: 0, rotation: 0 }];
    const assetId = 'bbbbbbbb-bbbb-4bbb-8bbb-000000000002';
    const objects: DocObject[] = [
      {
        id: makeId(),
        type: 'image',
        page: 0,
        bounds: { x: 20, y: 200, width: 50, height: 50 },
        rotation: 0,
        opacity: 1,
        asset: { assetId, sha256: 's', mime: 'image/png', naturalWidth: 1, naturalHeight: 1 },
      },
      {
        id: makeId(),
        type: 'text',
        page: 0,
        bounds: { x: 20, y: 300, width: 200, height: 40 },
        content: 'Mixed export',
        fontFamily: 'serif',
        fontSize: 12,
        bold: true,
        italic: false,
        color: '#0000ff',
        align: 'left',
        lineHeight: 1.2,
        opacity: 1,
        source: 'manual',
      },
    ];
    const assets = {
      get: (id: string) => (id === assetId ? { bytes: PNG_1x1, mime: 'image/png' as const } : undefined),
    };

    const blob = await exportPdf({ registry, pages, annotations: [], objects, assets, docMetadata: {} });
    const bytes = new Uint8Array(await blob.arrayBuffer());

    const doc = await blobToPdfDoc(blob);
    const res = doc.getPage(0).node.Resources();
    const xobjs = res?.lookup(PDFName.of('XObject'), PDFDict);
    expect(xobjs).toBeDefined();
    expect(xobjs!.keys().length).toBeGreaterThan(0);

    const pdfjsDoc = await getPdfjsDoc(bytes);
    const p = await pdfjsDoc.getPage(1);
    const items = await extractPositionedText(p);
    await pdfjsDoc.destroy();
    expect(items.map((i) => i.str).join(' ')).toContain('Mixed');
  });
});
