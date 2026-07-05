import { Link } from 'react-router-dom';

// PLACEHOLDER for the /compare route (Phase 3C — Stage 6, docs/architecture/02-export-compare.md).
export function ComparePage(): JSX.Element {
  return (
    <div className="page-shell">
      <header className="topbar">
        <Link className="btn btn-small" to="/dashboard">
          ← Dashboard
        </Link>
        <h1>Compare</h1>
      </header>
      <main className="page-content">
        <div className="card editor-placeholder">
          <p className="alert-info">Document compare — coming in the next build phase.</p>
        </div>
      </main>
    </div>
  );
}
