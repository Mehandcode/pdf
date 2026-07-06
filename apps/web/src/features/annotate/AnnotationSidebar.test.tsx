import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { Annotation } from '@pdfsuite/shared';
import { useAnnotationsStore } from '../../stores/annotations';
import { AnnotationSidebar } from './AnnotationSidebar';

function annot(over: Partial<Annotation>): Annotation {
  return {
    id: crypto.randomUUID(),
    page: 0,
    author: 'Alice',
    timestamp: '2026-07-04T10:00:00.000Z',
    tool: 'pen',
    pointsOrBounds: { type: 'points', points: [{ x: 0, y: 0 }, { x: 1, y: 1 }] },
    color: '#1a1a1e',
    thickness: 2,
    opacity: 1,
    content: null,
    ...over,
  };
}

afterEach(() => {
  cleanup();
  useAnnotationsStore.getState().reset();
});

describe('AnnotationSidebar tool-type filter', () => {
  it('filters rows to the selected type and restores with All', () => {
    const pen = annot({ tool: 'pen' });
    const hi = annot({ tool: 'rect', fill: true, thickness: 0 });
    const rectAnn = annot({ tool: 'rect', fill: false, thickness: 2 });
    useAnnotationsStore.setState({ annotations: [pen, hi, rectAnn], pages: [], selection: [] });

    render(<AnnotationSidebar onNavigate={vi.fn()} maxAnnotations={null} />);
    expect(screen.getAllByTestId('annotation-row')).toHaveLength(3);

    fireEvent.click(screen.getByTitle('Show only Highlight (box) annotations.'));
    const filtered = screen.getAllByTestId('annotation-row');
    expect(filtered).toHaveLength(1);
    expect(filtered[0].textContent).toContain('Highlight (box)');

    fireEvent.click(screen.getByTestId('type-chip-all'));
    expect(screen.getAllByTestId('annotation-row')).toHaveLength(3);
  });

  it('renders a chip per distinct kind with counts', () => {
    useAnnotationsStore.setState({
      annotations: [annot({ tool: 'pen' }), annot({ tool: 'pen' }), annot({ tool: 'comment', content: 'x' })],
      pages: [],
      selection: [],
    });
    render(<AnnotationSidebar onNavigate={vi.fn()} maxAnnotations={null} />);
    const chips = screen.getAllByTestId('type-chip');
    expect(chips).toHaveLength(2); // pen, comment
    expect(chips[0].textContent).toContain('Pen');
    expect(chips[0].textContent).toContain('2');
  });
});
