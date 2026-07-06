// Editor load flow (01-frontend-pdf-engine.md §12.4): GET the project (project store), fetch each
// source document's bytes, register them in the EngineContext's DocSourceRegistry, hydrate the
// annotations store with pages+annotations, seed NavigationHistory with settings.lastPage, and
// reset the per-page undo/redo stacks.
import { wrapImageAsPdf } from '@pdfsuite/pdf-engine';
import type { ZoomMode } from '../../stores/viewer';
import { projectsApi } from '../../api/client';
import { annotationsReadWrite, useAnnotationsStore } from '../../stores/annotations';
import { useObjectsStore } from '../../stores/objects';
import { useProjectStore } from '../../stores/project';
import { useViewerStore } from '../../stores/viewer';
import { createEngineContext, type EngineContext } from '../../engine/EngineContext';

function isZoomMode(v: unknown): v is ZoomMode {
  if (!v || typeof v !== 'object') return false;
  const kind = (v as { kind?: unknown }).kind;
  if (kind === 'fit-width' || kind === 'fit-page') return true;
  return kind === 'percent' && typeof (v as { value?: unknown }).value === 'number';
}

/** Loads a project into all stores + a fresh EngineContext. Returns the context. */
export async function loadEditor(projectId: string): Promise<EngineContext> {
  await useProjectStore.getState().load(projectId);
  const dto = useProjectStore.getState().current;
  if (!dto) throw new Error('Project failed to load.');

  const { read, write } = annotationsReadWrite();
  const engine = createEngineContext(read, write);

  // Primary first; merged documents are also loaded eagerly here (v1 simplification of §12.4's
  // "merged lazily" — projects rarely have more than one source before Stage 4 lands).
  const documents = [...dto.documents].sort((a, b) => (a.role === 'primary' ? -1 : b.role === 'primary' ? 1 : 0));
  for (const doc of documents) {
    const raw = new Uint8Array(await projectsApi.getDocumentContent(dto.id, doc.id));
    // WS2 — an 'image' document is stored as raw PNG/JPEG bytes; wrap it into a synthetic 1-page
    // PDF so pdf.js (and the rest of the viewer/export pipeline) treats it uniformly.
    const bytes = doc.sourceType === 'image' ? await wrapImageAsPdf(raw, raw[0] === 0x89 ? 'image/png' : 'image/jpeg') : raw;
    await engine.docs.load(doc.id, doc.role, bytes, doc.filename);
  }

  // Await page 1's size (layout estimation seed, §2.1), then background-resolve the rest.
  const first = dto.pages[0];
  if (first) await engine.docs.getPage(first.documentId, first.sourcePageIndex);
  for (const doc of documents) engine.docs.prefetchSizes(doc.id);

  useAnnotationsStore.getState().hydrate(dto.pages, dto.annotations);
  useObjectsStore.getState().hydrate(dto.objects);
  engine.annotationOps.resetAllStacks();

  // Viewer state from persisted settings (§12.5).
  const viewer = useViewerStore.getState();
  viewer.reset();
  const settings = dto.settings as { zoomMode?: unknown; lastPage?: unknown; sidebarOpen?: unknown };
  if (isZoomMode(settings.zoomMode)) viewer.setZoomMode(settings.zoomMode);
  if (typeof settings.sidebarOpen === 'boolean') viewer.setSidebarOpen(settings.sidebarOpen);
  viewer.setPageCount(dto.pages.length);

  const lastPageRaw = typeof settings.lastPage === 'number' ? settings.lastPage : 0;
  const lastPage = Math.max(0, Math.min(dto.pages.length - 1, Math.floor(lastPageRaw)));
  // Session start seeds one history entry (§4.3).
  engine.nav.push({ kind: 'jump', page: lastPage, scrollFrac: 0, browserSync: true });
  viewer.setCurrentPage(lastPage);
  if (lastPage > 0) viewer.requestScroll(lastPage);
  viewer.bumpNavVersion();

  return engine;
}
