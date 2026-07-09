// EditLayer.tsx (Task 7 / WS4) — 4th absolutely-positioned page layer, sibling to PageCanvas/
// TextLayer/ObjectLayer/AnnotationLayer in the page stack (VirtualizedPageList's PageShell).
// Renders one TextBox per text-type DocObject on the page and owns "click empty space with the
// text tool active -> create a new text object" (`pointer-events` is only 'auto', and TextBoxes
// only focusable, while the text tool is active — see the `interactive` prop).
//
// Selection split with ObjectLayer (documented there too): ObjectLayer filters text objects out of
// its own object list entirely, so text objects are ONLY EVER selectable/movable/editable here, and
// only while the text tool is active. When the text tool is not active, text boxes still render
// (read-only, at whatever content/bounds are in the store) but neither layer will select them —
// this keeps the split simple with no cross-layer gesture conflicts to reconcile or test.
import { useCallback, useRef, useState } from 'react';
import type { PageSize, ViewportLike } from '@pdfsuite/pdf-engine';
import { toPdfPoint } from '@pdfsuite/pdf-engine';
import type { Pt } from '@pdfsuite/shared';
import { useObjectsStore } from '../../stores/objects';
import { createManualTextObject } from './textGeometry';
import { TextBox } from './TextBox';

export interface EditLayerProps {
  pageIndex: number;
  pageSize: PageSize;
  viewport: ViewportLike | null;
  cssWidth: number;
  cssHeight: number;
  /** True only while the text tool is active — this layer owns pointer events (and TextBoxes
   * become focusable/editable) only then. */
  interactive: boolean;
}

export function EditLayer({ pageIndex, viewport, interactive }: EditLayerProps): JSX.Element {
  const objects = useObjectsStore((s) => s.objects);
  const selectedId = useObjectsStore((s) => s.selectedId);
  const wrapperRef = useRef<HTMLDivElement | null>(null);
  const [autoFocusId, setAutoFocusId] = useState<string | null>(null);

  const pageObjects = objects.filter((o) => o.page === pageIndex && o.type === 'text');

  const pageToPdfPoint = useCallback(
    (clientX: number, clientY: number): Pt => {
      const rect = wrapperRef.current?.getBoundingClientRect();
      const local = rect ? { x: clientX - rect.left, y: clientY - rect.top } : { x: 0, y: 0 };
      return viewport ? toPdfPoint(viewport, local) : local;
    },
    [viewport],
  );

  // Fires for a click ANYWHERE in the layer (bubbles up from any TextBox too), but only actually
  // creates a new object when the pointer landed on the wrapper itself — i.e. empty page space, not
  // a TextBox (a TextBox's own DOM nodes are always `e.target` when the click is inside one, so no
  // stopPropagation is needed anywhere to make this distinction).
  const onBackgroundPointerDown = useCallback(
    (e: React.PointerEvent) => {
      if (!interactive || !viewport || e.button !== 0 || e.target !== e.currentTarget) return;
      const pdf = pageToPdfPoint(e.clientX, e.clientY);
      const obj = createManualTextObject(pageIndex, pdf);
      useObjectsStore.getState().add(obj);
      setAutoFocusId(obj.id);
    },
    [interactive, viewport, pageToPdfPoint, pageIndex],
  );

  return (
    <div
      ref={wrapperRef}
      style={{ position: 'absolute', inset: 0, zIndex: 4, pointerEvents: interactive ? 'auto' : 'none' }}
      onPointerDown={onBackgroundPointerDown}
      data-testid={`edit-layer-${pageIndex}`}
    >
      {pageObjects.map((o) =>
        o.type === 'text' ? (
          <TextBox
            key={o.id}
            object={o}
            viewport={viewport}
            interactive={interactive}
            selected={interactive && selectedId === o.id}
            autoFocus={autoFocusId === o.id}
            onAutoFocusHandled={() => setAutoFocusId((cur) => (cur === o.id ? null : cur))}
            pageToPdfPoint={pageToPdfPoint}
          />
        ) : null,
      )}
    </div>
  );
}
