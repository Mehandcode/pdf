// Bulk action bar for the selected pages (01-frontend-pdf-engine.md §11.1).
import { useState } from 'react';

export interface OrganizerToolbarProps {
  selectionCount: number;
  totalPages: number;
  canUndo: boolean;
  canRedo: boolean;
  onUndo(): void;
  onRedo(): void;
  onRotate(delta: 90 | 270): void;
  onDuplicate(): void;
  onDelete(): void;
  onMoveToPosition(position1Based: number): void;
  onInsertPages(): void;
  onSelectAll(): void;
  onClearSelection(): void;
}

export function OrganizerToolbar({
  selectionCount,
  totalPages,
  canUndo,
  canRedo,
  onUndo,
  onRedo,
  onRotate,
  onDuplicate,
  onDelete,
  onMoveToPosition,
  onInsertPages,
  onSelectAll,
  onClearSelection,
}: OrganizerToolbarProps): JSX.Element {
  const [moveText, setMoveText] = useState('');
  const hasSelection = selectionCount > 0;

  const submitMove = (): void => {
    const n = Number.parseInt(moveText, 10);
    if (Number.isFinite(n)) onMoveToPosition(n);
    setMoveText('');
  };

  return (
    <div className="editor-navbar organizer-toolbar" role="toolbar" aria-label="Page actions">
      <span className="navbar-group">
        <button type="button" className="btn btn-small" onClick={onUndo} disabled={!canUndo} data-testid="organizer-undo">
          Undo
        </button>
        <button type="button" className="btn btn-small" onClick={onRedo} disabled={!canRedo} data-testid="organizer-redo">
          Redo
        </button>
      </span>

      <span className="navbar-group">
        <button type="button" className="btn btn-small" onClick={onSelectAll}>
          Select all
        </button>
        <button type="button" className="btn btn-small" onClick={onClearSelection} disabled={!hasSelection}>
          Clear
        </button>
        <span className="muted">
          {selectionCount} of {totalPages} selected
        </span>
      </span>

      <span className="navbar-group">
        <button type="button" className="btn btn-small" disabled={!hasSelection} title="Rotate counter-clockwise" onClick={() => onRotate(270)}>
          ⟲
        </button>
        <button type="button" className="btn btn-small" disabled={!hasSelection} title="Rotate clockwise" onClick={() => onRotate(90)}>
          ⟳
        </button>
        <button type="button" className="btn btn-small" disabled={!hasSelection} onClick={onDuplicate}>
          Duplicate
        </button>
        <button type="button" className="btn btn-small btn-danger" disabled={!hasSelection} onClick={onDelete}>
          Delete
        </button>
      </span>

      <span className="navbar-group">
        <input
          className="input input-page-jump"
          placeholder="Move to #"
          value={moveText}
          disabled={!hasSelection}
          onChange={(e) => setMoveText(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && submitMove()}
          aria-label="Move selection to position"
        />
        <button type="button" className="btn btn-small" disabled={!hasSelection} onClick={submitMove}>
          Move
        </button>
      </span>

      <span className="navbar-spacer" />
      <button type="button" className="btn btn-small btn-primary" onClick={onInsertPages} data-testid="organizer-insert">
        Insert pages…
      </button>
    </div>
  );
}
