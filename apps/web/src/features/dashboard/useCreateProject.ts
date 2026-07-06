// Builds a minimal, real ProjectPayload from a picked PDF file and creates the project.
//
// Contract quirk (foundation §5.3 `POST /api/projects`): the client-generated `documentId` on
// each PageRef is a local placeholder — the server remaps every PageRef.documentId to the real
// `documents.id` row it creates for the uploaded bytes. We still build one PageRef per real page
// (using pdf-engine's DocSourceRegistry to read the page count client-side) so the saved project
// reflects the actual document instead of a fake single-page stand-in.
import type { ProjectPayload } from '@pdfsuite/shared';
import { DocSourceRegistry } from '@pdfsuite/pdf-engine';
import { projectsApi } from '../../api/client';
import type { ProjectDTO } from '@pdfsuite/shared';

export async function createProjectFromFile(file: File, name: string): Promise<ProjectDTO> {
  const placeholderDocumentId = crypto.randomUUID();
  const isImage = file.type === 'image/png' || file.type === 'image/jpeg';

  let pageCount: number;
  if (isImage) {
    // An image is a single-page 'image' document; the server stores the raw bytes and the client
    // wraps them to a synthetic 1-page PDF on load (WS2). No pdf.js page-count needed.
    pageCount = 1;
  } else {
    const bytes = await file.arrayBuffer();
    const registry = new DocSourceRegistry();
    try {
      const loaded = await registry.load(placeholderDocumentId, 'primary', bytes, file.name);
      pageCount = loaded.pageCount;
    } finally {
      registry.destroyAll();
    }
  }

  const payload: ProjectPayload = {
    name,
    pages: Array.from({ length: pageCount }, (_, sourcePageIndex) => ({
      id: crypto.randomUUID(),
      documentId: placeholderDocumentId,
      sourcePageIndex,
      rotation: 0 as const,
    })),
    annotations: [],
    objects: [],
    settings: {},
    docMetadata: {},
    schemaVersion: 1 as const,
  };

  return projectsApi.create(file, payload);
}
