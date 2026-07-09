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

// WS3 — how an image object should be re-encoded (compression). Consumed at export.
export const ImageCompressionSchema = z.object({
  format: z.enum(['jpeg', 'webp']),
  quality: z.number().min(0.1).max(1),
  maxDim: z.number().int().positive().optional(), // longest-edge cap in px
});
export type ImageCompression = z.infer<typeof ImageCompressionSchema>;

export const ImageObjectSchema = z.object({
  id: z.string().uuid(),
  type: z.literal('image'),
  page: z.number().int().min(0), // index into ProjectPayload.pages[] (binding rule §4.6)
  bounds: RectPtsSchema, // {x,y,width>0,height>0} lower-left, PDF points
  rotation: z.number().default(0), // object rotation (deg, clockwise); separate from page rotation
  opacity: z.number().min(0).max(1).default(1),
  asset: ObjectAssetRefSchema,
  processedAssetId: z.string().uuid().optional(), // WS3 fills (compressed/redacted derivative)
  compression: ImageCompressionSchema.optional(), // WS3 — re-encode settings
  previewDataUri: z.string().max(12_000).optional(), // optional ≤~8KB downscaled paint-ahead
});
export type ImageObject = z.infer<typeof ImageObjectSchema>;

// WS3 — soft blur: a NON-destructive visual obscure of a region. Underlying content survives on
// export (this is why it is honestly labelled "blur", not redaction).
export const BlurRegionSchema = z.object({
  id: z.string().uuid(),
  type: z.literal('blur'),
  page: z.number().int().min(0),
  bounds: RectPtsSchema, // PDF points, lower-left origin
  radiusPt: z.number().positive().max(72),
});
export type BlurRegion = z.infer<typeof BlurRegionSchema>;

// WS3 — TRUE redaction: on export the page is rasterized and the region's pixels overwritten, so
// nothing underneath (native text, our text/image objects, annotations) is recoverable.
export const RedactionRegionSchema = z.object({
  id: z.string().uuid(),
  type: z.literal('redaction'),
  page: z.number().int().min(0),
  bounds: RectPtsSchema,
  fill: z.string().regex(/^#[0-9a-fA-F]{6}$/).default('#000000'),
  label: z.string().max(60).optional(), // optional exemption code overprinted on the mark
});
export type RedactionRegion = z.infer<typeof RedactionRegionSchema>;

// WS4 — manual/OCR text object, per docs/architecture/03-editor-expansion.md §3/§4.2. Exports as
// REAL selectable PDF text (exportText.ts), not a rasterized overlay. `bounds` is a top-down text
// box: layout starts at `bounds.y + bounds.height` (see exportText.ts baseline math).
export const FontFamilySchema = z.enum(['sans', 'serif', 'mono']);
export type FontFamily = z.infer<typeof FontFamilySchema>;

export const TextObjectSchema = z.object({
  id: z.string().uuid(),
  type: z.literal('text'),
  page: z.number().int().min(0),
  bounds: RectPtsSchema, // PDF points, lower-left origin, never rotated (§5.2.1)
  content: z.string().max(20_000), // may contain '\n' for manual line breaks
  fontFamily: FontFamilySchema,
  fontSize: z.number().min(1).max(1600),
  bold: z.boolean().default(false),
  italic: z.boolean().default(false),
  color: z.string().regex(/^#[0-9a-fA-F]{6}$/),
  align: z.enum(['left', 'center', 'right']).default('left'),
  lineHeight: z.number().min(0.8).max(4).default(1.2),
  opacity: z.number().min(0).max(1).default(1),
  source: z.enum(['ocr', 'manual']), // OCR-imported vs user-typed
  confidence: z.number().min(0).max(1).optional(), // OCR confidence, when source==='ocr'
});
export type TextObject = z.infer<typeof TextObjectSchema>;

// Discriminated union scaffold. Additive: new variants slot in here.
export const DocObjectSchema = z.discriminatedUnion('type', [
  ImageObjectSchema,
  BlurRegionSchema,
  RedactionRegionSchema,
  TextObjectSchema,
]);
export type DocObject = z.infer<typeof DocObjectSchema>;
