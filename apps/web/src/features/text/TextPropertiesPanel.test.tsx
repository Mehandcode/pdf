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

  it('changing font size writes an update', () => {
    const obj = textObj();
    useObjectsStore.getState().hydrate([obj]);
    render(<TextPropertiesPanel object={obj} />);

    fireEvent.change(screen.getByLabelText('Font size'), { target: { value: '24' } });
    expect(useObjectsStore.getState().objects[0]).toMatchObject({ fontSize: 24 });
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
