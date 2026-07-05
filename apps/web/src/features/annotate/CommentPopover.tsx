// Editable popover for the `comment` tool (01-frontend-pdf-engine.md §6). Anchored at the
// comment's page bounds (PDF points → viewport pixels). Rendered inside AnnotationLayer's
// widget layer, so it opts back into pointer events.
import { useEffect, useRef, useState } from 'react';
import type { ViewportLike } from '@pdfsuite/pdf-engine';
import type { RectPts } from '@pdfsuite/shared';

export interface CommentDraft {
  id: string | null;
  bounds: RectPts;
  text: string;
}

export interface CommentPopoverProps {
  draft: CommentDraft;
  viewport: ViewportLike | null;
  onSave(text: string): void;
  onCancel(): void;
}

/** Screen-space top-left of a PDF-space rect (y is up in PDF, down on screen). */
function anchorTopLeft(viewport: ViewportLike | null, bounds: RectPts): { left: number; top: number } {
  if (!viewport) return { left: 0, top: 0 };
  const c1 = viewport.convertToViewportPoint(bounds.x, bounds.y);
  const c2 = viewport.convertToViewportPoint(bounds.x + bounds.width, bounds.y + bounds.height);
  return { left: Math.min(c1[0], c2[0]), top: Math.min(c1[1], c2[1]) };
}

export function CommentPopover({ draft, viewport, onSave, onCancel }: CommentPopoverProps): JSX.Element {
  const [text, setText] = useState(draft.text);
  const ref = useRef<HTMLTextAreaElement | null>(null);
  const { left, top } = anchorTopLeft(viewport, draft.bounds);

  useEffect(() => {
    ref.current?.focus();
    ref.current?.select();
  }, []);

  return (
    <div
      role="dialog"
      aria-label="Edit comment"
      style={{
        position: 'absolute',
        left,
        top: top + 24,
        width: 220,
        background: '#fff',
        border: '1px solid #d0d3da',
        borderRadius: 6,
        boxShadow: '0 4px 16px rgba(0,0,0,0.18)',
        padding: 8,
        pointerEvents: 'auto',
        zIndex: 10,
      }}
      onPointerDown={(e) => e.stopPropagation()}
    >
      <textarea
        ref={ref}
        value={text}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Escape') {
            e.stopPropagation();
            onCancel();
          } else if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
            e.preventDefault();
            onSave(text);
          }
        }}
        placeholder="Add a comment…"
        rows={3}
        style={{ width: '100%', resize: 'vertical', border: '1px solid #d0d3da', borderRadius: 4, padding: 6, font: 'inherit' }}
      />
      <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 6, marginTop: 6 }}>
        <button type="button" onClick={onCancel} style={{ padding: '4px 10px' }}>
          Cancel
        </button>
        <button
          type="button"
          onClick={() => onSave(text)}
          style={{ padding: '4px 10px', background: '#2f6fed', color: '#fff', border: 'none', borderRadius: 4 }}
        >
          Save
        </button>
      </div>
    </div>
  );
}
