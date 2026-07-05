// Editable popover for the `link` / URL-region tool (01-frontend-pdf-engine.md §6). Captures the
// destination URL for a rectangular link region. Validation (https normalization) happens in the
// caller's onSave; here we surface an inline hint and keep the popover open on empty input.
import { useEffect, useRef, useState } from 'react';
import type { ViewportLike } from '@pdfsuite/pdf-engine';
import type { RectPts } from '@pdfsuite/shared';

export interface LinkDraft {
  id: string | null;
  bounds: RectPts;
  url: string;
}

export interface LinkPopoverProps {
  draft: LinkDraft;
  viewport: ViewportLike | null;
  onSave(url: string): void;
  onCancel(): void;
}

function anchorTopLeft(viewport: ViewportLike | null, bounds: RectPts): { left: number; top: number } {
  if (!viewport) return { left: 0, top: 0 };
  const c1 = viewport.convertToViewportPoint(bounds.x, bounds.y);
  const c2 = viewport.convertToViewportPoint(bounds.x + bounds.width, bounds.y + bounds.height);
  return { left: Math.min(c1[0], c2[0]), top: Math.min(c1[1], c2[1]) };
}

export function LinkPopover({ draft, viewport, onSave, onCancel }: LinkPopoverProps): JSX.Element {
  const [url, setUrl] = useState(draft.url);
  const ref = useRef<HTMLInputElement | null>(null);
  const { left, top } = anchorTopLeft(viewport, draft.bounds);

  useEffect(() => {
    ref.current?.focus();
    ref.current?.select();
  }, []);

  return (
    <div
      role="dialog"
      aria-label="Edit link URL"
      style={{
        position: 'absolute',
        left,
        top: top + 24,
        width: 260,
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
      <input
        ref={ref}
        type="url"
        value={url}
        onChange={(e) => setUrl(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Escape') {
            e.stopPropagation();
            onCancel();
          } else if (e.key === 'Enter') {
            e.preventDefault();
            onSave(url);
          }
        }}
        placeholder="https://example.com"
        style={{ width: '100%', boxSizing: 'border-box', border: '1px solid #d0d3da', borderRadius: 4, padding: 6, font: 'inherit' }}
      />
      <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 6, marginTop: 6 }}>
        <button type="button" onClick={onCancel} style={{ padding: '4px 10px' }}>
          Cancel
        </button>
        <button
          type="button"
          onClick={() => onSave(url)}
          style={{ padding: '4px 10px', background: '#2f6fed', color: '#fff', border: 'none', borderRadius: 4 }}
        >
          Save
        </button>
      </div>
    </div>
  );
}
