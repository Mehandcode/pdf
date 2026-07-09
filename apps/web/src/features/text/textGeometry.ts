// textGeometry.ts (Task 7) — pure geometry/creation helpers for manual/OCR text objects, used by
// EditLayer/TextBox. Kept dependency-free (no DOM, no React) so the click-to-create factory and the
// multi-line growth math are Node/jsdom-testable without mounting a component. Bounds stay PDF
// points, lower-left origin (§5.2.1) — per objects.ts, a TextObject's `bounds` is a TOP-DOWN text
// box: `bounds.y + bounds.height` is the box's visual TOP (where layout/typing starts).
import type { Pt, RectPts, TextObject } from '@pdfsuite/shared';

export const NEW_TEXT_WIDTH_PT = 160;
export const NEW_TEXT_HEIGHT_PT = 20;
export const NEW_TEXT_FONT_SIZE = 14;
export const NEW_TEXT_COLOR = '#111111';

/**
 * A brand-new manual text object for a click at `at` (PDF points). Anchored so its TOP-LEFT corner
 * sits at the click point — the natural place for typing to start — per the brief's "bounds sized
 * to a starter box ~160x20pt at click point" (03-editor-expansion.md §4.4).
 */
export function createManualTextObject(page: number, at: Pt): TextObject {
  return {
    id: crypto.randomUUID(),
    type: 'text',
    page,
    bounds: { x: at.x, y: at.y - NEW_TEXT_HEIGHT_PT, width: NEW_TEXT_WIDTH_PT, height: NEW_TEXT_HEIGHT_PT },
    content: '',
    fontFamily: 'sans',
    fontSize: NEW_TEXT_FONT_SIZE,
    bold: false,
    italic: false,
    color: NEW_TEXT_COLOR,
    align: 'left',
    lineHeight: 1.2,
    opacity: 1,
    source: 'manual',
  };
}

/**
 * Grows a top-down text box's height as multi-line content is typed, keeping the TOP edge fixed
 * (`bounds.y + bounds.height` stays constant) so the box only ever extends downward — matching how
 * `Enter` behaves in ordinary text editors. `initialLineCount` is the line count captured when
 * editing began; only growth beyond that baseline is applied (deleting lines back down to the
 * original count does not shrink the box — see TextBox's commit-time "bounds if grown" contract).
 * Returns the SAME `initialBounds` reference when nothing has grown, so callers can cheaply detect
 * "did this grow?" via reference equality.
 */
export function growBoundsForContent(
  initialBounds: RectPts,
  initialLineCount: number,
  content: string,
  fontSize: number,
  lineHeight: number,
): RectPts {
  const lines = content.split('\n').length;
  const extraLines = Math.max(0, lines - initialLineCount);
  if (extraLines === 0) return initialBounds;
  const deltaH = extraLines * fontSize * lineHeight;
  return {
    x: initialBounds.x,
    y: initialBounds.y - deltaH,
    width: initialBounds.width,
    height: initialBounds.height + deltaH,
  };
}

/** CSS font-family stacks matching the export Standard-14 fonts (pdf-engine's fontMap.ts) so
 * on-screen editing visually approximates the exported PDF. */
export const FONT_STACKS: Record<TextObject['fontFamily'], string> = {
  sans: 'Helvetica, Arial, sans-serif',
  serif: "'Times New Roman', Times, serif",
  mono: "'Courier New', Courier, monospace",
};
