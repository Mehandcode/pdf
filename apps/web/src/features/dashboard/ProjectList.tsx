import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import type { ProjectSummaryDTO } from '@pdfsuite/shared';
import { projectsApi } from '../../api/client';

interface ProjectListProps {
  projects: ProjectSummaryDTO[];
  onChanged: () => void;
}

export function ProjectList({ projects, onChanged }: ProjectListProps): JSX.Element {
  const navigate = useNavigate();
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  if (projects.length === 0) {
    return (
      <div className="empty-state card">
        <p>No projects yet. Upload a PDF above to get started.</p>
      </div>
    );
  }

  async function handleCopy(project: ProjectSummaryDTO): Promise<void> {
    const name = window.prompt('Name for the copy:', `${project.name} (copy)`);
    if (!name) return;
    setBusyId(project.id);
    setError(null);
    try {
      await projectsApi.copy(project.id, name);
      onChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not copy project.');
    } finally {
      setBusyId(null);
    }
  }

  async function handleDelete(project: ProjectSummaryDTO): Promise<void> {
    if (!window.confirm(`Delete "${project.name}"? This cannot be undone.`)) return;
    setBusyId(project.id);
    setError(null);
    try {
      await projectsApi.remove(project.id);
      onChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not delete project.');
    } finally {
      setBusyId(null);
    }
  }

  return (
    <div className="project-list card">
      {error && (
        <p className="alert-error" role="alert">
          {error}
        </p>
      )}
      <table className="table">
        <thead>
          <tr>
            <th>Name</th>
            <th>Pages</th>
            <th>Annotations</th>
            <th>Updated</th>
            <th>Opened</th>
            <th aria-label="Actions" />
          </tr>
        </thead>
        <tbody>
          {projects.map((p) => (
            <tr key={p.id}>
              <td>
                <button
                  className="link-button"
                  onClick={() => navigate(`/project/${p.id}`)}
                  title="Open this project."
                >
                  {p.name}
                </button>
              </td>
              <td>{p.pageCount}</td>
              <td>{p.annotationCount}</td>
              <td>{new Date(p.updatedAt).toLocaleString()}</td>
              <td>{p.lastOpenedAt ? new Date(p.lastOpenedAt).toLocaleString() : '—'}</td>
              <td className="row-actions">
                <button
                  className="btn btn-small"
                  disabled={busyId === p.id}
                  onClick={() => void handleCopy(p)}
                  title="Save a copy under a new name."
                >
                  Save As
                </button>
                <button
                  className="btn btn-small btn-danger"
                  disabled={busyId === p.id}
                  onClick={() => void handleDelete(p)}
                  title="Delete this project permanently."
                >
                  Delete
                </button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
