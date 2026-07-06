// Recent Files hero (WS1 S1) — pure presentational component: given the project summaries it
// shows the most-recently-opened documents as one-click cards. No data fetching lives here, so
// it is trivially unit-testable (RecentFiles.test.tsx). Serious-legal look via the existing
// neutral palette + typography, no new colors.
import type { ProjectSummaryDTO } from '@pdfsuite/shared';
import { relativeTime } from '../annotate/sidebarFilters';
import { sortByRecency } from './recent';

const MAX_CARDS = 6;

interface RecentFilesProps {
  projects: readonly ProjectSummaryDTO[];
  onOpen: (id: string) => void;
}

function DocIcon(): JSX.Element {
  // Monochrome document glyph (currentColor) — professional, no emoji.
  return (
    <svg className="recent-card-icon" viewBox="0 0 24 24" aria-hidden="true" focusable="false">
      <path
        fill="none"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinejoin="round"
        d="M6 2.75h7.5L18.25 7.5v13.75H6zM13.25 3v5h5"
      />
    </svg>
  );
}

export function RecentFiles({ projects, onOpen }: RecentFilesProps): JSX.Element {
  const recent = sortByRecency(projects).slice(0, MAX_CARDS);

  return (
    <section className="recent-section" aria-labelledby="recent-heading">
      <h2 id="recent-heading">Recent files</h2>
      {recent.length === 0 ? (
        <div className="empty-state card">
          <p>Documents you open will appear here.</p>
        </div>
      ) : (
        <ul className="recent-grid" role="list">
          {recent.map((p) => (
            <li key={p.id}>
              <button
                type="button"
                className="recent-card"
                onClick={() => onOpen(p.id)}
                title="Reopen this document."
                data-testid="recent-card"
              >
                <DocIcon />
                <span className="recent-card-name">{p.name}</span>
                <span className="recent-card-meta">
                  {p.pageCount} page{p.pageCount === 1 ? '' : 's'}
                </span>
                <span className="recent-card-meta recent-card-when">
                  {p.lastOpenedAt
                    ? `Opened ${relativeTime(p.lastOpenedAt)}`
                    : `Updated ${relativeTime(p.updatedAt)}`}
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
