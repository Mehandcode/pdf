// EditorPage keyboard routing for the text tool (Task 7 review fix 1). isObjectTool() must treat
// 'text' as an object-model mode so Ctrl+Z / Delete / Escape route to the OBJECTS store (not the
// per-page annotation stacks) while the text tool is active. These tests go through the REAL
// `onKeyDown` handler on `.editor-root` — EditorPage is mounted with the engine loader and
// entitlements API stubbed to never resolve (the keyboard map is registered regardless of load
// state), so what's exercised is the exact routing code the app runs.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import type { TextObject } from '@pdfsuite/shared';
import { useAnnotationsStore } from '../../stores/annotations';
import { useObjectsStore } from '../../stores/objects';
import { useViewerStore } from '../../stores/viewer';
import { EditorPage, isObjectTool } from './EditorPage';

vi.mock('./editorLoader', () => ({
  // Never resolves — the editor stays in its loading state, which still mounts `.editor-root`
  // and its keyboard handler (the part under test).
  loadEditor: vi.fn(() => new Promise(() => undefined)),
}));

vi.mock('../../api/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../api/client')>();
  return {
    ...actual,
    entitlementsApi: { ...actual.entitlementsApi, me: vi.fn(() => new Promise(() => undefined)) },
  };
});

function textObj(id = 'txt1'): TextObject {
  return {
    id,
    type: 'text',
    page: 0,
    bounds: { x: 10, y: 10, width: 160, height: 20 },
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
  };
}

function renderEditor(): HTMLElement {
  render(
    <MemoryRouter initialEntries={['/project/p1']}>
      <Routes>
        <Route path="/project/:id" element={<EditorPage />} />
      </Routes>
    </MemoryRouter>,
  );
  // Any non-input element inside .editor-root works as the keydown target (the handler ignores
  // events originating in inputs/contenteditables); the loading message is always present here.
  return screen.getByTestId('editor-loading');
}

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  useObjectsStore.getState().reset();
  useAnnotationsStore.getState().reset();
  useViewerStore.getState().reset();
});

describe('isObjectTool', () => {
  it("treats 'text' as an object-model tool alongside image/blur/redaction", () => {
    expect(isObjectTool('text')).toBe(true);
    expect(isObjectTool('image')).toBe(true);
    expect(isObjectTool('blur')).toBe(true);
    expect(isObjectTool('redaction')).toBe(true);
    expect(isObjectTool('select')).toBe(false);
    expect(isObjectTool('pen')).toBe(false);
  });
});

describe('EditorPage keyboard routing while the text tool is active', () => {
  it('Ctrl+Z undoes the OBJECTS store (not the annotation stacks)', () => {
    const target = renderEditor();
    useObjectsStore.getState().add(textObj()); // one undoable objects op
    useViewerStore.getState().setActiveTool('text');
    expect(useObjectsStore.getState().objects).toHaveLength(1);

    fireEvent.keyDown(target, { key: 'z', ctrlKey: true });

    expect(useObjectsStore.getState().objects).toHaveLength(0); // objects undo fired
    expect(useObjectsStore.getState().canRedo()).toBe(true);
  });

  it('Delete removes the selected text object', () => {
    const target = renderEditor();
    useObjectsStore.getState().add(textObj()); // add() selects it
    useViewerStore.getState().setActiveTool('text');
    expect(useObjectsStore.getState().selectedId).toBe('txt1');

    fireEvent.keyDown(target, { key: 'Delete' });

    expect(useObjectsStore.getState().objects).toHaveLength(0);
  });

  it('Backspace removes the selected text object too', () => {
    const target = renderEditor();
    useObjectsStore.getState().add(textObj());
    useViewerStore.getState().setActiveTool('text');

    fireEvent.keyDown(target, { key: 'Backspace' });

    expect(useObjectsStore.getState().objects).toHaveLength(0);
  });

  it('Escape deselects the text object (and keeps the text tool active)', () => {
    const target = renderEditor();
    useObjectsStore.getState().add(textObj());
    useViewerStore.getState().setActiveTool('text');
    expect(useObjectsStore.getState().selectedId).toBe('txt1');

    fireEvent.keyDown(target, { key: 'Escape' });

    expect(useObjectsStore.getState().selectedId).toBeNull();
    expect(useObjectsStore.getState().objects).toHaveLength(1); // deselect, not delete
    expect(useViewerStore.getState().activeTool).toBe('text');
  });

  it("the 'o' mnemonic activates the text tool (the toolbar tooltip advertises 'O')", () => {
    const target = renderEditor();
    expect(useViewerStore.getState().activeTool).toBe('select');

    fireEvent.keyDown(target, { key: 'o' });

    expect(useViewerStore.getState().activeTool).toBe('text');
  });

  it('does NOT hijack keys originating inside a contenteditable (typing in a TextBox)', () => {
    renderEditor();
    useObjectsStore.getState().add(textObj());
    useViewerStore.getState().setActiveTool('text');

    // Simulate a keydown whose target is an editable element, as during TextBox editing.
    const editable = document.createElement('div');
    editable.setAttribute('contenteditable', 'true');
    document.querySelector('.editor-root')?.appendChild(editable);
    fireEvent.keyDown(editable, { key: 'Delete' });

    expect(useObjectsStore.getState().objects).toHaveLength(1); // untouched
  });
});
