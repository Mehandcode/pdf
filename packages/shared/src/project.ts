// ---- project.ts (foundation §4.5, §5.2) ----
import { z } from 'zod';
import { AnnotationSchema } from './annotations';
import { DocObjectSchema } from './objects';

export const PageRefSchema = z.object({
  id: z.string().uuid(), // stable identity of this page slot, client-generated
  documentId: z.string().uuid(), // documents.id — primary or merged source
  sourcePageIndex: z.number().int().min(0), // 0-based page index in the SOURCE document
  rotation: z.union([z.literal(0), z.literal(90), z.literal(180), z.literal(270)]), // clockwise, additive to source
});
export type PageRef = z.infer<typeof PageRefSchema>;
// projects.pages = PageRef[] — array order IS the document page order.

export const ProjectPayloadSchema = z.object({
  // the client-authoritative saved state
  name: z.string().min(1).max(200),
  pages: z.array(PageRefSchema).min(1),
  annotations: z.array(AnnotationSchema),
  objects: z.array(DocObjectSchema).default([]), // WS2 — non-annotation page objects (images, …)
  settings: z.record(z.unknown()).default({}), // viewer prefs; opaque to server
  docMetadata: z
    .object({
      title: z.string().max(500).optional(),
      author: z.string().max(500).optional(),
      subject: z.string().max(500).optional(),
      keywords: z.string().max(1000).optional(),
    })
    .default({}),
  schemaVersion: z.literal(1).default(1),
});
export type ProjectPayload = z.infer<typeof ProjectPayloadSchema>;

// documents[] entry — for the client to fetch bytes per source (also the shape
// returned by POST /api/projects/:id/documents as `{document: DocumentRefDTO}`).
export const DocumentRefDTOSchema = z.object({
  id: z.string().uuid(),
  role: z.enum(['primary', 'merged']),
  filename: z.string(),
  sizeBytes: z.number(),
  pageCount: z.number(),
  sha256: z.string(),
  sourceType: z.enum(['pdf', 'image']).default('pdf'), // WS2 — 'image' docs wrap to a 1-page PDF on load
});
export type DocumentRefDTO = z.infer<typeof DocumentRefDTOSchema>;

// WS2 — inserted-image asset (project_assets row). Bytes are streamed via the assets endpoint.
export const AssetRefDTOSchema = z.object({
  id: z.string().uuid(),
  mime: z.enum(['image/png', 'image/jpeg']),
  sizeBytes: z.number(),
  sha256: z.string(),
  width: z.number().int().positive(),
  height: z.number().int().positive(),
});
export type AssetRefDTO = z.infer<typeof AssetRefDTOSchema>;

export const CreateAssetResponseSchema = z.object({ asset: AssetRefDTOSchema });
export type CreateAssetResponse = z.infer<typeof CreateAssetResponseSchema>;

export const ProjectDTOSchema = ProjectPayloadSchema.extend({
  id: z.string().uuid(),
  documents: z.array(DocumentRefDTOSchema),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(), // echo back as baseUpdatedAt on next save
});
export type ProjectDTO = z.infer<typeof ProjectDTOSchema>;

export const ProjectSummaryDTOSchema = z.object({
  id: z.string().uuid(),
  name: z.string(),
  pageCount: z.number(),
  annotationCount: z.number(),
  updatedAt: z.string().datetime(),
  createdAt: z.string().datetime(),
  lastOpenedAt: z.string().datetime().nullable(), // WS1 §4.2 — null = never opened since deploy
});
export type ProjectSummaryDTO = z.infer<typeof ProjectSummaryDTOSchema>;
