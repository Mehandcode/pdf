import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { TextObject } from '@pdfsuite/shared';
import { useObjectsStore } from '../../stores/objects';
import { TextPropertiesPanel } from './TextPropertiesPanel';

function textObj(over: Partial<TextObject> = {}): TextObject {
  return {
    id: 't1',
    type: 'text',
    page: 0,
    bounds: { x: 0, y: 0, width: 160, height: 20 },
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

describe('TextPropertiesPanel', () => {
  it('changing font family writes one store update', () => {
    const obj = textObj();
    useObjectsStore.getState().hydrate([obj]);
    render(<TextPropertiesPanel object={obj} />);

    fireEvent.change(screen.getByLabelText('Font family'), { target: { value: 'serif' } });
    expect(useObjectsStore.getState().objects[0]).toMatchObject({ fontFamily: 'serif' });
  });

  it('changing font size commits ON BLUR (working-copy dance), not per change event', () => {
    const obj = textObj();
    useObjectsStore.getState().hydrate([obj]);
    render(<TextPropertiesPanel object={obj} />);

    const input = screen.getByLabelText('Font size');
    fireEvent.change(input, { target: { value: '24' } });
    // Not committed yet — the draft is local until blur/Enter.
    expect(useObjectsStore.getState().objects[0]).toMatchObject({ fontSize: 14 });

    fireEvent.blur(input);
    expect(useObjectsStore.getState().objects[0]).toMatchObject({ fontSize: 24 });
  });

  it('Enter commits the font size too', () => {
    const obj = textObj();
    useObjectsStore.getState().hydrate([obj]);
    render(<TextPropertiesPanel object={obj} />);

    const input = screen.getByLabelText('Font size');
    fireEvent.change(input, { target: { value: '32' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(useObjectsStore.getState().objects[0]).toMatchObject({ fontSize: 32 });
  });

  it('a multi-keystroke size adjustment lands as ONE undo entry (undo once restores the original)', () => {
    const obj = textObj({ fontSize: 14 });
    useObjectsStore.getState().hydrate([obj]);
    render(<TextPropertiesPanel object={obj} />);

    const input = screen.getByLabelText('Font size');
    // Simulate typing "1", "12", "128" — three change events, one commit.
    fireEvent.change(input, { target: { value: '1' } });
    fireEvent.change(input, { target: { value: '12' } });
    fireEvent.change(input, { target: { value: '128' } });
    fireEvent.blur(input);

    expect(useObjectsStore.getState().objects[0]).toMatchObject({ fontSize: 128 });
    expect(useObjectsStore.getState().undoStack).toHaveLength(1); // one entry, not three

    useObjectsStore.getState().undo();
    expect(useObjectsStore.getState().objects[0]).toMatchObject({ fontSize: 14 }); // straight back
  });

  it('clamps the committed size to the schema bounds (1..1600)', () => {
    const obj = textObj();
    useObjectsStore.getState().hydrate([obj]);
    render(<TextPropertiesPanel object={obj} />);

    const input = screen.getByLabelText('Font size');
    fireEvent.change(input, { target: { value: '99999' } });
    fireEvent.blur(input);
    expect(useObjectsStore.getState().objects[0]).toMatchObject({ fontSize: 1600 });

    fireEvent.change(input, { target: { value: '0' } });
    fireEvent.blur(input);
    expect(useObjectsStore.getState().objects[0]).toMatchObject({ fontSize: 1 });
  });

  it('an unparseable size reverts on blur without a store write', () => {
    const obj = textObj();
    useObjectsStore.getState().hydrate([obj]);
    render(<TextPropertiesPanel object={obj} />);

    const input = screen.getByLabelText('Font size');
    fireEvent.change(input, { target: { value: '' } });
    fireEvent.blur(input);
    expect(useObjectsStore.getState().objects[0]).toMatchObject({ fontSize: 14 });
    expect(useObjectsStore.getState().undoStack).toHaveLength(0);
  });

  it('changing color writes an update', () => {
    const obj = textObj();
    useObjectsStore.getState().hydrate([obj]);
    render(<TextPropertiesPanel object={obj} />);

    fireEvent.change(screen.getByLabelText('Text color'), { target: { value: '#ff0000' } });
    expect(useObjectsStore.getState().objects[0]).toMatchObject({ color: '#ff0000' });
  });

  it('toggling bold and italic each write one update', () => {
    const obj = textObj();
    useObjectsStore.getState().hydrate([obj]);
    render(<TextPropertiesPanel object={obj} />);

    fireEvent.click(screen.getByLabelText('Bold'));
    expect(useObjectsStore.getState().objects[0]).toMatchObject({ bold: true });

    fireEvent.click(screen.getByLabelText('Italic'));
    expect(useObjectsStore.getState().objects[0]).toMatchObject({ bold: true, italic: true });
  });

  it('clicking an align button writes an update', () => {
    const obj = textObj();
    useObjectsStore.getState().hydrate([obj]);
    render(<TextPropertiesPanel object={obj} />);

    fireEvent.click(screen.getByLabelText('Align center'));
    expect(useObjectsStore.getState().objects[0]).toMatchObject({ align: 'center' });
  });

  it('undo after a property change restores the previous value', () => {
    const obj = textObj({ bold: false });
    useObjectsStore.getState().hydrate([obj]);
    render(<TextPropertiesPanel object={obj} />);

    fireEvent.click(screen.getByLabelText('Bold'));
    expect(useObjectsStore.getState().objects[0]).toMatchObject({ bold: true });

    useObjectsStore.getState().undo();
    expect(useObjectsStore.getState().objects[0]).toMatchObject({ bold: false });
  });
});
