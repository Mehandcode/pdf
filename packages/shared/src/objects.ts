// ---- objects.ts (WS2 — new additive object model; foundation §5.2 amendment) ----
// Non-annotation page objects (inserted images now; WS3 blur/redaction, WS4 text later). Geometry
// is in PDF POINTS, lower-left origin, NEVER rotated (§5.2.1) — identical binding rules to
// annotations. The pinned AnnotationSchema is deliberately left untouched: images are NOT
// annotations. This is the shared discriminated-union scaffold the sibling workstreams extend.
import { z } from 'zod';
import { RectPtsSchema } from './annotations';

// Reference to a stored binary asset (project_assets row) — bytes never live inline in the payload.
export const ObjectAssetRefSchema = z.object({
  assetId: z.string().uuid(),
  sha256: z.string(),
  mime: z.enum(['image/png', 'image/jpeg']),
  naturalWidth: z.number().int().positive(),
  naturalHeight: z.number().int().positive(),
});
export type ObjectAssetRef = z.infer<typeof ObjectAssetRefSchema>;

export const ImageObjectSchema = z.object({
  id: z.string().uuid(),
  type: z.literal('image'),
  page: z.number().int().min(0), // index into ProjectPayload.pages[] (binding rule §4.6)
  bounds: RectPtsSchema, // {x,y,width>0,height>0} lower-left, PDF points
  rotation: z.number().default(0), // object rotation (deg, clockwise); separate from page rotation
  opacity: z.number().min(0).max(1).default(1),
  asset: ObjectAssetRefSchema,
  processedAssetId: z.string().uuid().optional(), // WS3 fills (compressed/redacted derivative)
  previewDataUri: z.string().max(12_000).optional(), // optional ≤~8KB downscaled paint-ahead
});
export type ImageObject = z.infer<typeof ImageObjectSchema>;

// Discriminated union scaffold. WS3 adds 'blur' | 'redaction'; WS4 adds 'text'. Additive: new
// variants slot in here without touching existing ones.
export const DocObjectSchema = z.discriminatedUnion('type', [ImageObjectSchema]);
export type DocObject = z.infer<typeof DocObjectSchema>;
