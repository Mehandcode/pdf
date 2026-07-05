// ---- annotations.ts (CANONICAL — pinned, foundation §5.2) ----
import { z } from 'zod';

export const ToolIdSchema = z.enum([
  'pen',
  'highlighter',
  'text-highlight',
  'text-underline',
  'text-strikeout',
  'rect',
  'comment',
  'link',
  'signature',
  'line',
]);
export type ToolId = z.infer<typeof ToolIdSchema>;

// PDF points.
export const PtSchema = z.object({ x: z.number(), y: z.number() });
export type Pt = z.infer<typeof PtSchema>;

// x,y = LOWER-LEFT corner.
export const RectPtsSchema = z.object({
  x: z.number(),
  y: z.number(),
  width: z.number().positive(),
  height: z.number().positive(),
});
export type RectPts = z.infer<typeof RectPtsSchema>;

export const PointsOrBoundsSchema = z.discriminatedUnion('type', [
  // pen, highlighter, line(2 pts), drawn signature
  z.object({ type: z.literal('points'), points: z.array(PtSchema).min(2) }),
  // rect, comment anchor, link region, uploaded signature placement
  z.object({ type: z.literal('bounds'), ...RectPtsSchema.shape }),
  // text-highlight/underline/strikeout (one rect per line fragment)
  z.object({ type: z.literal('quads'), rects: z.array(RectPtsSchema).min(1) }),
]);
export type PointsOrBounds = z.infer<typeof PointsOrBoundsSchema>;

export const AnnotationSchema = z.object({
  id: z.string().uuid(), // client-generated uuid v4
  page: z.number().int().min(0), // index into project pages[] — binding rule §4.6
  author: z.string().min(1).max(120), // display name at creation time
  timestamp: z.string().datetime(), // ISO 8601 UTC, creation time (edits update it)
  tool: ToolIdSchema,
  pointsOrBounds: PointsOrBoundsSchema,
  color: z.string().regex(/^#[0-9a-fA-F]{6}$/),
  thickness: z.number().min(0).max(72), // PDF points; 0 where N/A (comment, link, uploaded signature)
  opacity: z.number().min(0).max(1), // highlighter renders with multiply blend; opacity still ≤1
  content: z.string().max(20_000).nullable(),
  // content semantics by tool: comment → text; link → absolute https URL;
  // signature(uploaded) → PNG data URI (≤200 KB); all others → null.
  fill: z.boolean().optional(),
  // rect ONLY (§11 A-RECT — canonical, supersedes 01-frontend-pdf-engine §16-A1):
  // true = filled with `color` at `opacity` (border drawn iff thickness>0);
  // false/absent = hollow (stroke of `color`/`thickness`). Ignored for all other tools.
});
export type Annotation = z.infer<typeof AnnotationSchema>;
