import { useRef, useState } from 'react';
import { ApiError } from '../../api/client';
import { createProjectFromFile } from './useCreateProject';

interface CreateProjectFormProps {
  disabled: boolean;
  disabledReason?: string;
  onCreated: (projectId: string) => void;
}

export function CreateProjectForm({ disabled, disabledReason, onCreated }: CreateProjectFormProps): JSX.Element {
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<File | null>(null);
  const [name, setName] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  function handleFileChange(f: File | null): void {
    setFile(f);
    if (f && !name) {
      setName(f.name.replace(/\.pdf$/i, ''));
    }
  }

  async function handleSubmit(): Promise<void> {
    if (!file) {
      setError('Choose a PDF file first.');
      return;
    }
    if (!name.trim()) {
      setError('Give the project a name.');
      return;
    }
    setError(null);
    setSubmitting(true);
    try {
      const dto = await createProjectFromFile(file, name.trim());
      setFile(null);
      setName('');
      if (fileInputRef.current) fileInputRef.current.value = '';
      onCreated(dto.id);
    } catch (err) {
      if (err instanceof ApiError) {
        setError(describeCreateError(err));
      } else {
        setError(err instanceof Error ? err.message : 'Could not create project.');
      }
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="create-project card">
      <h2>New project</h2>
      {disabled ? (
        <p className="alert-info">{disabledReason ?? 'You have reached your plan limit.'}</p>
      ) : (
        <>
          <label className="field">
            <span>PDF file</span>
            <input
              ref={fileInputRef}
              className="input"
              type="file"
              accept="application/pdf,image/png,image/jpeg"
              onChange={(e) => handleFileChange(e.target.files?.[0] ?? null)}
            />
          </label>
          <label className="field">
            <span>Project name</span>
            <input
              className="input"
              type="text"
              value={name}
              onChange={(e) => setName(e.target.value)}
              maxLength={200}
            />
          </label>
          {error && (
            <p className="alert-error" role="alert">
              {error}
            </p>
          )}
          <button className="btn btn-primary" onClick={handleSubmit} disabled={submitting}>
            {submitting ? 'Uploading…' : 'Create project'}
          </button>
        </>
      )}
    </div>
  );
}

function describeCreateError(err: ApiError): string {
  switch (err.code) {
    case 'LIMIT_EXCEEDED':
      return 'You have reached a plan limit (projects, size, or pages). Upgrade to Premium for more room.';
    case 'INVALID_PDF':
      return 'That file could not be read as a PDF (it may be encrypted or corrupted).';
    case 'PAYLOAD_TOO_LARGE':
      return 'That file is too large for your plan.';
    default:
      return err.message;
  }
}
