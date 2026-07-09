// Viewer navigation bar (01-frontend-pdf-engine.md §4.1): back/forward document-nav, prev/next
// page, jump-to-page input, zoom controls + fit toggles, sidebar toggle, Save / Save As.
import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { useViewerStore } from '../../stores/viewer';
import type { SaveState } from '../../stores/project';
import { stepZoomPercent } from './pageGeometry';

export interface NavBarProps {
  projectName: string;
  dirty: boolean;
  saveState: SaveState;
  saveError: string | null;
  canBack: boolean;
  canForward: boolean;
  onBack(): void;
  onForward(): void;
  onJump(page: number): void;
  onAdjacent(delta: 1 | -1): void;
  onSave(): void;
  onSaveAs(): void;
  onOpenOrganizer(): void;
  onOpenExport(): void;
  onOpenCompress(): void;
}

export function NavBar({
  projectName,
  dirty,
  saveState,
  saveError,
  canBack,
  canForward,
  onBack,
  onForward,
  onJump,
  onAdjacent,
  onSave,
  onSaveAs,
  onOpenOrganizer,
  onOpenExport,
  onOpenCompress,
}: NavBarProps): JSX.Element {
  const currentPage = useViewerStore((s) => s.currentPage);
  const pageCount = useViewerStore((s) => s.pageCount);
  const zoom = useViewerStore((s) => s.zoom);
  const zoomMode = useViewerStore((s) => s.zoomMode);
  const setZoomMode = useViewerStore((s) => s.setZoomMode);
  const sidebarOpen = useViewerStore((s) => s.sidebarOpen);
  const setSidebarOpen = useViewerStore((s) => s.setSidebarOpen);

  const [jumpText, setJumpText] = useState(String(currentPage + 1));
  const [shake, setShake] = useState(false);

  useEffect(() => {
    setJumpText(String(currentPage + 1));
  }, [currentPage]);

  const submitJump = (): void => {
    const n = Number.parseInt(jumpText, 10);
    if (!Number.isFinite(n) || n < 1 || n > pageCount) {
      setShake(true);
      setJumpText(String(currentPage + 1));
      window.setTimeout(() => setShake(false), 350);
      return;
    }
    onJump(n - 1);
  };

  const zoomPercent = Math.round(zoom * 100);
  const stepZoom = (dir: 1 | -1): void => {
    setZoomMode({ kind: 'percent', value: stepZoomPercent(zoom * 100, dir) });
  };

  const saveLabel = saveState === 'saving' ? 'Saving…' : dirty ? 'Save*' : 'Save';

  return (
    <div className="editor-navbar" role="toolbar" aria-label="Viewer navigation">
      <Link className="btn btn-small" to="/" title="Back to your documents.">
        ←
      </Link>
      <span className="editor-title" title={projectName}>
        {projectName}
      </span>

      <span className="navbar-group" role="group" aria-label="Document navigation history">
        <button
          type="button"
          className="btn btn-small"
          onClick={onBack}
          disabled={!canBack}
          aria-disabled={!canBack}
          aria-label="Back"
          title="Back (Alt+Left)"
          data-testid="nav-back"
        >
          ⇦
        </button>
        <button
          type="button"
          className="btn btn-small"
          onClick={onForward}
          disabled={!canForward}
          aria-disabled={!canForward}
          aria-label="Forward"
          title="Forward (Alt+Right)"
          data-testid="nav-forward"
        >
          ⇨
        </button>
      </span>

      <span className="navbar-group" role="group" aria-label="Page navigation">
        <button
          type="button"
          className="btn btn-small"
          onClick={() => onAdjacent(-1)}
          disabled={currentPage <= 0}
          aria-label="Previous page"
          data-testid="prev-page"
        >
          ↑
        </button>
        <input
          className={`input input-page-jump${shake ? ' shake' : ''}`}
          value={jumpText}
          onChange={(e) => setJumpText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') submitJump();
          }}
          onBlur={() => setJumpText(String(currentPage + 1))}
          aria-label="Page number"
          aria-describedby="page-total"
          inputMode="numeric"
          data-testid="page-jump-input"
        />
        <span id="page-total" className="muted" data-testid="page-total">
          / {pageCount}
        </span>
        <button
          type="button"
          className="btn btn-small"
          onClick={() => onAdjacent(1)}
          disabled={currentPage >= pageCount - 1}
          aria-label="Next page"
          data-testid="next-page"
        >
          ↓
        </button>
      </span>

      <span className="navbar-group" role="group" aria-label="Zoom">
        <button type="button" className="btn btn-small" onClick={() => stepZoom(-1)} aria-label="Zoom out" title="Zoom out (-)">
          −
        </button>
        <span className="muted zoom-percent" data-testid="zoom-percent">
          {zoomPercent}%
        </span>
        <button type="button" className="btn btn-small" onClick={() => stepZoom(1)} aria-label="Zoom in" title="Zoom in (+)">
          +
        </button>
        <select
          className="input input-zoom-mode"
          aria-label="Zoom mode"
          value={zoomMode.kind === 'percent' ? 'percent' : zoomMode.kind}
          onChange={(e) => {
            const v = e.target.value;
            if (v === 'fit-width') setZoomMode({ kind: 'fit-width' });
            else if (v === 'fit-page') setZoomMode({ kind: 'fit-page' });
            else setZoomMode({ kind: 'percent', value: 100 });
          }}
        >
          <option value="fit-width">Fit width</option>
          <option value="fit-page">Fit page</option>
          <option value="percent">100%</option>
        </select>
      </span>

      <span className="navbar-spacer" />

      {saveState === 'error' && saveError && (
        <span className="alert-error navbar-save-error" role="alert">
          {saveError}
        </span>
      )}
      <button
        type="button"
        className="btn btn-small"
        aria-pressed={sidebarOpen}
        onClick={() => setSidebarOpen(!sidebarOpen)}
        data-testid="toggle-sidebar"
      >
        Annotations
      </button>
      <button type="button" className="btn btn-small" onClick={onOpenOrganizer} data-testid="toggle-organizer">
        Organize
      </button>
      <button type="button" className="btn btn-small" onClick={onOpenExport} data-testid="open-export">
        Export…
      </button>
      <button
        type="button"
        className="btn btn-small"
        onClick={onOpenCompress}
        title="Shrink this PDF — Tidy (free, keeps text selectable) or Aggressive (metered, rasterizes pages)."
        data-testid="open-compress"
      >
        Compress…
      </button>
      <Link className="btn btn-small" to="/compare">
        Compare
      </Link>
      <button
        type="button"
        className="btn btn-small"
        onClick={onSaveAs}
        disabled={saveState === 'saving'}
        data-testid="save-as"
      >
        Save As…
      </button>
      <button
        type="button"
        className="btn btn-small btn-primary"
        onClick={onSave}
        disabled={saveState === 'saving'}
        data-testid="save"
      >
        {saveLabel}
      </button>
    </div>
  );
}
