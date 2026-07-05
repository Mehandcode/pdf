// "Insert pages…" merge picker (01-frontend-pdf-engine.md §11.1): pick a local PDF, upload it as
// a `role='merged'` source document, choose which of its pages to insert (multi-select, "all"),
// and an insertion position — then splice via `pageSequence.insertMerged`. Also exposes "Insert
// blank page" as a one-click convenience through the identical upload+insert path (a synthetic
// blank-page source instead of a user-picked file).
import { useCallback, useMemo, useState } from 'react';
import type { EngineContext } from '../../engine/EngineContext';
import { blankPageBytes } from './blankPage';
import { insertPagesAt, uploadAndRegister } from './insertDocument';

export interface InsertPagesDialogProps {
  engine: EngineContext;
  projectId: string;
  totalPages: number;
  maxPages: number | null;
  onClose(): void;
}

type Step =
  | { kind: 'pick' }
  | { kind: 'uploading' }
  | { kind: 'select'; documentId: string; filename: string; pageCount: number; selected: boolean[] }
  | { kind: 'error'; message: string };

export function InsertPagesDialog({ engine, projectId, totalPages, maxPages, onClose }: InsertPagesDialogProps): JSX.Element {
  const [step, setStep] = useState<Step>({ kind: 'pick' });
  const [position, setPosition] = useState(String(totalPages + 1));

  const doUpload = useCallback(
    async (bytes: Uint8Array, filename: string) => {
      setStep({ kind: 'uploading' });
      try {
        const doc = await uploadAndRegister(engine, projectId, bytes, filename);
        setStep({ kind: 'select', documentId: doc.documentId, filename: doc.filename, pageCount: doc.pageCount, selected: new Array(doc.pageCount).fill(true) as boolean[] });
      } catch (err) {
        setStep({ kind: 'error', message: err instanceof Error ? err.message : 'Could not upload the document.' });
      }
    },
    [engine, projectId],
  );

  const onFileChange = useCallback(
    (e: React.ChangeEvent<HTMLInputElement>) => {
      const file = e.target.files?.[0];
      if (!file) return;
      void file.arrayBuffer().then((buf) => doUpload(new Uint8Array(buf), file.name));
    },
    [doUpload],
  );

  const onInsertBlank = useCallback(() => {
    void doUpload(blankPageBytes(), 'Blank page.pdf');
  }, [doUpload]);

  const toggle = useCallback((i: number) => {
    setStep((s) => {
      if (s.kind !== 'select') return s;
      const selected = [...s.selected];
      selected[i] = !selected[i];
      return { ...s, selected };
    });
  }, []);

  const selectedIndices = useMemo(() => {
    if (step.kind !== 'select') return [];
    return step.selected.map((v, i) => (v ? i : -1)).filter((i) => i >= 0);
  }, [step]);

  const overLimit = maxPages !== null && totalPages + selectedIndices.length > maxPages;

  const onConfirm = useCallback(() => {
    if (step.kind !== 'select' || selectedIndices.length === 0) return;
    const at = Math.max(0, Math.min(totalPages, Number.parseInt(position, 10) - 1 || 0));
    insertPagesAt(at, step.documentId, selectedIndices);
    onClose();
  }, [step, selectedIndices, position, totalPages, onClose]);

  return (
    <div className="modal-backdrop" onPointerDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="modal-card" role="dialog" aria-modal="true" aria-label="Insert pages" data-testid="insert-pages-dialog">
        <h2>Insert pages</h2>

        {step.kind === 'pick' && (
          <>
            <div className="field">
              <span>From a PDF file</span>
              <input type="file" accept="application/pdf" onChange={onFileChange} data-testid="insert-file-input" />
            </div>
            <p className="muted">or</p>
            <button type="button" className="btn btn-small" onClick={onInsertBlank} data-testid="insert-blank-page">
              Insert a blank page
            </button>
            <div className="navbar-group">
              <span className="navbar-spacer" />
              <button type="button" className="btn btn-small" onClick={onClose}>
                Cancel
              </button>
            </div>
          </>
        )}

        {step.kind === 'uploading' && <p>Uploading…</p>}

        {step.kind === 'select' && (
          <>
            <p className="muted">
              {step.filename} — {step.pageCount} page{step.pageCount === 1 ? '' : 's'}
            </p>
            <div className="organizer-insert-page-list">
              {Array.from({ length: step.pageCount }, (_, i) => (
                <label key={i} className="organizer-insert-page-item">
                  <input type="checkbox" checked={step.selected[i]} onChange={() => toggle(i)} />
                  Page {i + 1}
                </label>
              ))}
            </div>
            <div className="field">
              <span>Insert before position</span>
              <input
                className="input input-page-jump"
                value={position}
                onChange={(e) => setPosition(e.target.value)}
                aria-label="Insertion position"
              />
              <small>1 to {totalPages + 1} (end)</small>
            </div>
            {overLimit && <p className="alert-error">This will exceed the {maxPages}-page plan limit.</p>}
            <div className="navbar-group">
              <button type="button" className="btn btn-small" onClick={onClose}>
                Cancel
              </button>
              <span className="navbar-spacer" />
              <button
                type="button"
                className="btn btn-small btn-primary"
                disabled={selectedIndices.length === 0}
                onClick={onConfirm}
                data-testid="insert-confirm"
              >
                Insert {selectedIndices.length} page{selectedIndices.length === 1 ? '' : 's'}
              </button>
            </div>
          </>
        )}

        {step.kind === 'error' && (
          <>
            <p className="alert-error" role="alert">
              {step.message}
            </p>
            <div className="navbar-group">
              <span className="navbar-spacer" />
              <button type="button" className="btn btn-small" onClick={onClose}>
                Close
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
