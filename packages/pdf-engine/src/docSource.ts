// docSource.ts — loaded-document registry (01-frontend-pdf-engine.md §0; 02-export-compare.md §0.1).
//
// Browser-runtime module: `getDocument`/pdf.js worker plumbing cannot run in Node without a real
// PDF + worker thread, so `DocSourceRegistry.load/getPage/prefetchSizes` are implemented correctly
// but exercised only lightly here (pure helpers and error paths are unit-tested; the pdf.js-backed
// paths are Stage 2/4 integration territory, apps/web Phase 3).
//
// Reconciliation note (resolved ambiguity, see final report): 01-frontend-pdf-engine §0 pins
// `LoadedDocument`/`DocSourceRegistry` (viewer/organizer-facing, keyed by documentId -> a pdf.js
// proxy + lazily-resolved page sizes) while 02-export-compare §0.1 separately pins a
// `DocumentRegistry`/`DocumentSource` shape (export/compare-facing, keyed by documentId -> raw
// bytes + pdf.js proxy) that 01's `LoadedDocument` does not carry (no `bytes` field). Rather than
// forcing apps/web to stitch two registries together, `DocSourceRegistry` retains the raw bytes it
// was given at `load()` time and exposes `asDocumentRegistry()` — a single source of truth
// implementing both pinned shapes.
import { GlobalWorkerOptions, getDocument, type PDFDocumentProxy, type PDFPageProxy } from 'pdfjs-dist';
import type { PageRef } from '@pdfsuite/shared';

export interface PageSize {
  width: number;
  height: number;
  /** source /Rotate */
  intrinsicRotation: 0 | 90 | 180 | 270;
}

export interface LoadedDocument {
  documentId: string; // documents.id (server) or a client uuid pre-save
  role: 'primary' | 'merged';
  pdf: PDFDocumentProxy; // pdf.js handle
  pageCount: number;
  filename: string;
  /** page sizes in PDF points at rotation 0; filled lazily, index = sourcePageIndex */
  pageSizes: (PageSize | undefined)[];
}

// ---- 02-export-compare.md §0.1 — export/compare-facing registry shape (pinned) ----
export interface DocumentSource {
  documentId: string;
  role: 'primary' | 'merged';
  bytes: Uint8Array; // original immutable PDF bytes — authoritative for export (pdf-lib)
  pdfjs: PDFDocumentProxy; // authoritative for text extraction / rendering
}

export interface DocumentRegistry {
  get(documentId: string): DocumentSource; // throws ExportError('UNKNOWN_DOCUMENT') if absent
  list(): DocumentSource[];
}

/** Must be called once by the hosting app before any `load()`. Vite: `pdfjs-dist/build/pdf.worker.min.mjs?url`. No CDN (foundation §2). */
export function configureWorker(workerSrc: string): void {
  GlobalWorkerOptions.workerSrc = workerSrc;
}

function normalizeRotation(angle: number): 0 | 90 | 180 | 270 {
  const r = ((angle % 360) + 360) % 360;
  if (r === 90 || r === 180 || r === 270) return r;
  return 0;
}

function scheduleIdle(cb: () => void): void {
  const ric = (globalThis as { requestIdleCallback?: (cb: () => void) => void }).requestIdleCallback;
  if (typeof ric === 'function') ric(cb);
  else setTimeout(cb, 0);
}

interface Entry {
  loaded: LoadedDocument;
  bytes: Uint8Array;
}

export class DocSourceRegistry {
  private docs = new Map<string, Entry>();

  /** Load bytes (from file picker or GET .../documents/:docId/content) into pdf.js. */
  async load(
    documentId: string,
    role: 'primary' | 'merged',
    bytes: ArrayBuffer | Uint8Array,
    filename: string,
  ): Promise<LoadedDocument> {
    const data = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
    const task = getDocument({ data });
    const pdf = await task.promise;
    const loaded: LoadedDocument = {
      documentId,
      role,
      pdf,
      pageCount: pdf.numPages,
      filename,
      pageSizes: new Array(pdf.numPages).fill(undefined) as (PageSize | undefined)[],
    };
    this.docs.set(documentId, { loaded, bytes: data });
    return loaded;
  }

  get(documentId: string): LoadedDocument {
    const entry = this.docs.get(documentId);
    if (!entry) throw new Error(`Unknown document: ${documentId}`);
    return entry.loaded;
  }

  /** getPage is cached by pdf.js; this also memoizes pageSizes[sourcePageIndex]. */
  async getPage(documentId: string, sourcePageIndex: number): Promise<PDFPageProxy> {
    const loaded = this.get(documentId);
    const page = await loaded.pdf.getPage(sourcePageIndex + 1);
    if (!loaded.pageSizes[sourcePageIndex]) {
      const vp = page.getViewport({ scale: 1 });
      loaded.pageSizes[sourcePageIndex] = {
        width: vp.width,
        height: vp.height,
        intrinsicRotation: normalizeRotation(page.rotate),
      };
    }
    return page;
  }

  /** Resolve a PageRef to its source page size (may require an async getPage first). */
  sizeOf(ref: PageRef): PageSize | undefined {
    return this.docs.get(ref.documentId)?.loaded.pageSizes[ref.sourcePageIndex];
  }

  /** Kick a low-priority background sweep that resolves all pageSizes (batched, idle). */
  prefetchSizes(documentId: string, batch = 25): void {
    const loaded = this.get(documentId);
    let i = 0;
    const step = (): void => {
      const end = Math.min(i + batch, loaded.pageCount);
      const run = async (): Promise<void> => {
        for (; i < end; i++) {
          if (!loaded.pageSizes[i]) await this.getPage(documentId, i);
        }
        if (i < loaded.pageCount) scheduleIdle(step);
      };
      void run();
    };
    scheduleIdle(step);
  }

  destroyAll(): void {
    for (const entry of this.docs.values()) void entry.loaded.pdf.destroy();
    this.docs.clear();
  }

  /** Export/compare-facing view of this registry (02-export-compare.md §0.1). */
  asDocumentRegistry(): DocumentRegistry {
    const docs = this.docs;
    return {
      get(documentId: string): DocumentSource {
        const entry = docs.get(documentId);
        if (!entry) throw new Error(`Unknown document: ${documentId}`);
        return {
          documentId: entry.loaded.documentId,
          role: entry.loaded.role,
          bytes: entry.bytes,
          pdfjs: entry.loaded.pdf,
        };
      },
      list(): DocumentSource[] {
        return Array.from(docs.values()).map((entry) => ({
          documentId: entry.loaded.documentId,
          role: entry.loaded.role,
          bytes: entry.bytes,
          pdfjs: entry.loaded.pdf,
        }));
      },
    };
  }
}
