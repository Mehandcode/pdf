import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { ProjectSummaryDTO } from '@pdfsuite/shared';
import { RecentFiles } from './RecentFiles';

afterEach(cleanup);

function summary(id: string, over: Partial<ProjectSummaryDTO> = {}): ProjectSummaryDTO {
  return {
    id,
    name: over.name ?? id,
    pageCount: over.pageCount ?? 1,
    annotationCount: over.annotationCount ?? 0,
    createdAt: over.createdAt ?? '2026-01-01T00:00:00.000Z',
    updatedAt: over.updatedAt ?? '2026-01-01T00:00:00.000Z',
    lastOpenedAt: 'lastOpenedAt' in over ? (over.lastOpenedAt ?? null) : null,
  };
}

describe('RecentFiles', () => {
  it('shows the empty state when there are no projects', () => {
    render(<RecentFiles projects={[]} onOpen={vi.fn()} />);
    expect(screen.getByText('Documents you open will appear here.')).toBeTruthy();
  });

  it('renders at most 6 cards, most-recent first', () => {
    const projects = Array.from({ length: 8 }, (_, i) =>
      summary(`p${i}`, { name: `Doc ${i}`, lastOpenedAt: `2026-07-0${i + 1}T00:00:00.000Z` }),
    );
    render(<RecentFiles projects={projects} onOpen={vi.fn()} />);
    const cards = screen.getAllByTestId('recent-card');
    expect(cards).toHaveLength(6);
    // Highest lastOpenedAt (p7 = Jul 8) first.
    expect(cards[0].textContent).toContain('Doc 7');
    expect(cards[5].textContent).toContain('Doc 2');
  });

  it('calls onOpen with the project id when a card is clicked', () => {
    const onOpen = vi.fn();
    render(<RecentFiles projects={[summary('abc', { name: 'Contract' })]} onOpen={onOpen} />);
    fireEvent.click(screen.getByTestId('recent-card'));
    expect(onOpen).toHaveBeenCalledWith('abc');
  });

  it('labels never-opened projects with "Updated", opened ones with "Opened"', () => {
    render(
      <RecentFiles
        projects={[
          summary('opened', { name: 'Opened', lastOpenedAt: new Date().toISOString() }),
          summary('fresh', { name: 'Fresh', lastOpenedAt: null, updatedAt: new Date().toISOString() }),
        ]}
        onOpen={vi.fn()}
      />,
    );
    const cards = screen.getAllByTestId('recent-card');
    const opened = cards.find((c) => c.textContent?.includes('Opened') && c.textContent?.includes('Opened'));
    expect(opened).toBeTruthy();
    expect(cards.some((c) => c.textContent?.includes('Updated'))).toBe(true);
  });
});
