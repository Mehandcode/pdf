// TextBox.tsx (Task 7) — one `contenteditable` box per text-type DocObject, rendered by EditLayer.
// Two independent gesture surfaces, split by DOM element (documented where each is wired below):
//   1. The OUTER wrapper is the "border" — a padded frame around the text area. Pointer-dragging it
//      MOVES the object (one store `update({bounds})` on release), mirroring ObjectLayer's move
//      gesture (translateBounds from pdf-engine).
//   2. The INNER contentEditable div is the text area. Clicking it (only while the text tool is
//      active) starts an edit session against a WORKING COPY (local refs/state) — nothing is
//      written to the store until commit. Commit happens on blur OR Esc (Esc just calls
//      `.blur()`, so there is exactly one commit code path) and is exactly ONE `update` call:
//      `{content, bounds?}` — `bounds` is only included if the content grew past its starting line
//      count (growBoundsForContent). Committing EFFECTIVELY-EMPTY content (nothing but whitespace/
//      zero-width artifacts) always REMOVES the object instead — an empty text object has no
//      value, so clear-all-then-blur is a discoverable delete path alongside the Delete key
//      (routed to the objects store by EditorPage's isObjectTool while the text tool is active).
// Distinguishing "border click" from "text-area click" without any stopPropagation: the wrapper's
// pointer handler checks `e.target === e.currentTarget`, which is only true when the pointer is
// directly over the padding band (the inner div, being a sibling-covering child, is always the
// `target` for clicks inside the text area).
import { useEffect, useRef, useState } from 'react';
import type { ViewportLike } from '@pdfsuite/pdf-engine';
import { rectToViewport, translateBounds } from '@pdfsuite/pdf-engine';
import type { Pt, RectPts, TextObject } from '@pdfsuite/shared';
import { useObjectsStore, type ObjectPatch } from '../../stores/objects';
import { FONT_STACKS, growBoundsForContent } from './textGeometry';

const BORDER_PX = 6;

/** Task 9 (WS4) — OCR text objects below this confidence get a low-confidence hint (subtle dotted
 * underline + tooltip), per the OCR design spec's "not flashing, professional restraint". */
const LOW_CONFIDENCE_THRESHOLD = 0.6;
const LOW_CONFIDENCE_TOOLTIP = 'Low OCR confidence — click to correct';

export interface TextBoxProps {
  object: TextObject;
  viewport: ViewportLike | null;
  /** True only while the text tool is active — matches EditLayer's `interactive`. */
  interactive: boolean;
  selected: boolean;
  /** True for exactly one render after this box was just created by a page click — makes it start
   * editing immediately (the brief's "...and focus it"). */
  autoFocus: boolean;
  /** Called once autoFocus has been acted on, so the parent can clear its one-shot flag. */
  onAutoFocusHandled(): void;
  /** Client px -> PDF point, in the same coordinate frame EditLayer measures pointer events in. */
  pageToPdfPoint(clientX: number, clientY: number): Pt;
}

function placeCaretAtEnd(el: HTMLElement): void {
  try {
    const range = document.createRange();
    range.selectNodeContents(el);
    range.collapse(false);
    const sel = window.getSelection();
    sel?.removeAllRanges();
    sel?.addRange(range);
  } catch {
    // Best-effort — jsdom's Selection/Range support is partial and caret placement isn't asserted
    // by any test; this must never throw and block a real commit/edit.
  }
}

/** Empty for commit purposes: nothing but whitespace and zero-width artifacts (ZWSP/ZWNJ/ZWJ/BOM —
 * browsers sometimes leave these behind in emptied contenteditables). */
function isEffectivelyEmpty(content: string): boolean {
  return content.replace(/[\u200B-\u200D\uFEFF]/g, '').trim() === '';
}

interface MoveGesture {
  startPdf: Pt;
  bounds0: RectPts;
}

export function TextBox({
  object,
  viewport,
  interactive,
  selected,
  autoFocus,
  onAutoFocusHandled,
  pageToPdfPoint,
}: TextBoxProps): JSX.Element {
  const [editing, setEditing] = useState(false);
  const [liveBounds, setLiveBounds] = useState<RectPts | null>(null); // grows while typing
  const [dragBounds, setDragBounds] = useState<RectPts | null>(null); // preview while border-dragging
  const editableRef = useRef<HTMLDivElement | null>(null);
  const draftRef = useRef('');
  const initialBoundsRef = useRef<RectPts>(object.bounds);
  const initialLineCountRef = useRef(1);
  const gestureRef = useRef<MoveGesture | null>(null);

  const beginEditing = (): void => {
    draftRef.current = object.content;
    initialBoundsRef.current = object.bounds;
    initialLineCountRef.current = object.content.split('\n').length;
    setEditing(true);
  };

  useEffect(() => {
    if (editing && editableRef.current) {
      editableRef.current.textContent = draftRef.current;
      editableRef.current.focus();
      placeCaretAtEnd(editableRef.current);
    }
    // Only re-run on the editing transition itself — draftRef mutations during typing must NOT
    // reset the DOM text (that would clobber the caret). (Deliberately not exhaustive-deps: `object`
    // is read via refs at the moment editing begins, not on every render.)
  }, [editing]);

  useEffect(() => {
    if (autoFocus && interactive && !editing) {
      beginEditing();
      onAutoFocusHandled();
    }
    // Deliberately keyed only on [autoFocus, interactive] — `editing`/`beginEditing` are read at
    // call time, not tracked as reactive deps (this effect's job is a one-shot reaction to autoFocus
    // turning on, not a resync loop).
  }, [autoFocus, interactive]);

  const applyGrowth = (content: string): void => {
    const grown = growBoundsForContent(initialBoundsRef.current, initialLineCountRef.current, content, object.fontSize, object.lineHeight);
    setLiveBounds(grown === initialBoundsRef.current ? null : grown);
  };

  const commit = (): void => {
    if (!editing) return; // guard: blur can fire without an active edit session (e.g. re-renders)
    const finalContent = draftRef.current;
    const grown = growBoundsForContent(
      initialBoundsRef.current,
      initialLineCountRef.current,
      finalContent,
      object.fontSize,
      object.lineHeight,
    );
    if (isEffectivelyEmpty(finalContent)) {
      // Empty commit ALWAYS removes — whether the box was brand-new or an existing object the user
      // cleared out (one undoable step either way; undo restores the object with its old content).
      useObjectsStore.getState().remove(object.id);
    } else {
      const patch: ObjectPatch = { content: finalContent };
      if (grown !== initialBoundsRef.current) patch.bounds = grown;
      useObjectsStore.getState().update(object.id, patch);
    }
    setEditing(false);
    setLiveBounds(null);
  };

  const onTextAreaPointerDown = (e: React.PointerEvent): void => {
    // Always stop here: a click on the text area is never a border-drag, and (whether or not it
    // starts an edit) it must not fall through to EditLayer's "empty space" create-new-box handler.
    e.stopPropagation();
    if (!interactive) return;
    useObjectsStore.getState().select(object.id);
  };

  const onTextAreaClick = (): void => {
    if (!interactive || editing) return;
    beginEditing();
  };

  const onInput = (e: React.FormEvent<HTMLDivElement>): void => {
    const text = e.currentTarget.textContent ?? '';
    draftRef.current = text;
    applyGrowth(text);
  };

  const onKeyDown = (e: React.KeyboardEvent<HTMLDivElement>): void => {
    if (e.key === 'Escape') {
      e.preventDefault();
      e.currentTarget.blur(); // funnels into the single onBlur commit path
      return;
    }
    if (e.key === 'Enter') {
      // Insert '\n' AT THE CARET (replacing any selection), not appended at the end — a mid-text
      // Enter must split the text where the cursor actually is. Uses the Selection/Range API
      // directly; contenteditable's native Enter (which would insert <br>/<div> structure our
      // plain-'\n' model doesn't understand) is suppressed via preventDefault.
      e.preventDefault();
      const el = e.currentTarget;
      const sel = window.getSelection();
      if (sel && sel.rangeCount > 0 && el.contains(sel.anchorNode)) {
        const range = sel.getRangeAt(0);
        range.deleteContents();
        const nl = document.createTextNode('\n');
        range.insertNode(nl);
        range.setStartAfter(nl);
        range.collapse(true);
        sel.removeAllRanges();
        sel.addRange(range);
      } else {
        // No usable caret inside the box (can happen after programmatic textContent swaps leave the
        // selection anchored to a detached node) — append as a fallback.
        el.appendChild(document.createTextNode('\n'));
        placeCaretAtEnd(el);
      }
      const next = el.textContent ?? '';
      draftRef.current = next;
      applyGrowth(next);
    }
  };

  const onBorderPointerDown = (e: React.PointerEvent): void => {
    if (!interactive || e.button !== 0 || e.target !== e.currentTarget) return;
    useObjectsStore.getState().select(object.id);
    e.currentTarget.setPointerCapture(e.pointerId);
    gestureRef.current = { startPdf: pageToPdfPoint(e.clientX, e.clientY), bounds0: object.bounds };
  };

  const onBorderPointerMove = (e: React.PointerEvent): void => {
    const g = gestureRef.current;
    if (!g) return;
    const pdf = pageToPdfPoint(e.clientX, e.clientY);
    setDragBounds(translateBounds(g.bounds0, pdf.x - g.startPdf.x, pdf.y - g.startPdf.y));
  };

  const onBorderPointerUp = (e: React.PointerEvent): void => {
    const g = gestureRef.current;
    gestureRef.current = null;
    e.currentTarget.releasePointerCapture(e.pointerId);
    if (g && dragBounds) {
      useObjectsStore.getState().update(object.id, { bounds: dragBounds });
    }
    setDragBounds(null);
  };

  const effectiveBounds = dragBounds ?? liveBounds ?? object.bounds;
  const r = viewport ? rectToViewport(viewport, effectiveBounds) : { x: 0, y: 0, width: 0, height: 0 };
  const scale = viewport?.scale ?? 1;
  const fontSizePx = object.fontSize * scale;
  const lineHeightPx = fontSizePx * object.lineHeight;
  const isLowConfidence = object.source === 'ocr' && object.confidence !== undefined && object.confidence < LOW_CONFIDENCE_THRESHOLD;

  return (
    <div
      data-testid={`text-box-${object.id}`}
      onPointerDown={onBorderPointerDown}
      onPointerMove={onBorderPointerMove}
      onPointerUp={onBorderPointerUp}
      onPointerCancel={onBorderPointerUp}
      style={{
        position: 'absolute',
        left: r.x,
        top: r.y,
        width: r.width,
        height: r.height,
        boxSizing: 'border-box',
        padding: BORDER_PX,
        border: selected ? '1.5px solid #2f6fed' : '1.5px solid transparent',
        pointerEvents: interactive ? 'auto' : 'none',
        cursor: interactive ? 'move' : 'default',
      }}
    >
      <div
        ref={editableRef}
        data-testid={`text-box-content-${object.id}`}
        className={isLowConfidence ? 'text-low-confidence' : undefined}
        title={isLowConfidence ? LOW_CONFIDENCE_TOOLTIP : undefined}
        contentEditable={interactive && editing}
        suppressContentEditableWarning
        tabIndex={interactive ? 0 : -1}
        onPointerDown={onTextAreaPointerDown}
        onClick={onTextAreaClick}
        onInput={onInput}
        onKeyDown={onKeyDown}
        onBlur={commit}
        style={{
          width: '100%',
          height: '100%',
          outline: 'none',
          whiteSpace: 'pre-wrap',
          overflow: 'hidden',
          fontFamily: FONT_STACKS[object.fontFamily],
          fontSize: fontSizePx,
          lineHeight: `${lineHeightPx}px`,
          fontWeight: object.bold ? 700 : 400,
          fontStyle: object.italic ? 'italic' : 'normal',
          color: object.color,
          textAlign: object.align,
          opacity: object.opacity,
          cursor: interactive ? (editing ? 'text' : 'pointer') : 'default',
        }}
      >
        {!editing ? object.content : undefined}
      </div>
    </div>
  );
}
