import { describe, expect, it } from 'vitest';
import { configureWorker, DocSourceRegistry } from './docSource';

// docSource.ts is browser-runtime-only for its pdf.js-backed paths (load/getPage/prefetchSizes
// need a real worker thread + PDF bytes). This suite covers what's safely Node-testable: the
// registry's synchronous error paths and the DocumentRegistry adapter shape.
describe('DocSourceRegistry — synchronous surface (Node-testable)', () => {
  it('get() throws for an unknown documentId', () => {
    const registry = new DocSourceRegistry();
    expect(() => registry.get('missing')).toThrow();
  });

  it('sizeOf() returns undefined for an unknown document', () => {
    const registry = new DocSourceRegistry();
    expect(registry.sizeOf({ id: 'p', documentId: 'missing', sourcePageIndex: 0, rotation: 0 })).toBeUndefined();
  });

  it('destroyAll() on an empty registry does not throw', () => {
    const registry = new DocSourceRegistry();
    expect(() => registry.destroyAll()).not.toThrow();
  });

  it('asDocumentRegistry().get() throws for an unknown documentId (same contract)', () => {
    const registry = new DocSourceRegistry();
    const asRegistry = registry.asDocumentRegistry();
    expect(() => asRegistry.get('missing')).toThrow();
    expect(asRegistry.list()).toEqual([]);
  });

  it('configureWorker sets GlobalWorkerOptions.workerSrc without throwing', () => {
    expect(() => configureWorker('/fake/worker.mjs')).not.toThrow();
  });
});
