// Shared upload+register+insert flow (01-frontend-pdf-engine.md §11.1 "Merge-insert"): the
// picked file is uploaded via `POST /api/projects/:id/documents` (role='merged'), loaded into the
// SAME DocSourceRegistry the viewer/organizer read from (never reload bytes twice), and spliced
// into the page sequence via `pageSequence.insertMerged` (annotation.page remap is atomic, §11.3).
// The "Insert blank page" convenience action reuses this exact path with a synthetic blank-page
// source instead of a user-picked file — no new pdf-engine algorithm.
import { insertMerged } from '@pdfsuite/pdf-engine';
import { projectsApi } from '../../api/client';
import type { EngineContext } from '../../engine/EngineContext';
import { useOrganizerStore } from '../../stores/organizer';

export interface RegisteredDocument {
  documentId: string;
  filename: string;
  pageCount: number;
}

export async function uploadAndRegister(
  engine: EngineContext,
  projectId: string,
  bytes: Uint8Array,
  filename: string,
): Promise<RegisteredDocument> {
  const file = new File([bytes.slice()], filename, { type: 'application/pdf' });
  const { document } = await projectsApi.addDocument(projectId, file);
  const loaded = await engine.docs.load(document.id, 'merged', bytes, document.filename);
  return { documentId: loaded.documentId, filename: document.filename, pageCount: loaded.pageCount };
}

/** Runs the pure `insertMerged` op through the organizer's snapshot-undo apply path (§9.4). */
export function insertPagesAt(at: number, documentId: string, sourcePageIndices: number[]): void {
  useOrganizerStore.getState().applySequenceOp((s) => insertMerged(s, at, documentId, sourcePageIndices));
}
