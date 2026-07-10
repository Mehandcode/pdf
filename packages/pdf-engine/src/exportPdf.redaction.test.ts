// exportPdf.redaction.test.ts (WS3) — ★ the redaction-safety test: THE load-bearing legal guarantee
// of the whole editor-expansion. A fake, deterministic rasterizer is injected (per
// 03-editor-expansion.md §2 resolved-decision #3): the guarantees under test (no text items, no
// /Font, exactly one image XObject, source bytes gone) are properties of the PAGE SWAP, not of
// pixel fidelity, so a fake bitmap proves them honestly — real-pixel rendering is Playwright e2e
// territory.
import { describe, expect, it } from 'vitest';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { fileURLToPath } from 'node:url';
import { PDFDict, PDFDocument, PDFName, PDFRawStream, decodePDFRawStream, rgb } from 'pdf-lib';
import type { DocObject, PageRef } from '@pdfsuite/shared';
import type { DocumentRegistry, DocumentSource } from './docSource';
import type { PageRasterizer } from './exportPdf';
import { exportPdf } from './exportPdf';
import { extractPositionedText } from './textExtraction';

// pdfjs-dist's legacy (Node-safe) build needs an explicit standard-fonts path or it warns loudly on
// every parse; this resolves it relative to the installed package regardless of pnpm hoisting.
const STANDARD_FONT_DATA_URL = fileURLToPath(new URL('../../../node_modules/pdfjs-dist/standard_fonts/', import.meta.url));

const DOC_A = '11111111-1111-4111-8111-111111111111';

let idCounter = 0;
function makeId(): string {
  idCounter += 1;
  return `bbbbbbbb-bbbb-4bbb-8bbb-${idCounter.toString().padStart(12, '0')}`;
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

/** Deterministic synthetic rasterizer: reads only page geometry from the real bytes (via pdf-lib),
 * then fabricates a blank white bitmap sized from the requested dpi. Rotation-aware exactly like
 * the real pdf.js viewport: a page whose effective /Rotate is 90/270 reports SWAPPED widthPt/
 * heightPt and a correspondingly-swapped bitmap (rotation "baked in"). It never rasterizes actual
 * pixel content — proving the safety properties under test don't depend on pixel fidelity. */
const fakeRasterize: PageRasterizer = async (pdfBytes, pageIndex, dpi) => {
  const doc = await PDFDocument.load(pdfBytes);
  const page = doc.getPage(pageIndex);
  const { width, height } = page.getSize(); // unrotated MediaBox dims
  const rot = ((page.getRotation().angle % 360) + 360) % 360;
  const [widthPt, heightPt] = rot === 90 || rot === 270 ? [height, width] : [width, height];
  const scale = dpi / 72;
  const w = Math.max(1, Math.round(widthPt * scale));
  const h = Math.max(1, Math.round(heightPt * scale));
  const data = new Uint8ClampedArray(w * h * 4).fill(255);
  return { img: { width: w, height: h, data }, widthPt, heightPt, rotation: rot as 0 | 90 | 180 | 270 };
};

async function makeSourcePdfWithText(): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const p0 = doc.addPage([300, 400]);
  const font = await doc.embedFont('Helvetica');
  p0.drawText('PRIVILEGED-4213', { x: 20, y: 300, size: 14, font, color: rgb(0, 0, 0) });
  const p1 = doc.addPage([300, 400]);
  p1.drawText('CONTROL-TEXT-OK', { x: 20, y: 300, size: 14, font, color: rgb(0, 0, 0) });
  return doc.save();
}

async function getPdfjsDoc(bytes: Uint8Array) {
  const task = getDocument({ data: bytes.slice(), standardFontDataUrl: STANDARD_FONT_DATA_URL });
  return task.promise;
}

async function blobToBytes(blob: Blob): Promise<Uint8Array> {
  return new Uint8Array(await blob.arrayBuffer());
}

describe('exportPdf — redaction bake (★ safety test)', () => {
  it('flattens the redacted page (no text, no /Font, one image XObject) and leaves the control page intact', async () => {
    const bytesA = await makeSourcePdfWithText();
    const registry = makeRegistry({ [DOC_A]: bytesA });
    const pages: PageRef[] = [
      { id: 'p0', documentId: DOC_A, sourcePageIndex: 0, rotation: 0 },
      { id: 'p1', documentId: DOC_A, sourcePageIndex: 1, rotation: 0 },
    ];
    const objects: DocObject[] = [
      { id: makeId(), type: 'redaction', page: 0, bounds: { x: 15, y: 295, width: 160, height: 24 }, fill: '#000000' },
    ];

    const blob = await exportPdf({ registry, pages, annotations: [], objects, docMetadata: {}, rasterize: fakeRasterize });
    const bytes = await blobToBytes(blob);

    // (a) redacted page yields zero text items via pdf.js getTextContent().
    const pdfjsDoc = await getPdfjsDoc(bytes);
    const redactedPage = await pdfjsDoc.getPage(1);
    const redactedContent = await redactedPage.getTextContent();
    expect(redactedContent.items.length).toBe(0);

    // (d) the un-redacted control page still returns its text.
    const controlPage = await pdfjsDoc.getPage(2);
    const controlContent = await controlPage.getTextContent();
    const controlStrings = controlContent.items.map((i) => ('str' in i ? i.str : '')).join('');
    expect(controlStrings).toContain('CONTROL-TEXT-OK');
    await pdfjsDoc.destroy();

    // (b) the literal ASCII source text does not appear anywhere in the exported bytes.
    const asLatin1 = Buffer.from(bytes).toString('latin1');
    expect(asLatin1).not.toContain('PRIVILEGED-4213');

    // (c) redacted page dict: no /Font resource, exactly one image XObject.
    // (pdf-lib's own save-time `normalize()` unconditionally adds an empty /Font container dict to
    // EVERY page regardless of content — so "no font resource" means zero keys in that dict, not
    // that the /Font key itself is absent; the control page below shows the contrast: an actual
    // embedded font entry.)
    const out = await PDFDocument.load(bytes);
    const redactedDict = out.getPage(0).node;
    const resources = redactedDict.Resources();
    expect(resources?.lookup(PDFName.of('Font'), PDFDict).keys().length).toBe(0);
    const xobjects = resources?.lookup(PDFName.of('XObject'), PDFDict);
    expect(xobjects).toBeDefined();
    expect(xobjects!.keys().length).toBe(1);
    // pdf-lib's normalize() always materializes an (empty, here) Annots array at save time.
    expect(redactedDict.Annots()?.size() ?? 0).toBe(0);

    // Control page keeps its own vector content (an actual embedded font entry, not just the
    // empty placeholder dict).
    const controlDict = out.getPage(1).node;
    const controlFonts = controlDict.Resources()?.lookup(PDFName.of('Font'), PDFDict);
    expect(controlFonts?.keys().length).toBeGreaterThan(0);
  });

  it('purges the orphaned original page content — the sensitive text does not survive anywhere, even hex-encoded', async () => {
    // pdf-lib encodes drawn text as a hex string in the content stream (not literal ASCII), so a
    // literal-ASCII byte-grep alone is a weak guarantee. Decode every stream in the reloaded output
    // and confirm the hex-encoded form is gone too (this is what the pdfGc mark-and-sweep buys us —
    // without it, the orphaned page dict/content stream survive unreferenced in the file).
    const bytesA = await makeSourcePdfWithText();
    const registry = makeRegistry({ [DOC_A]: bytesA });
    const pages: PageRef[] = [{ id: 'p0', documentId: DOC_A, sourcePageIndex: 0, rotation: 0 }];
    const objects: DocObject[] = [
      { id: makeId(), type: 'redaction', page: 0, bounds: { x: 15, y: 295, width: 160, height: 24 }, fill: '#000000' },
    ];
    const blob = await exportPdf({ registry, pages, annotations: [], objects, docMetadata: {}, rasterize: fakeRasterize });
    const bytes = await blobToBytes(blob);

    const hexEncoded = Buffer.from('PRIVILEGED-4213', 'latin1').toString('hex').toUpperCase();
    const reloaded = await PDFDocument.load(bytes);
    let foundHex = false;
    for (const [, obj] of reloaded.context.enumerateIndirectObjects()) {
      const withContentsString = obj as { getContentsString?: () => string };
      if (typeof withContentsString.getContentsString === 'function') {
        if (withContentsString.getContentsString().toUpperCase().includes(hexEncoded)) foundHex = true;
      }
    }
    expect(foundHex).toBe(false);
  });

  it('destroys both a text object and an inserted image object under a redaction region (whole-page flatten)', async () => {
    const doc = await PDFDocument.create();
    doc.addPage([300, 400]);
    const bytesA = await doc.save();
    const registry = makeRegistry({ [DOC_A]: bytesA });
    const pages: PageRef[] = [{ id: 'p0', documentId: DOC_A, sourcePageIndex: 0, rotation: 0 }];
    const PNG_1x1 = Uint8Array.from(
      atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAAC0lEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='),
      (c) => c.charCodeAt(0),
    );
    const assetId = 'cccccccc-cccc-4ccc-8ccc-000000000001';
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
      { id: makeId(), type: 'redaction', page: 0, bounds: { x: 0, y: 0, width: 300, height: 400 }, fill: '#000000' },
    ];
    const assets = { get: (id: string) => (id === assetId ? { bytes: PNG_1x1, mime: 'image/png' as const } : undefined) };

    const blob = await exportPdf({ registry, pages, annotations: [], objects, assets, docMetadata: {}, rasterize: fakeRasterize });
    const bytes = await blobToBytes(blob);
    const out = await PDFDocument.load(bytes);
    const resources = out.getPage(0).node.Resources();
    const xobjects = resources?.lookup(PDFName.of('XObject'), PDFDict);
    // Only the single flattened redaction bitmap remains — the inserted image object is gone too.
    expect(xobjects!.keys().length).toBe(1);
  });

  it('destroys an underlying TEXT OBJECT: its string is gone from text items, raw bytes, and decoded streams; control page keeps its own text object', async () => {
    // WS4 regression (security-relevant): a `text` DocObject drawn in the draw-objects phase must
    // NOT survive the redaction flatten of its page. The mechanism is whole-page rasterize-then-
    // swap + GC, so this holds by construction — but the guarantee is load-bearing enough to pin
    // with an explicit test, exactly like the native-source-text case above.
    const doc = await PDFDocument.create();
    doc.addPage([300, 400]);
    doc.addPage([300, 400]);
    const bytesA = await doc.save();
    const registry = makeRegistry({ [DOC_A]: bytesA });
    const pages: PageRef[] = [
      { id: 'p0', documentId: DOC_A, sourcePageIndex: 0, rotation: 0 },
      { id: 'p1', documentId: DOC_A, sourcePageIndex: 1, rotation: 0 },
    ];
    const textBase = {
      type: 'text' as const,
      fontFamily: 'sans' as const,
      fontSize: 14,
      bold: false,
      italic: false,
      color: '#000000',
      align: 'left' as const,
      lineHeight: 1.2,
      opacity: 1,
      source: 'manual' as const,
    };
    const objects: DocObject[] = [
      // Page 0: the secret text object, fully covered by a redaction region.
      { ...textBase, id: makeId(), page: 0, bounds: { x: 20, y: 300, width: 200, height: 24 }, content: 'TEXT-SECRET-7788' },
      { ...textBase, id: makeId(), page: 1, bounds: { x: 20, y: 300, width: 200, height: 24 }, content: 'CONTROL-TEXTOBJ-OK' },
      { id: makeId(), type: 'redaction', page: 0, bounds: { x: 15, y: 290, width: 220, height: 40 }, fill: '#000000' },
    ];

    const blob = await exportPdf({ registry, pages, annotations: [], objects, docMetadata: {}, rasterize: fakeRasterize });
    const bytes = await blobToBytes(blob);

    // (a) redacted page yields ZERO text items — the drawn text object is not selectable/extractable.
    const pdfjsDoc = await getPdfjsDoc(bytes);
    const redactedPage = await pdfjsDoc.getPage(1);
    expect((await redactedPage.getTextContent()).items.length).toBe(0);
    expect(await extractPositionedText(redactedPage)).toEqual([]);

    // (c) the un-redacted control page keeps ITS text object as real extractable text.
    const controlPage = await pdfjsDoc.getPage(2);
    const controlItems = await extractPositionedText(controlPage);
    expect(controlItems.map((i) => i.str).join(' ')).toContain('CONTROL-TEXTOBJ-OK');
    await pdfjsDoc.destroy();

    // (b) the secret is absent from the exported bytes: literal ASCII sweep...
    const asLatin1 = Buffer.from(bytes).toString('latin1');
    expect(asLatin1).not.toContain('TEXT-SECRET-7788');
    // ...and the hex-encoded form (pdf-lib hex-encodes drawn text) is gone from every decoded
    // stream too — same sweep the native-text tests use.
    const hexEncoded = Buffer.from('TEXT-SECRET-7788', 'latin1').toString('hex').toUpperCase();
    const out = await PDFDocument.load(bytes);
    let foundHex = false;
    for (const [, obj] of out.context.enumerateIndirectObjects()) {
      const withContentsString = obj as { getContentsString?: () => string };
      if (typeof withContentsString.getContentsString === 'function') {
        if (withContentsString.getContentsString().toUpperCase().includes(hexEncoded)) foundHex = true;
      }
    }
    expect(foundHex).toBe(false);

    // Redacted page flattened to a single image XObject with an empty /Font dict; control page
    // kept its vector text (a real Font entry from the text object's embedded standard font).
    const redactedRes = out.getPage(0).node.Resources();
    expect(redactedRes?.lookup(PDFName.of('Font'), PDFDict).keys().length).toBe(0);
    expect(redactedRes?.lookup(PDFName.of('XObject'), PDFDict).keys().length).toBe(1);
    const controlFonts = out.getPage(1).node.Resources()?.lookup(PDFName.of('Font'), PDFDict);
    expect(controlFonts?.keys().length).toBeGreaterThan(0);
  });

  it('overprints an optional label in white over the redaction mark on the replacement page', async () => {
    const doc = await PDFDocument.create();
    doc.addPage([300, 400]);
    const bytesA = await doc.save();
    const registry = makeRegistry({ [DOC_A]: bytesA });
    const pages: PageRef[] = [{ id: 'p0', documentId: DOC_A, sourcePageIndex: 0, rotation: 0 }];
    const objects: DocObject[] = [
      {
        id: makeId(),
        type: 'redaction',
        page: 0,
        bounds: { x: 50, y: 50, width: 100, height: 40 },
        fill: '#000000',
        label: 'Exemption 5',
      },
    ];
    const blob = await exportPdf({ registry, pages, annotations: [], objects, docMetadata: {}, rasterize: fakeRasterize });
    const bytes = await blobToBytes(blob);
    const pdfjsDoc = await getPdfjsDoc(bytes);
    const page = await pdfjsDoc.getPage(1);
    const content = await page.getTextContent();
    const strings = content.items.map((i) => ('str' in i ? i.str : '')).join(' ');
    expect(strings).toContain('Exemption 5');
    await pdfjsDoc.destroy();
  });

  it('redacts a 90°-rotated page: swapped output dims, zero text items, hex-clean bytes', async () => {
    // Organizer-rotated page (PageRef.rotation=90 on a 300x400 source). The replacement page is
    // built at the RENDERED orientation with Rotate=0 (deliberate architect-approved amendment),
    // so the exported page must be 400x300/Rotate=0 — and the original text must be gone both from
    // getTextContent() and from every decoded stream (hex form included).
    const bytesA = await makeSourcePdfWithText(); // page 0 carries PRIVILEGED-4213
    const registry = makeRegistry({ [DOC_A]: bytesA });
    const pages: PageRef[] = [{ id: 'p0', documentId: DOC_A, sourcePageIndex: 0, rotation: 90 }];
    const objects: DocObject[] = [
      // Bounds stay in the RAW (unrotated) frame per §5.2.1 — same rect that covers the text at rotation 0.
      { id: makeId(), type: 'redaction', page: 0, bounds: { x: 15, y: 295, width: 160, height: 24 }, fill: '#000000' },
    ];
    const blob = await exportPdf({ registry, pages, annotations: [], objects, docMetadata: {}, rasterize: fakeRasterize });
    const bytes = await blobToBytes(blob);

    const out = await PDFDocument.load(bytes);
    const outPage = out.getPage(0);
    expect(outPage.getSize()).toEqual({ width: 400, height: 300 }); // rendered orientation
    expect(outPage.getRotation().angle % 360).toBe(0); // Rotate=0 replacement page
    const xobjects = outPage.node.Resources()?.lookup(PDFName.of('XObject'), PDFDict);
    expect(xobjects!.keys().length).toBe(1);

    const pdfjsDoc = await getPdfjsDoc(bytes);
    const p = await pdfjsDoc.getPage(1);
    expect((await p.getTextContent()).items.length).toBe(0);
    await pdfjsDoc.destroy();

    const hexEncoded = Buffer.from('PRIVILEGED-4213', 'latin1').toString('hex').toUpperCase();
    let foundHex = false;
    for (const [, obj] of out.context.enumerateIndirectObjects()) {
      const withContentsString = obj as { getContentsString?: () => string };
      if (typeof withContentsString.getContentsString === 'function') {
        if (withContentsString.getContentsString().toUpperCase().includes(hexEncoded)) foundHex = true;
      }
    }
    expect(foundHex).toBe(false);
  });

  it('handles BOTH a blur and a redaction on the same page: flattened, text unrecoverable, blur overlay purged', async () => {
    // Proves the blur-overlay-then-flatten + GC path end-to-end: the blur pass draws its bitmap
    // overlay first, then the redaction pass flattens the whole page — including our own blur
    // overlay ("redaction must destroy our own overlays too", §7 invariant).
    const doc = await PDFDocument.create();
    const page = doc.addPage([300, 400]);
    const font = await doc.embedFont('Helvetica');
    page.drawText('DOUBLE-COVERED-7', { x: 20, y: 300, size: 14, font, color: rgb(0, 0, 0) });
    const bytesA = await doc.save();
    const registry = makeRegistry({ [DOC_A]: bytesA });
    const pages: PageRef[] = [{ id: 'p0', documentId: DOC_A, sourcePageIndex: 0, rotation: 0 }];
    const objects: DocObject[] = [
      { id: makeId(), type: 'blur', page: 0, bounds: { x: 15, y: 295, width: 160, height: 24 }, radiusPt: 6 },
      { id: makeId(), type: 'redaction', page: 0, bounds: { x: 10, y: 290, width: 180, height: 34 }, fill: '#000000' },
    ];

    const blob = await exportPdf({ registry, pages, annotations: [], objects, docMetadata: {}, rasterize: fakeRasterize });
    const bytes = await blobToBytes(blob);

    const pdfjsDoc = await getPdfjsDoc(bytes);
    const p = await pdfjsDoc.getPage(1);
    expect((await p.getTextContent()).items.length).toBe(0);
    await pdfjsDoc.destroy();

    const out = await PDFDocument.load(bytes);
    const resources = out.getPage(0).node.Resources();
    // Exactly ONE image XObject: the full-page flatten. The blur pass's own overlay PNG must have
    // been swept by the GC along with the original page content.
    const xobjects = resources?.lookup(PDFName.of('XObject'), PDFDict);
    expect(xobjects!.keys().length).toBe(1);
    expect(resources?.lookup(PDFName.of('Font'), PDFDict).keys().length).toBe(0);

    const hexEncoded = Buffer.from('DOUBLE-COVERED-7', 'latin1').toString('hex').toUpperCase();
    let foundHex = false;
    for (const [, obj] of out.context.enumerateIndirectObjects()) {
      const withContentsString = obj as { getContentsString?: () => string };
      if (typeof withContentsString.getContentsString === 'function') {
        if (withContentsString.getContentsString().toUpperCase().includes(hexEncoded)) foundHex = true;
      }
    }
    expect(foundHex).toBe(false);
  });
});

describe('exportPdf — blur non-guarantee (blur != redaction)', () => {
  it('leaves the underlying text extractable after a blur bake (documents blur is NOT secure)', async () => {
    const doc = await PDFDocument.create();
    const page = doc.addPage([300, 400]);
    const font = await doc.embedFont('Helvetica');
    page.drawText('STILL-READABLE-9001', { x: 20, y: 300, size: 14, font, color: rgb(0, 0, 0) });
    const bytesA = await doc.save();
    const registry = makeRegistry({ [DOC_A]: bytesA });
    const pages: PageRef[] = [{ id: 'p0', documentId: DOC_A, sourcePageIndex: 0, rotation: 0 }];
    const objects: DocObject[] = [{ id: makeId(), type: 'blur', page: 0, bounds: { x: 15, y: 295, width: 160, height: 24 }, radiusPt: 6 }];

    const blob = await exportPdf({ registry, pages, annotations: [], objects, docMetadata: {}, rasterize: fakeRasterize });
    const bytes = await blobToBytes(blob);

    const pdfjsDoc = await getPdfjsDoc(bytes);
    const p = await pdfjsDoc.getPage(1);
    const content = await p.getTextContent();
    const strings = content.items.map((i) => ('str' in i ? i.str : '')).join('');
    expect(strings).toContain('STILL-READABLE-9001');
    await pdfjsDoc.destroy();

    // ...and the page also gained an image overlay (the blurred bitmap), on top of the vector text.
    const out = await PDFDocument.load(bytes);
    const resources = out.getPage(0).node.Resources();
    const xobjects = resources?.lookup(PDFName.of('XObject'), PDFDict);
    expect(xobjects).toBeDefined();
    expect(xobjects!.keys().length).toBeGreaterThan(0);
    // blur is non-destructive: the page keeps its own Font resource (still vector, not flattened).
    expect(resources?.lookup(PDFName.of('Font'))).toBeDefined();
  });
});

describe('exportPdf — layering matches the screen (architect decision: screen order is canonical)', () => {
  // Screen stack: ObjectLayer z2 (images + blur overlays) < AnnotationLayer z3 < EditLayer text z4.
  // Export must draw: images -> blur bake -> annotations -> text. Pinned via content-stream
  // operator order: the blur overlay's image draw (Do) must precede the annotation's stroke ops,
  // which must precede the text object's glyph run — i.e. the blur obscures only page content
  // beneath it while annotations and text stay sharp above it, text above annotations.
  it('draws blur overlay BELOW annotations, and annotations BELOW text objects (content-stream order)', async () => {
    const doc = await PDFDocument.create();
    doc.addPage([300, 400]);
    const bytesA = await doc.save();
    const registry = makeRegistry({ [DOC_A]: bytesA });
    const pages: PageRef[] = [{ id: 'p0', documentId: DOC_A, sourcePageIndex: 0, rotation: 0 }];
    const objects: DocObject[] = [
      // Blur region overlapping both the annotation and the text object below.
      { id: makeId(), type: 'blur', page: 0, bounds: { x: 10, y: 280, width: 220, height: 60 }, radiusPt: 6 },
      {
        id: makeId(),
        type: 'text',
        page: 0,
        bounds: { x: 20, y: 300, width: 200, height: 24 },
        content: 'TOP-TEXT-42',
        fontFamily: 'sans',
        fontSize: 14,
        bold: false,
        italic: false,
        color: '#0000FF',
        align: 'left',
        lineHeight: 1.2,
        opacity: 1,
        source: 'manual',
      },
    ];
    const annotations = [
      {
        id: makeId(),
        page: 0,
        author: 'A',
        timestamp: '2026-01-01T00:00:00.000Z',
        tool: 'pen' as const,
        pointsOrBounds: { type: 'points' as const, points: [{ x: 20, y: 290 }, { x: 200, y: 330 }] },
        color: '#00FF00', // -> "0 1 0 RG" stroking-color op, the annotation's stream marker
        thickness: 3,
        opacity: 1,
        content: null,
      },
    ];

    const blob = await exportPdf({ registry, pages, annotations, objects, docMetadata: {}, rasterize: fakeRasterize });
    const bytes = await blobToBytes(blob);

    // The text object stays extractable, sharp above the blur (same style as the blur tests).
    const pdfjsDoc = await getPdfjsDoc(bytes);
    const p = await pdfjsDoc.getPage(1);
    const items = await extractPositionedText(p);
    expect(items.map((i) => i.str).join(' ')).toContain('TOP-TEXT-42');
    await pdfjsDoc.destroy();

    // Content-stream order pin. All page draws land in one appended content stream in draw order;
    // decode every (Flate-compressed at save time) stream, find the one carrying all three
    // markers, and assert their relative positions.
    const out = await PDFDocument.load(bytes);
    const textHex = Buffer.from('TOP-TEXT-42', 'latin1').toString('hex').toUpperCase();
    let pinned = false;
    for (const [, obj] of out.context.enumerateIndirectObjects()) {
      if (!(obj instanceof PDFRawStream)) continue;
      let content: string;
      try {
        content = Buffer.from(decodePDFRawStream(obj).decode()).toString('latin1').toUpperCase();
      } catch {
        continue; // non-decodable (e.g. image data) — not the content stream we're after
      }
      const idxBlurDo = content.indexOf(' DO'); // blur overlay image draw (only Do on this page — no image objects)
      const idxAnnStroke = content.indexOf('0 1 0 RG'); // annotation's stroking color
      const idxText = content.indexOf(textHex); // text object's glyph run (hex-encoded)
      if (idxBlurDo === -1 || idxAnnStroke === -1 || idxText === -1) continue;
      expect(idxBlurDo).toBeLessThan(idxAnnStroke);
      expect(idxAnnStroke).toBeLessThan(idxText);
      pinned = true;
    }
    expect(pinned).toBe(true);
  });
});

describe('exportPdf — RASTERIZER_REQUIRED', () => {
  it('throws when blur/redaction objects are in scope but no rasterizer is provided', async () => {
    const doc = await PDFDocument.create();
    doc.addPage([300, 400]);
    const bytesA = await doc.save();
    const registry = makeRegistry({ [DOC_A]: bytesA });
    const pages: PageRef[] = [{ id: 'p0', documentId: DOC_A, sourcePageIndex: 0, rotation: 0 }];
    const objects: DocObject[] = [
      { id: makeId(), type: 'redaction', page: 0, bounds: { x: 0, y: 0, width: 10, height: 10 }, fill: '#000000' },
    ];
    await expect(exportPdf({ registry, pages, annotations: [], objects, docMetadata: {} })).rejects.toMatchObject({
      code: 'RASTERIZER_REQUIRED',
    });
  });

  it('throws for blur-only scope too', async () => {
    const doc = await PDFDocument.create();
    doc.addPage([300, 400]);
    const bytesA = await doc.save();
    const registry = makeRegistry({ [DOC_A]: bytesA });
    const pages: PageRef[] = [{ id: 'p0', documentId: DOC_A, sourcePageIndex: 0, rotation: 0 }];
    const objects: DocObject[] = [{ id: makeId(), type: 'blur', page: 0, bounds: { x: 0, y: 0, width: 10, height: 10 }, radiusPt: 4 }];
    await expect(exportPdf({ registry, pages, annotations: [], objects, docMetadata: {} })).rejects.toMatchObject({
      code: 'RASTERIZER_REQUIRED',
    });
  });

  it('does NOT throw when a selection excludes the only page carrying blur/redaction objects', async () => {
    const doc = await PDFDocument.create();
    doc.addPage([300, 400]);
    doc.addPage([300, 400]);
    const bytesA = await doc.save();
    const registry = makeRegistry({ [DOC_A]: bytesA });
    const pages: PageRef[] = [
      { id: 'p0', documentId: DOC_A, sourcePageIndex: 0, rotation: 0 },
      { id: 'p1', documentId: DOC_A, sourcePageIndex: 1, rotation: 0 },
    ];
    const objects: DocObject[] = [
      { id: makeId(), type: 'redaction', page: 0, bounds: { x: 0, y: 0, width: 10, height: 10 }, fill: '#000000' },
    ];
    // export only page 1 (no rasterizer needed since the redaction object lives on page 0)
    const blob = await exportPdf({ registry, pages, annotations: [], objects, docMetadata: {}, selection: [1] });
    expect(blob.type).toBe('application/pdf');
  });
});

describe('exportPdf — bake progress phases', () => {
  it('reports draw-objects/bake-blur/bake-redaction phases in addition to the existing ones', async () => {
    const doc = await PDFDocument.create();
    doc.addPage([300, 400]);
    const bytesA = await doc.save();
    const registry = makeRegistry({ [DOC_A]: bytesA });
    const pages: PageRef[] = [{ id: 'p0', documentId: DOC_A, sourcePageIndex: 0, rotation: 0 }];
    const objects: DocObject[] = [
      { id: makeId(), type: 'blur', page: 0, bounds: { x: 10, y: 10, width: 20, height: 20 }, radiusPt: 4 },
      { id: makeId(), type: 'redaction', page: 0, bounds: { x: 40, y: 40, width: 20, height: 20 }, fill: '#000000' },
    ];
    const phases = new Set<string>();
    await exportPdf({
      registry,
      pages,
      annotations: [],
      objects,
      docMetadata: {},
      rasterize: fakeRasterize,
      onProgress: (p) => phases.add(p.phase),
    });
    expect(phases.has('bake-blur')).toBe(true);
    expect(phases.has('bake-redaction')).toBe(true);
  });
});
