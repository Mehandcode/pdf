// One compare side's document picker (02-export-compare.md §6.1): a saved project's source
// document, or a local file (never uploaded — compare is purely client-side, foundation P1/P2).
import { useCallback, useEffect, useState } from 'react';
import type { DocumentRefDTO, ProjectSummaryDTO } from '@pdfsuite/shared';
import { projectsApi } from '../../api/client';
import { useCompareStore, type CompareSideKey } from '../../stores/compare';

export interface DocumentPickerProps {
  side: CompareSideKey;
  label: string;
}

export function DocumentPicker({ side, label }: DocumentPickerProps): JSX.Element {
  const sideState = useCompareStore((s) => s[side]);
  const loadLocalFile = useCompareStore((s) => s.loadLocalFile);
  const loadProjectDocument = useCompareStore((s) => s.loadProjectDocument);
  const clearSide = useCompareStore((s) => s.clearSide);
  const setRangeInput = useCompareStore((s) => s.setRangeInput);

  const [mode, setMode] = useState<'project' | 'local'>('local');
  const [projects, setProjects] = useState<ProjectSummaryDTO[]>([]);
  const [selectedProject, setSelectedProject] = useState<string>('');
  const [documents, setDocuments] = useState<DocumentRefDTO[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (mode !== 'project') return;
    projectsApi.list().then(
      (res) => setProjects(res.projects),
      () => setError('Could not load your projects.'),
    );
  }, [mode]);

  const onSelectProject = useCallback((projectId: string) => {
    setSelectedProject(projectId);
    setDocuments([]);
    if (!projectId) return;
    void projectsApi.get(projectId).then(
      (dto) => setDocuments(dto.documents),
      () => setError('Could not load that project.'),
    );
  }, []);

  const onPickDocument = useCallback(
    async (doc: DocumentRefDTO) => {
      setBusy(true);
      setError(null);
      try {
        await loadProjectDocument(side, selectedProject, doc.id, doc.filename);
      } catch {
        setError('Could not load that document.');
      } finally {
        setBusy(false);
      }
    },
    [loadProjectDocument, side, selectedProject],
  );

  const onFileChange = useCallback(
    async (e: React.ChangeEvent<HTMLInputElement>) => {
      const file = e.target.files?.[0];
      if (!file) return;
      setBusy(true);
      setError(null);
      try {
        await loadLocalFile(side, file);
      } catch {
        setError('Could not read that PDF.');
      } finally {
        setBusy(false);
      }
    },
    [loadLocalFile, side],
  );

  if (sideState.documentId) {
    return (
      <div className="card compare-side-card" data-testid={`compare-side-${side}-loaded`}>
        <div className="navbar-group">
          <strong>Side {label}</strong>
          <span className="navbar-spacer" />
          <button type="button" className="btn btn-small" onClick={() => clearSide(side)}>
            Change
          </button>
        </div>
        <p className="muted" title={sideState.label}>
          {sideState.label} — {sideState.pageCount} page{sideState.pageCount === 1 ? '' : 's'}
        </p>
        <div className="field">
          <span>Pages to compare</span>
          <input
            className="input"
            placeholder={`All (1-${sideState.pageCount})`}
            value={sideState.rangeInput}
            onChange={(e) => setRangeInput(side, e.target.value)}
            aria-label={`Side ${label} page range`}
          />
        </div>
      </div>
    );
  }

  return (
    <div className="card compare-side-card" data-testid={`compare-side-${side}-picker`}>
      <strong>Side {label}</strong>
      <div className="navbar-group">
        <label>
          <input type="radio" checked={mode === 'local'} onChange={() => setMode('local')} /> Local file
        </label>
        <label>
          <input type="radio" checked={mode === 'project'} onChange={() => setMode('project')} /> Saved project
        </label>
      </div>

      {mode === 'local' && (
        <input type="file" accept="application/pdf" disabled={busy} onChange={(e) => void onFileChange(e)} />
      )}

      {mode === 'project' && (
        <>
          <select className="input" value={selectedProject} onChange={(e) => onSelectProject(e.target.value)} disabled={busy}>
            <option value="">Choose a project…</option>
            {projects.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
          {documents.length > 0 && (
            <select className="input" disabled={busy} onChange={(e) => { const doc = documents.find((d) => d.id === e.target.value); if (doc) void onPickDocument(doc); }} defaultValue="">
              <option value="" disabled>
                Choose a document…
              </option>
              {documents.map((d) => (
                <option key={d.id} value={d.id}>
                  {d.filename} ({d.pageCount}p)
                </option>
              ))}
            </select>
          )}
        </>
      )}
      {busy && <p className="muted">Loading…</p>}
      {error && (
        <p className="alert-error" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}
