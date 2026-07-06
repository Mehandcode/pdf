import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { useViewerStore } from '../../stores/viewer';
import { FindBar } from './FindBar';
import type { FindHit } from './findController';

function hit(page: number): FindHit {
  return { page, rects: [], itemIndex: 0, charOffset: 0 };
}

afterEach(() => {
  cleanup();
  useViewerStore.getState().reset();
});

describe('FindBar', () => {
  it('renders nothing when find is closed', () => {
    const { container } = render(<FindBar onJump={vi.fn()} />);
    expect(container.firstChild).toBeNull();
  });

  it('shows "n of m" and steps through matches, jumping to each match page', () => {
    const onJump = vi.fn();
    useViewerStore.setState({ findOpen: true, findQuery: 'the', findMatches: [hit(0), hit(2)], findActiveIndex: 0 });
    render(<FindBar onJump={onJump} />);
    expect(screen.getByTestId('find-count').textContent).toBe('1 of 2');
    expect(onJump).toHaveBeenCalledWith(0);

    fireEvent.click(screen.getByLabelText('Next match'));
    expect(screen.getByTestId('find-count').textContent).toBe('2 of 2');
    expect(onJump).toHaveBeenLastCalledWith(2);
  });

  it('shows "No matches" for a non-empty query with no hits', () => {
    useViewerStore.setState({ findOpen: true, findQuery: 'zzz', findMatches: [], findActiveIndex: -1 });
    render(<FindBar onJump={vi.fn()} />);
    expect(screen.getByTestId('find-count').textContent).toBe('No matches');
  });

  it('closes on the ✕ button (clearing find state)', () => {
    useViewerStore.setState({ findOpen: true, findQuery: 'x', findMatches: [hit(0)], findActiveIndex: 0 });
    render(<FindBar onJump={vi.fn()} />);
    fireEvent.click(screen.getByTestId('find-close'));
    expect(useViewerStore.getState().findOpen).toBe(false);
    expect(useViewerStore.getState().findMatches).toEqual([]);
  });
});
