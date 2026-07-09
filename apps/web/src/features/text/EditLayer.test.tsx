// EditLayer/TextBox behavioral tests (Task 7). Covers the px math (position/scale from a fake
// viewport), the single-update commit contract (blur/Esc), empty-new-box discard, border-drag move,
// click-to-create, and store undo after a committed edit — per the task brief's test list.
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { ViewportLike } from '@pdfsuite/pdf-engine';
import type { TextObject } from '@pdfsuite/shared';
import { useObjectsStore } from '../../stores/objects';
import { EditLayer } from './EditLayer';

// jsdom has no PointerEvent constructor (see ObjectLayer.test.tsx precedent) — polyfill it as a
// MouseEvent plus `pointerId`, and stub the pointer-capture API TextBox's border-drag gesture calls.
class PointerEventPolyfill extends MouseEvent {
  public readonly pointerId: number;
  constructor(type: string, params: MouseEventInit & { pointerId?: number } = {}) {
    super(type, params);
    this.pointerId = params.pointerId ?? 0;
  }
}

beforeAll(() => {
  globalThis.PointerEvent = PointerEventPolyfill as unknown as typeof PointerEvent;
  Element.prototype.setPointerCapture = () => undefined;
  Element.prototype.releasePointerCapture = () => undefined;
});

/** Identity-scale, unrotated viewport: PDF is lower-left/y-up, viewport is top-left/y-down. */
function makeViewport(pageWidth: number, pageHeight: number, scale = 1): ViewportLike {
  return {
    width: pageWidth * scale,
    height: pageHeight * scale,
    scale,
    rotation: 0,
    convertToPdfPoint: (vx, vy) => [vx / scale, pageHeight - vy / scale],
    convertToViewportPoint: (px, py) => [px * scale, pageHeight - py * scale],
  };
}

const PAGE_SIZE = { width: 600, height: 800, intrinsicRotation: 0 as const };

function textObj(over: Partial<TextObject> = {}): TextObject {
  return {
    id: 't1',
    type: 'text',
    page: 0,
    bounds: { x: 40, y: 700, width: 160, height: 20 }, // top = 720
    content: 'hello',
    fontFamily: 'sans',
    fontSize: 14,
    bold: false,
    italic: false,
    color: '#111111',
    align: 'left',
    lineHeight: 1.2,
    opacity: 1,
    source: 'manual',
    ...over,
  };
}

afterEach(() => {
  cleanup();
  useObjectsStore.getState().reset();
});

function renderLayer(interactive: boolean, viewport: ViewportLike | null = makeViewport(PAGE_SIZE.width, PAGE_SIZE.height)) {
  render(
    <EditLayer
      pageIndex={0}
      pageSize={PAGE_SIZE}
      viewport={viewport}
      cssWidth={PAGE_SIZE.width}
      cssHeight={PAGE_SIZE.height}
      interactive={interactive}
    />,
  );
}

describe('EditLayer positioning (px math)', () => {
  it('positions a TextBox from the viewport transform, PDF points -> viewport px', () => {
    useObjectsStore.getState().hydrate([textObj({ id: 'a', bounds: { x: 40, y: 700, width: 160, height: 20 } })]);
    renderLayer(false);
    const box = screen.getByTestId('text-box-a');
    // viewport (scale 1, pageHeight 800): top-left viewport y = pageHeight - (bounds.y + bounds.height) = 800-720=80
    expect(box.style.left).toBe('40px');
    expect(box.style.top).toBe('80px');
    expect(box.style.width).toBe('160px');
    expect(box.style.height).toBe('20px');
  });

  it('scales font size and box geometry by the viewport scale', () => {
    useObjectsStore.getState().hydrate([textObj({ id: 'a', fontSize: 10, bounds: { x: 0, y: 0, width: 100, height: 50 } })]);
    renderLayer(false, makeViewport(PAGE_SIZE.width, PAGE_SIZE.height, 2));
    const box = screen.getByTestId('text-box-a');
    expect(box.style.width).toBe('200px'); // 100pt * scale 2
    expect(box.style.height).toBe('100px');
    const content = screen.getByTestId('text-box-content-a');
    expect(content.style.fontSize).toBe('20px'); // 10pt * scale 2
  });
});

describe('TextBox selection', () => {
  it('pointerdown on the text area selects the object in the objects store', () => {
    useObjectsStore.getState().hydrate([textObj({ id: 'a' })]);
    renderLayer(true);
    const content = screen.getByTestId('text-box-content-a');

    fireEvent.pointerDown(content, { clientX: 50, clientY: 90, button: 0, pointerId: 1 });

    expect(useObjectsStore.getState().selectedId).toBe('a');
  });

  it('pointerdown on the border also selects the object', () => {
    useObjectsStore.getState().hydrate([textObj({ id: 'a', bounds: { x: 40, y: 700, width: 160, height: 20 } })]);
    renderLayer(true);
    const box = screen.getByTestId('text-box-a');

    fireEvent.pointerDown(box, { clientX: 41, clientY: 81, button: 0, pointerId: 1 });
    fireEvent.pointerUp(box, { clientX: 41, clientY: 81, pointerId: 1 });

    expect(useObjectsStore.getState().selectedId).toBe('a');
  });
});

describe('TextBox commit contract', () => {
  it('typing then blur emits exactly ONE store update with the new content', () => {
    useObjectsStore.getState().hydrate([textObj({ id: 'a', content: 'hello' })]);
    renderLayer(true);
    const content = screen.getByTestId('text-box-content-a');

    fireEvent.click(content); // enters edit mode (working copy)
    expect(content.getAttribute('contenteditable')).toBe('true');

    let updateCalls = 0;
    const unsub = useObjectsStore.subscribe(() => {
      updateCalls += 1;
    });
    content.textContent = 'hello world';
    fireEvent.input(content);
    fireEvent.blur(content);
    unsub();

    expect(updateCalls).toBe(1);
    const updated = useObjectsStore.getState().objects[0];
    if (updated.type !== 'text') throw new Error('expected text');
    expect(updated.content).toBe('hello world');
  });

  it('Esc commits through the same single-update path', () => {
    useObjectsStore.getState().hydrate([textObj({ id: 'a', content: 'hello' })]);
    renderLayer(true);
    const content = screen.getByTestId('text-box-content-a');

    fireEvent.click(content);
    content.textContent = 'edited via esc';
    fireEvent.input(content);
    fireEvent.keyDown(content, { key: 'Escape' });

    const updated = useObjectsStore.getState().objects[0];
    if (updated.type !== 'text') throw new Error('expected text');
    expect(updated.content).toBe('edited via esc');
    expect(content.getAttribute('contenteditable')).toBe('false');
  });

  it('Enter inserts a newline and grows the box height by one line, top edge fixed', () => {
    useObjectsStore.getState().hydrate([textObj({ id: 'a', content: '', fontSize: 10, lineHeight: 2, bounds: { x: 0, y: 100, width: 160, height: 20 } })]);
    renderLayer(true);
    const content = screen.getByTestId('text-box-content-a');
    const box = screen.getByTestId('text-box-a');

    fireEvent.click(content);
    content.textContent = 'line one';
    fireEvent.input(content);
    fireEvent.keyDown(content, { key: 'Enter' });
    content.textContent = 'line one\nline two';
    fireEvent.input(content);
    fireEvent.blur(content);

    const updated = useObjectsStore.getState().objects[0];
    if (updated.type !== 'text') throw new Error('expected text');
    expect(updated.content).toBe('line one\nline two');
    // one extra line beyond the initial 1 -> +fontSize*lineHeight = +20 height, top (y+height=120) fixed
    expect(updated.bounds.height).toBeCloseTo(40);
    expect(updated.bounds.y + updated.bounds.height).toBeCloseTo(120);
    void box; // geometry re-checked at commit time via the store, not the (already-unmounted-state) DOM
  });

  it('Enter inserts the newline AT THE CARET (mid-text), not appended at the end', () => {
    useObjectsStore.getState().hydrate([textObj({ id: 'a', content: 'ab' })]);
    renderLayer(true);
    const content = screen.getByTestId('text-box-content-a');

    fireEvent.click(content); // begin editing; the effect writes 'ab' into the DOM

    // Place the caret between 'a' and 'b'.
    const textNode = content.firstChild as Text;
    const range = document.createRange();
    range.setStart(textNode, 1);
    range.collapse(true);
    const sel = window.getSelection();
    if (!sel) throw new Error('jsdom selection unavailable');
    sel.removeAllRanges();
    sel.addRange(range);

    fireEvent.keyDown(content, { key: 'Enter' });
    expect(content.textContent).toBe('a\nb'); // working copy split at the caret

    fireEvent.blur(content);
    const updated = useObjectsStore.getState().objects[0];
    if (updated.type !== 'text') throw new Error('expected text');
    expect(updated.content).toBe('a\nb');
  });

  it('an empty NEW box discards itself (remove) instead of committing on blur', () => {
    useObjectsStore.getState().hydrate([textObj({ id: 'a', content: '', source: 'manual' })]);
    renderLayer(true);
    const content = screen.getByTestId('text-box-content-a');

    fireEvent.click(content);
    fireEvent.blur(content); // never typed anything

    expect(useObjectsStore.getState().objects).toHaveLength(0);
  });

  it('clearing a POPULATED box to empty then blurring REMOVES it, as one undoable step', () => {
    useObjectsStore.getState().hydrate([textObj({ id: 'a', content: 'was not empty' })]);
    renderLayer(true);
    const content = screen.getByTestId('text-box-content-a');

    fireEvent.click(content);
    content.textContent = '';
    fireEvent.input(content);

    let storeWrites = 0;
    const unsub = useObjectsStore.subscribe(() => {
      storeWrites += 1;
    });
    fireEvent.blur(content);
    unsub();

    expect(storeWrites).toBe(1); // exactly one store mutation = one undo step
    expect(useObjectsStore.getState().objects).toHaveLength(0);

    useObjectsStore.getState().undo();
    const restored = useObjectsStore.getState().objects[0];
    if (restored.type !== 'text') throw new Error('expected text');
    expect(restored.content).toBe('was not empty');
  });

  it('whitespace/zero-width-only content also counts as empty (removed on commit)', () => {
    useObjectsStore.getState().hydrate([textObj({ id: 'a', content: 'real content' })]);
    renderLayer(true);
    const content = screen.getByTestId('text-box-content-a');

    fireEvent.click(content);
    content.textContent = ' ​\n﻿ '; // space + ZWSP + newline + BOM + space
    fireEvent.input(content);
    fireEvent.blur(content);

    expect(useObjectsStore.getState().objects).toHaveLength(0);
  });

  it('is not editable/focusable when the text tool is not active', () => {
    useObjectsStore.getState().hydrate([textObj({ id: 'a' })]);
    renderLayer(false);
    const content = screen.getByTestId('text-box-content-a');
    expect(content.getAttribute('contenteditable')).toBe('false');
    expect(content.getAttribute('tabindex')).toBe('-1');
  });
});

describe('store undo after a committed text edit', () => {
  it('restores the previous content', () => {
    useObjectsStore.getState().hydrate([textObj({ id: 'a', content: 'original' })]);
    renderLayer(true);
    const content = screen.getByTestId('text-box-content-a');

    fireEvent.click(content);
    content.textContent = 'changed';
    fireEvent.input(content);
    fireEvent.blur(content);
    const afterEdit = useObjectsStore.getState().objects[0];
    if (afterEdit.type !== 'text') throw new Error('expected text');
    expect(afterEdit.content).toBe('changed');

    useObjectsStore.getState().undo();
    const afterUndo = useObjectsStore.getState().objects[0];
    if (afterUndo.type !== 'text') throw new Error('expected text');
    expect(afterUndo.content).toBe('original');
  });
});

describe('border drag moves the box', () => {
  it('emits exactly one update with translated bounds on release', () => {
    useObjectsStore.getState().hydrate([textObj({ id: 'a', bounds: { x: 40, y: 700, width: 160, height: 20 } })]);
    renderLayer(true);
    const box = screen.getByTestId('text-box-a');

    fireEvent.pointerDown(box, { clientX: 50, clientY: 90, button: 0, pointerId: 1 });
    fireEvent.pointerMove(box, { clientX: 70, clientY: 110, pointerId: 1 }); // +20,+20 viewport px
    fireEvent.pointerUp(box, { clientX: 70, clientY: 110, pointerId: 1 });

    const updated = useObjectsStore.getState().objects[0];
    // viewport y-down vs PDF y-up: +20px down -> -20pt in PDF y.
    expect(updated.bounds).toEqual({ x: 60, y: 680, width: 160, height: 20 });
  });

  it('clicking the text area itself does not start a move gesture', () => {
    useObjectsStore.getState().hydrate([textObj({ id: 'a', bounds: { x: 40, y: 700, width: 160, height: 20 } })]);
    renderLayer(true);
    const content = screen.getByTestId('text-box-content-a');

    fireEvent.pointerDown(content, { clientX: 50, clientY: 90, button: 0, pointerId: 1 });
    fireEvent.pointerMove(content, { clientX: 70, clientY: 110, pointerId: 1 });
    fireEvent.pointerUp(content, { clientX: 70, clientY: 110, pointerId: 1 });

    // No move should have been committed — bounds untouched.
    expect(useObjectsStore.getState().objects[0].bounds).toEqual({ x: 40, y: 700, width: 160, height: 20 });
  });
});

describe('low-confidence OCR hint (Task 9)', () => {
  it('applies the dotted-underline class + tooltip when source is ocr and confidence < 0.6', () => {
    useObjectsStore.getState().hydrate([textObj({ id: 'a', source: 'ocr', confidence: 0.42 })]);
    renderLayer(false);
    const content = screen.getByTestId('text-box-content-a');
    expect(content.className).toContain('text-low-confidence');
    expect(content.title).toBe('Low OCR confidence — click to correct');
  });

  it('does NOT apply the hint at or above the 0.6 threshold', () => {
    useObjectsStore.getState().hydrate([textObj({ id: 'a', source: 'ocr', confidence: 0.6 })]);
    renderLayer(false);
    const content = screen.getByTestId('text-box-content-a');
    expect(content.className).not.toContain('text-low-confidence');
    expect(content.title).toBe('');
  });

  it('does NOT apply the hint to manual (non-OCR) text, regardless of confidence field', () => {
    useObjectsStore.getState().hydrate([textObj({ id: 'a', source: 'manual' })]);
    renderLayer(false);
    const content = screen.getByTestId('text-box-content-a');
    expect(content.className).not.toContain('text-low-confidence');
  });
});

describe('click empty space with the text tool active', () => {
  it('creates a manual text object and focuses it for editing', () => {
    renderLayer(true);
    const layer = screen.getByTestId('edit-layer-0');

    fireEvent.pointerDown(layer, { clientX: 100, clientY: 200, button: 0, pointerId: 1 });

    const objects = useObjectsStore.getState().objects;
    expect(objects).toHaveLength(1);
    expect(objects[0].type).toBe('text');
    if (objects[0].type !== 'text') throw new Error('expected text');
    expect(objects[0].source).toBe('manual');
    expect(useObjectsStore.getState().selectedId).toBe(objects[0].id);

    const content = screen.getByTestId(`text-box-content-${objects[0].id}`);
    expect(content.getAttribute('contenteditable')).toBe('true'); // auto-focused into edit mode
  });

  it('does not create a new object when not interactive', () => {
    renderLayer(false);
    const layer = screen.getByTestId('edit-layer-0');
    fireEvent.pointerDown(layer, { clientX: 100, clientY: 200, button: 0, pointerId: 1 });
    expect(useObjectsStore.getState().objects).toHaveLength(0);
  });
});
