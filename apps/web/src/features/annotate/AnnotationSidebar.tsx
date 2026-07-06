// Annotation sidebar (01-frontend-pdf-engine.md §10): all annotations grouped by page, with a
// date filter (plus author filter), click-to-navigate, inline edit (content for comment/link,
// style for everything else) and delete. Footer shows the annotation count vs the plan cap.
import { useMemo, useState } from 'react';
import type { Annotation } from '@pdfsuite/shared';
import { useAnnotationsStore } from '../../stores/annotations';
import {
  dateFilterMatches,
  displayKindLabel,
  distinctAuthors,
  distinctDisplayKinds,
  relativeTime,
  snippetFor,
  sortForSidebar,
  toolFilterMatches,
  toolLabel,
  type DateFilter,
  type DisplayKind,
} from './sidebarFilters';

export interface AnnotationSidebarProps {
  /** Navigate the viewer to a page (jump-class navigation, kind 'thumbnail'). */
  onNavigate(page: number): void;
  maxAnnotations: number | null;
}

type DatePreset = 'all' | 'today' | 'last7' | 'last30' | 'custom';

interface EditState {
  id: string;
  content: string;
  color: string;
  thickness: number;
  opacity: number;
}

export function AnnotationSidebar({ onNavigate, maxAnnotations }: AnnotationSidebarProps): JSX.Element {
  const annotations = useAnnotationsStore((s) => s.annotations);
  const selection = useAnnotationsStore((s) => s.selection);
  const setSelection = useAnnotationsStore((s) => s.setSelection);
  const applyCommand = useAnnotationsStore((s) => s.applyCommand);

  const [preset, setPreset] = useState<DatePreset>('all');
  const [customFrom, setCustomFrom] = useState('');
  const [customTo, setCustomTo] = useState('');
  const [author, setAuthor] = useState('');
  // null = no type filter (show all). Otherwise only these display kinds are shown.
  const [kindFilter, setKindFilter] = useState<ReadonlySet<DisplayKind> | null>(null);
  const [edit, setEdit] = useState<EditState | null>(null);

  const filter: DateFilter = useMemo(() => {
    if (preset === 'custom') return { kind: 'custom', from: customFrom || undefined, to: customTo || undefined };
    return { kind: preset };
  }, [preset, customFrom, customTo]);

  const authors = useMemo(() => distinctAuthors(annotations), [annotations]);
  // Chip data comes from ALL annotations so the chip set stays stable while filtering.
  const kinds = useMemo(() => distinctDisplayKinds(annotations), [annotations]);

  const toggleKind = (k: DisplayKind): void => {
    setKindFilter((prev) => {
      const next = new Set(prev ?? []);
      if (next.has(k)) next.delete(k);
      else next.add(k);
      return next.size === 0 ? null : next;
    });
  };

  const rows = useMemo(() => {
    const now = new Date();
    return sortForSidebar(
      annotations.filter(
        (a) =>
          dateFilterMatches(filter, a.timestamp, now) &&
          (!author || a.author === author) &&
          toolFilterMatches(kindFilter, a),
      ),
    );
  }, [annotations, filter, author, kindFilter]);

  const navigateTo = (a: Annotation): void => {
    setSelection([a.id]);
    onNavigate(a.page);
  };

  const removeAnnotation = (a: Annotation): void => {
    applyCommand({ kind: 'delete', page: a.page, annotations: [a] });
    if (edit?.id === a.id) setEdit(null);
  };

  const startEdit = (a: Annotation): void => {
    setEdit({ id: a.id, content: a.content ?? '', color: a.color, thickness: a.thickness, opacity: a.opacity });
  };

  const saveEdit = (a: Annotation): void => {
    if (!edit) return;
    const isContentTool = a.tool === 'comment' || a.tool === 'link';
    const after: Annotation = {
      ...a,
      ...(isContentTool
        ? { content: edit.content }
        : { color: edit.color, thickness: edit.thickness, opacity: edit.opacity }),
      timestamp: new Date().toISOString(),
    };
    applyCommand({ kind: 'modify', page: a.page, before: [a], after: [after] });
    setEdit(null);
  };

  let lastPage = -1;

  return (
    <aside className="annotation-sidebar" aria-label="Annotations">
      {kinds.length > 0 && (
        <div className="sidebar-chip-row" role="group" aria-label="Filter by annotation type">
          <button
            type="button"
            className={`filter-chip${kindFilter === null ? ' filter-chip-active' : ''}`}
            aria-pressed={kindFilter === null}
            onClick={() => setKindFilter(null)}
            title="Show all annotations."
            data-testid="type-chip-all"
          >
            All
          </button>
          {kinds.map(({ kind, count }) => {
            const active = kindFilter?.has(kind) ?? false;
            return (
              <button
                key={kind}
                type="button"
                className={`filter-chip${active ? ' filter-chip-active' : ''}`}
                aria-pressed={active}
                onClick={() => toggleKind(kind)}
                title={`Show only ${displayKindLabel(kind)} annotations.`}
                data-testid="type-chip"
              >
                {displayKindLabel(kind)} <span className="filter-chip-count">{count}</span>
              </button>
            );
          })}
        </div>
      )}

      <div className="sidebar-filters">
        <label className="toolbar-field">
          <span>Date</span>
          <select className="input" value={preset} onChange={(e) => setPreset(e.target.value as DatePreset)} aria-label="Filter by date">
            <option value="all">All</option>
            <option value="today">Today</option>
            <option value="last7">Last 7 days</option>
            <option value="last30">Last 30 days</option>
            <option value="custom">Custom range</option>
          </select>
        </label>
        {preset === 'custom' && (
          <span className="toolbar-field">
            <input type="date" className="input" value={customFrom} onChange={(e) => setCustomFrom(e.target.value)} aria-label="From date" />
            <input type="date" className="input" value={customTo} onChange={(e) => setCustomTo(e.target.value)} aria-label="To date" />
          </span>
        )}
        {authors.length > 1 && (
          <label className="toolbar-field">
            <span>Author</span>
            <select className="input" value={author} onChange={(e) => setAuthor(e.target.value)} aria-label="Filter by author">
              <option value="">All</option>
              {authors.map((a) => (
                <option key={a} value={a}>
                  {a}
                </option>
              ))}
            </select>
          </label>
        )}
      </div>

      <ul className="sidebar-list" role="list" data-testid="annotation-list">
        {rows.length === 0 && <li className="muted sidebar-empty">No annotations match.</li>}
        {rows.map((a) => {
          const header = a.page !== lastPage ? <div className="sidebar-page-header">Page {a.page + 1}</div> : null;
          lastPage = a.page;
          const isEditing = edit?.id === a.id;
          const isContentTool = a.tool === 'comment' || a.tool === 'link';
          return (
            <li key={a.id} role="listitem" className={`sidebar-row${selection.includes(a.id) ? ' sidebar-row-selected' : ''}`}>
              {header}
              <div className="sidebar-row-main">
                <button
                  type="button"
                  className="sidebar-row-nav"
                  onClick={() => navigateTo(a)}
                  aria-label={`${toolLabel(a.tool)} by ${a.author}, page ${a.page + 1}, ${new Date(a.timestamp).toLocaleString()}`}
                  data-testid="annotation-row"
                >
                  <span className="sidebar-chip" style={{ background: a.color }} aria-hidden="true" />
                  <span className="sidebar-snippet">{snippetFor(a)}</span>
                  <span className="muted sidebar-meta">
                    {a.author} · <time title={a.timestamp}>{relativeTime(a.timestamp)}</time>
                  </span>
                </button>
                <span className="row-actions">
                  <button type="button" className="btn btn-small" onClick={() => (isEditing ? setEdit(null) : startEdit(a))} aria-label={`Edit ${toolLabel(a.tool)}`}>
                    ✎
                  </button>
                  <button type="button" className="btn btn-small btn-danger" onClick={() => removeAnnotation(a)} aria-label={`Delete ${toolLabel(a.tool)}`} data-testid="delete-annotation">
                    🗑
                  </button>
                </span>
              </div>
              {isEditing && edit && (
                <div className="sidebar-edit">
                  {isContentTool ? (
                    <textarea
                      className="input"
                      rows={2}
                      value={edit.content}
                      onChange={(e) => setEdit({ ...edit, content: e.target.value })}
                      aria-label={a.tool === 'link' ? 'Link URL' : 'Comment text'}
                    />
                  ) : (
                    <div className="sidebar-edit-style">
                      <input type="color" value={edit.color} onChange={(e) => setEdit({ ...edit, color: e.target.value })} aria-label="Color" />
                      <input
                        type="range"
                        min={0}
                        max={24}
                        step={0.5}
                        value={edit.thickness}
                        onChange={(e) => setEdit({ ...edit, thickness: Number(e.target.value) })}
                        aria-label="Thickness"
                      />
                      <input
                        type="range"
                        min={0.05}
                        max={1}
                        step={0.05}
                        value={edit.opacity}
                        onChange={(e) => setEdit({ ...edit, opacity: Number(e.target.value) })}
                        aria-label="Opacity"
                      />
                    </div>
                  )}
                  <div className="navbar-group">
                    <button type="button" className="btn btn-small" onClick={() => setEdit(null)}>
                      Cancel
                    </button>
                    <button type="button" className="btn btn-small btn-primary" onClick={() => saveEdit(a)}>
                      Save
                    </button>
                  </div>
                </div>
              )}
            </li>
          );
        })}
      </ul>

      <div className="sidebar-footer muted" data-testid="annotation-count">
        {annotations.length}
        {maxAnnotations !== null && maxAnnotations >= 0 ? ` / ${maxAnnotations}` : ''} annotations
      </div>
    </aside>
  );
}
