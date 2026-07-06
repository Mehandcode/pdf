// In-app Find bar (WS1 S6). Compact bar docked under the navbar: query input, "n of m" count,
// prev/next, close. Search results live in the viewer store; this component displays and steps
// them, and jumps the viewer to the active match's page. Ephemeral — nothing is saved.
import { useEffect, useRef } from 'react';
import { useViewerStore } from '../../stores/viewer';

export interface FindBarProps {
  /** Jump-navigate the viewer to a page (jump-class navigation). */
  onJump: (page: number) => void;
}

export function FindBar({ onJump }: FindBarProps): JSX.Element | null {
  const open = useViewerStore((s) => s.findOpen);
  const query = useViewerStore((s) => s.findQuery);
  const matches = useViewerStore((s) => s.findMatches);
  const activeIndex = useViewerStore((s) => s.findActiveIndex);
  const setFindQuery = useViewerStore((s) => s.setFindQuery);
  const stepFind = useViewerStore((s) => s.stepFind);
  const closeFind = useViewerStore((s) => s.closeFind);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (open) inputRef.current?.focus();
  }, [open]);

  // Scroll to the active match's page whenever it changes.
  const active = activeIndex >= 0 ? matches[activeIndex] : null;
  const activePage = active ? active.page : -1;
  useEffect(() => {
    if (activePage >= 0) onJump(activePage);
  }, [activePage, onJump]);

  if (!open) return null;

  const total = matches.length;
  const hasQuery = query.trim().length > 0;
  const countLabel = !hasQuery ? '' : total === 0 ? 'No matches' : `${activeIndex + 1} of ${total}`;

  return (
    <div className="find-bar" role="search" aria-label="Find in document">
      <input
        ref={inputRef}
        className="input find-input"
        type="search"
        placeholder="Find in document"
        value={query}
        title="Search the document text."
        aria-label="Find in document"
        onChange={(e) => setFindQuery(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            e.preventDefault();
            stepFind(e.shiftKey ? -1 : 1);
          } else if (e.key === 'Escape') {
            e.preventDefault();
            closeFind();
          }
        }}
        data-testid="find-input"
      />
      <span className="find-count muted" role="status" aria-live="polite" data-testid="find-count">
        {countLabel}
      </span>
      <button
        type="button"
        className="btn btn-small"
        onClick={() => stepFind(-1)}
        disabled={total === 0}
        title="Previous match (Shift+Enter)."
        aria-label="Previous match"
      >
        ↑
      </button>
      <button
        type="button"
        className="btn btn-small"
        onClick={() => stepFind(1)}
        disabled={total === 0}
        title="Next match (Enter)."
        aria-label="Next match"
      >
        ↓
      </button>
      <button
        type="button"
        className="btn btn-small"
        onClick={closeFind}
        title="Close find (Esc)."
        aria-label="Close find"
        data-testid="find-close"
      >
        ✕
      </button>
    </div>
  );
}
