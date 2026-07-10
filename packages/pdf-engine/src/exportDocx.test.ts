import { describe, expect, it } from 'vitest';
import JSZip from 'jszip';
import type { DocObject, PageRef } from '@pdfsuite/shared';
import type { PDFDocumentProxy, PDFPageProxy } from 'pdfjs-dist';
import type { DocumentRegistry, DocumentSource } from './docSource';
import { exportDocx, reconstructPage } from './exportDocx';
import type { PositionedItem } from './textExtraction';
import { ExportError } from './errors';

function item(x: number, y: number, w: number, h: number, str: string): PositionedItem {
  return { x, y, w, h, str };
}

describe('reconstructPage — tokenizer/paragraph reconstruction (synthetic fixture)', () => {
  it('groups items on the same baseline into one line, ordered left-to-right', () => {
    const items: PositionedItem[] = [
      item(100, 700, 40, 10, 'world'),
      item(50, 700, 45, 10, 'hello'),
    ];
    const paras = reconstructPage(items);
    expect(paras).toEqual(['hello world']);
  });

  it('inserts a word space only when the gap exceeds a quarter-em', () => {
    // adjacent glyphs of the same word: tiny/no gap -> no inserted space
    const items: PositionedItem[] = [item(0, 700, 20, 10, 'foo'), item(20, 700, 20, 10, 'bar')];
    const paras = reconstructPage(items);
    expect(paras[0]).toBe('foobar');
  });

  it('splits into separate paragraphs on a large vertical gap', () => {
    const items: PositionedItem[] = [
      item(0, 700, 100, 12, 'First paragraph line one.'),
      item(0, 686, 100, 12, 'First paragraph line two.'),
      item(0, 600, 100, 12, 'Second paragraph after a big gap.'),
    ];
    const paras = reconstructPage(items);
    expect(paras).toHaveLength(2);
    expect(paras[0]).toContain('First paragraph line one.');
    expect(paras[0]).toContain('First paragraph line two.');
    expect(paras[1]).toContain('Second paragraph after a big gap.');
  });

  it('splits into a new paragraph on a fresh indent', () => {
    const items: PositionedItem[] = [
      item(0, 700, 100, 12, 'Normal line at margin.'),
      item(0, 688, 100, 12, 'Another normal line.'),
      item(50, 676, 100, 12, 'Indented new paragraph start.'),
    ];
    const paras = reconstructPage(items);
    expect(paras.length).toBeGreaterThanOrEqual(2);
    expect(paras[paras.length - 1]).toContain('Indented new paragraph start.');
  });

  it('returns [] for a page with no text items', () => {
    expect(reconstructPage([])).toEqual([]);
  });
});

function fakePageWithText(str: string): PDFPageProxy {
  return {
    getTextContent: async () => ({
      items: [{ str, dir: 'ltr', transform: [1, 0, 0, 1, 0, 700], width: str.length * 6, height: 10, fontName: 'F1', hasEOL: false }],
      styles: {},
      lang: null,
    }),
  } as unknown as PDFPageProxy;
}

function fakeEmptyPage(): PDFPageProxy {
  return {
    getTextContent: async () => ({ items: [], styles: {}, lang: null }),
  } as unknown as PDFPageProxy;
}

function fakeRegistry(pages: PDFPageProxy[]): DocumentRegistry {
  const pdfjs = {
    getPage: async (n: number) => pages[n - 1],
  } as unknown as PDFDocumentProxy;
  const source: DocumentSource = { documentId: 'doc', role: 'primary', bytes: new Uint8Array(), pdfjs };
  return { get: () => source, list: () => [source] };
}

describe('exportDocx — end-to-end with mocked pdf.js pages', () => {
  const pages: PageRef[] = [
    { id: 'p0', documentId: 'doc', sourcePageIndex: 0, rotation: 0 },
    { id: 'p1', documentId: 'doc', sourcePageIndex: 1, rotation: 0 },
  ];

  it('produces a DOCX blob whose document.xml contains the extracted text per page, with one pageBreakBefore per extra page', async () => {
    const registry = fakeRegistry([fakePageWithText('Hello page one'), fakePageWithText('Hello page two')]);
    const blob = await exportDocx({ registry, pages, docMetadata: {} });
    expect(blob.type).toBe('application/vnd.openxmlformats-officedocument.wordprocessingml.document');

    const buf = Buffer.from(await blob.arrayBuffer());
    const zip = await JSZip.loadAsync(buf);
    const xml = await zip.file('word/document.xml')!.async('string');
    expect(xml).toContain('Hello page one');
    expect(xml).toContain('Hello page two');
    expect((xml.match(/<w:pageBreakBefore/g) ?? []).length).toBe(1); // pages - 1
  });

  it('emits a placeholder paragraph for a page with no extractable text', async () => {
    const registry = fakeRegistry([fakePageWithText('Some text'), fakeEmptyPage()]);
    const blob = await exportDocx({ registry, pages, docMetadata: {} });
    const buf = Buffer.from(await blob.arrayBuffer());
    const zip = await JSZip.loadAsync(buf);
    const xml = await zip.file('word/document.xml')!.async('string');
    expect(xml).toContain('Page 2 contains no extractable text');
  });

  it('throws EMPTY_TEXT when every selected page is empty', async () => {
    const registry = fakeRegistry([fakeEmptyPage(), fakeEmptyPage()]);
    await expect(exportDocx({ registry, pages, docMetadata: {} })).rejects.toThrow(ExportError);
  });

  it('honors a page selection', async () => {
    const registry = fakeRegistry([fakePageWithText('Only this one')]);
    const blob = await exportDocx({
      registry,
      pages: [{ id: 'p0', documentId: 'doc', sourcePageIndex: 0, rotation: 0 }],
      docMetadata: {},
      selection: [0],
    });
    const buf = Buffer.from(await blob.arrayBuffer());
    const zip = await JSZip.loadAsync(buf);
    const xml = await zip.file('word/document.xml')!.async('string');
    expect(xml).toContain('Only this one');
  });

  it('throws REDACTION_UNSUPPORTED when a redaction object is in scope (DOCX cannot honor destruction)', async () => {
    const registry = fakeRegistry([fakePageWithText('SECRET-SHOULD-NOT-LEAK'), fakePageWithText('other')]);
    const objects: DocObject[] = [
      { id: 'dddddddd-dddd-4ddd-8ddd-000000000001', type: 'redaction', page: 0, bounds: { x: 0, y: 0, width: 10, height: 10 }, fill: '#000000' },
    ];
    await expect(exportDocx({ registry, pages, objects, docMetadata: {} })).rejects.toMatchObject({
      code: 'REDACTION_UNSUPPORTED',
    });
  });

  it('does NOT throw when a selection excludes the only redacted page', async () => {
    const registry = fakeRegistry([fakePageWithText('redacted page'), fakePageWithText('clean page')]);
    const objects: DocObject[] = [
      { id: 'dddddddd-dddd-4ddd-8ddd-000000000002', type: 'redaction', page: 0, bounds: { x: 0, y: 0, width: 10, height: 10 }, fill: '#000000' },
    ];
    const blob = await exportDocx({ registry, pages, objects, docMetadata: {}, selection: [1] });
    const buf = Buffer.from(await blob.arrayBuffer());
    const zip = await JSZip.loadAsync(buf);
    const xml = await zip.file('word/document.xml')!.async('string');
    expect(xml).toContain('clean page');
  });
});
