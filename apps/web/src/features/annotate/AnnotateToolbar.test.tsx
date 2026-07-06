import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { useViewerStore } from '../../stores/viewer';
import { useAnnotationsStore } from '../../stores/annotations';
import { AnnotateToolbar } from './AnnotateToolbar';

afterEach(() => {
  cleanup();
  useViewerStore.getState().reset();
  useAnnotationsStore.getState().reset();
});

function renderToolbar(): void {
  render(<AnnotateToolbar allowedTools={null} onLockedTool={vi.fn()} onSignatureTool={vi.fn()} />);
}

describe('AnnotateToolbar Highlight tool', () => {
  it('renders the Highlight button immediately left of Rectangle', () => {
    renderToolbar();
    const hi = screen.getByTestId('tool-highlight');
    const rect = screen.getByTestId('tool-rect');
    // Highlight precedes Rectangle in DOM order.
    expect(hi.compareDocumentPosition(rect) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('shows color + opacity but NO Width or Filled control when Highlight is active', () => {
    useViewerStore.getState().setActiveTool('highlight');
    renderToolbar();
    expect(screen.queryByText('Opacity')).toBeTruthy();
    expect(screen.queryByText('Width')).toBeNull();
    expect(screen.queryByText('Filled')).toBeNull();
  });

  it('shows Width and Filled for the Rectangle tool', () => {
    useViewerStore.getState().setActiveTool('rect');
    renderToolbar();
    expect(screen.queryByText('Width')).toBeTruthy();
    expect(screen.queryByText('Filled')).toBeTruthy();
  });

  it('renders Undo/Redo as prominent (btn-major) buttons (WS1 S5)', () => {
    renderToolbar();
    expect(screen.getByTestId('undo').className).toContain('btn-major');
    expect(screen.getByTestId('redo').className).toContain('btn-major');
  });
});
