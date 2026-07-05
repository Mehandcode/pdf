// Non-reactive pdf-engine handles for a compare session (02-export-compare.md §6, §9.3, §11.3),
// mirroring `EngineContext` (§12.1: "pdf-engine classes ... held as non-reactive refs in a
// module-level context, not inside stores"). Holds the two loaded sources' `DocSourceRegistry`
// (side keys 'A'/'B'), the `NavigationHistory<{pairIndex,hunkIndex}>` reused verbatim from the
// viewer (§9.3), and the in-flight `AbortController` for the current comparison run (§11.3
// cancellation).
import { DocSourceRegistry, NavigationHistory } from '@pdfsuite/pdf-engine';
import type { PDFDocumentProxy } from 'pdfjs-dist';

export interface CompareNavMeta {
  pairIndex: number;
  hunkIndex: number;
}

export interface CompareEngineContext {
  registry: DocSourceRegistry;
  nav: NavigationHistory<CompareNavMeta>;
  abort: AbortController | null;
}

let ctx: CompareEngineContext | null = null;

export function createCompareEngineContext(): CompareEngineContext {
  ctx?.registry.destroyAll();
  ctx = { registry: new DocSourceRegistry(), nav: new NavigationHistory<CompareNavMeta>(), abort: null };
  return ctx;
}

export function getCompareEngineContext(): CompareEngineContext {
  if (!ctx) ctx = createCompareEngineContext();
  return ctx;
}

export function destroyCompareEngineContext(): void {
  ctx?.abort?.abort();
  ctx?.registry.destroyAll();
  ctx = null;
}

/** `DocSourceRegistry.get` throws for an unregistered key — a compare side may not be loaded yet. */
export function getSidePdf(key: 'A' | 'B'): PDFDocumentProxy | null {
  try {
    return getCompareEngineContext().registry.get(key).pdf;
  } catch {
    return null;
  }
}
