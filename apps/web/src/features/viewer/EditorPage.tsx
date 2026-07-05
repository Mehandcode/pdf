import { useEffect } from 'react';
import { Link, useParams } from 'react-router-dom';
import { useProjectStore } from '../../stores/project';

// PLACEHOLDER for the /project/:id route (Phase 3B/3C build the real viewer/annotate/organizer/
// export UI here — see docs/architecture/01-frontend-pdf-engine.md). This phase only proves the
// route loads the real project via GET /api/projects/:id and shows its shape.
export function EditorPage(): JSX.Element {
  const { id } = useParams<{ id: string }>();
  const { current, loading, error, load } = useProjectStore();

  useEffect(() => {
    if (id) void load(id);
  }, [id, load]);

  return (
    <div className="page-shell">
      <header className="topbar">
        <Link className="btn btn-small" to="/dashboard">
          ← Dashboard
        </Link>
        <h1>{current?.name ?? 'Project'}</h1>
      </header>

      <main className="page-content">
        {loading && <p>Loading project…</p>}
        {error && (
          <p className="alert-error" role="alert">
            {error}
          </p>
        )}
        {current && (
          <div className="card editor-placeholder">
            <p>
              <strong>{current.pages.length}</strong> page{current.pages.length === 1 ? '' : 's'} ·{' '}
              <strong>{current.annotations.length}</strong> annotation
              {current.annotations.length === 1 ? '' : 's'}
            </p>
            <p className="alert-info">PDF editor — coming in the next build phase.</p>
          </div>
        )}
      </main>
    </div>
  );
}
