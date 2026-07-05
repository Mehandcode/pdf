// Non-reactive pdf-engine handles for the currently open project (01-frontend-pdf-engine.md §12.1:
// "pdf-engine classes (AnnotationOps, NavigationHistory, DocSourceRegistry) are held as
// non-reactive refs in a module-level EngineContext created per opened project, not inside
// stores"). Created once per `projectStore.load()`, destroyed on unmount/navigation away.
import { AnnotationOps, DocSourceRegistry, NavigationHistory } from '@pdfsuite/pdf-engine';
import type { Annotation } from '@pdfsuite/shared';

export interface NavMeta {
  page: number;
}

export interface EngineContext {
  docs: DocSourceRegistry;
  annotationOps: AnnotationOps;
  nav: NavigationHistory<NavMeta>;
}

let ctx: EngineContext | null = null;

/**
 * (Re)creates the engine context. `read`/`write` bind `AnnotationOps` to the annotations store's
 * `annotations` array (passed in by the caller — `stores/project.ts#load()` — to avoid a
 * store->engine->store import cycle at module-eval time).
 */
export function createEngineContext(
  read: () => Annotation[],
  write: (next: Annotation[]) => void,
): EngineContext {
  ctx?.docs.destroyAll();
  ctx = {
    docs: new DocSourceRegistry(),
    annotationOps: new AnnotationOps(read, write),
    nav: new NavigationHistory<NavMeta>(),
  };
  return ctx;
}

export function getEngineContext(): EngineContext {
  if (!ctx) {
    throw new Error('EngineContext not initialized — call createEngineContext() from project load first.');
  }
  return ctx;
}

export function hasEngineContext(): boolean {
  return ctx !== null;
}

export function destroyEngineContext(): void {
  ctx?.docs.destroyAll();
  ctx = null;
}
