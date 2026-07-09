// Single exit point for turning a web tool + its style slot into a CANONICAL annotation
// (WS1 S3). The web-only 'highlight' tool commits as a plain filled, border-less rect, so no
// non-canonical ToolId ever reaches the saved payload. Pure + unit-tested (commit.test.ts).
import type { Annotation, ToolId } from '@pdfsuite/shared';
import type { ToolStyle } from '../../stores/annotations';
import type { ActiveTool } from '../../stores/viewer';

/** UI tools that actually create an annotation (excludes select/eraser and the object-model modes:
 * image/blur/redaction/text, which commit through the objects store, not this annotation exit
 * point). */
export type CommitTool = Exclude<ActiveTool, 'select' | 'eraser' | 'image' | 'blur' | 'redaction' | 'text'>;

/** The canonical ToolId a web tool commits as. Highlight → rect; everything else is itself. */
export function committedTool(active: CommitTool): ToolId {
  return active === 'highlight' ? 'rect' : active;
}

export interface CommitMeta {
  id: string;
  page: number;
  author: string;
  timestamp: string;
}

/**
 * Build a canonical Annotation from a web tool, its style slot, geometry and metadata.
 * The result always carries a real ToolId (never 'highlight') and only sets `fill` for rects.
 */
export function buildAnnotation(
  active: CommitTool,
  style: ToolStyle,
  pointsOrBounds: Annotation['pointsOrBounds'],
  meta: CommitMeta,
  content: string | null = null,
): Annotation {
  const tool = committedTool(active);
  return {
    id: meta.id,
    page: meta.page,
    author: meta.author,
    timestamp: meta.timestamp,
    tool,
    pointsOrBounds,
    color: style.color,
    thickness: style.thickness,
    opacity: style.opacity,
    content,
    ...(tool === 'rect' ? { fill: style.fill ?? false } : {}),
  };
}
