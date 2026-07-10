// Annotation toolbar (01-frontend-pdf-engine.md §6 common rules): the ten ToolIds + select +
// eraser, per-tool style controls (color/thickness/opacity, rect hollow/filled), eraser radius
// slider, per-page undo/redo + clear-page, and plan gating (§7.2 — locked premium tools show a
// lock badge and trigger the upsell affordance instead of activating).
import { Fragment } from 'react';
import type { EntitlementsDTO, PremiumFeature, ToolId } from '@pdfsuite/shared';
import type { EngineContext } from '../../engine/EngineContext';
import { useAnnotationsStore, type StyleToolId } from '../../stores/annotations';
import { useObjectsStore } from '../../stores/objects';
import { isObjectTool, useViewerStore, type ActiveTool } from '../../stores/viewer';
import { OcrRunButton } from '../text/OcrRunButton';
import { TextPropertiesPanel } from '../text/TextPropertiesPanel';
import { ImageToolControls } from './ImageToolControls';

/** WS3 — the region tools, their icon/mnemonic and a one-sentence tooltip (honest-copy §4.4). */
const REGION_TOOL_DEFS: { id: PremiumFeature; label: string; icon: string; key: string; tooltip: string }[] = [
  {
    id: 'blur',
    label: 'Blur',
    icon: '🌫️',
    key: 'B',
    tooltip: 'Blur softens a region on the page — the underlying content is not removed.',
  },
  {
    id: 'redaction',
    label: 'Redaction',
    icon: '⬛',
    key: 'X',
    tooltip: 'Redaction permanently removes this region’s content when you export.',
  },
];

const REGION_HINTS: Record<PremiumFeature, string> = {
  blur: 'Blur is cosmetic — not secure redaction',
  redaction: 'Redaction is permanent and applied on export',
};

export const TOOL_DEFS: { id: ToolId; label: string; icon: string; key: string }[] = [
  { id: 'pen', label: 'Pen', icon: '✏️', key: 'P' },
  { id: 'highlighter', label: 'Highlighter', icon: '🖍️', key: 'H' },
  { id: 'rect', label: 'Rectangle', icon: '▭', key: 'R' },
  { id: 'line', label: 'Line', icon: '╱', key: 'L' },
  { id: 'comment', label: 'Comment', icon: '💬', key: 'C' },
  { id: 'text-highlight', label: 'Text highlight', icon: 'A', key: 'T' },
  { id: 'text-underline', label: 'Underline', icon: 'U', key: 'U' },
  { id: 'text-strikeout', label: 'Strikeout', icon: 'S', key: 'S' },
  { id: 'link', label: 'Link', icon: '🔗', key: 'K' },
  { id: 'signature', label: 'Signature', icon: '✒️', key: 'G' },
];

const SWATCHES = ['#1a1a1e', '#d9433f', '#2f6fed', '#1f9d55', '#ffb020', '#ffe066', '#9333ea'];

export interface AnnotateToolbarProps {
  /** `null` while entitlements are loading — everything enabled optimistically (server re-checks). */
  allowedTools: ToolId[] | null;
  onLockedTool(tool: ToolId): void;
  /** `null` while entitlements are loading (WS3 §4.4 — same optimistic-until-loaded convention). */
  premiumFeatures: PremiumFeature[] | null;
  onLockedFeature(feature: PremiumFeature): void;
  /** Called when the signature tool is picked and no pending signature exists (opens the dialog). */
  onSignatureTool(): void;
  /** Engine handles + entitlements for the OCR run button (Task 9). Optional/undefined before the
   * editor has loaded a project (or in tests that don't exercise OCR) — the button just doesn't
   * render, same convention as `allowedTools`/`premiumFeatures` being `null` while loading. */
  engine?: EngineContext | null;
  entitlements?: EntitlementsDTO | null;
}

export function AnnotateToolbar({
  allowedTools,
  onLockedTool,
  premiumFeatures,
  onLockedFeature,
  onSignatureTool,
  engine,
  entitlements,
}: AnnotateToolbarProps): JSX.Element {
  const activeTool = useViewerStore((s) => s.activeTool);
  const setActiveTool = useViewerStore((s) => s.setActiveTool);
  const eraserRadiusPx = useViewerStore((s) => s.eraserRadiusPx);
  const setEraserRadiusPx = useViewerStore((s) => s.setEraserRadiusPx);
  const currentPage = useViewerStore((s) => s.currentPage);
  const pendingSignature = useViewerStore((s) => s.pendingSignature);

  const toolStyles = useAnnotationsStore((s) => s.toolStyles);
  const setToolStyle = useAnnotationsStore((s) => s.setToolStyle);
  // Subscribing to the array keeps undo/redo enablement fresh (every command replaces it).
  const annotations = useAnnotationsStore((s) => s.annotations);
  const canUndo = useAnnotationsStore((s) => s.canUndo);
  const canRedo = useAnnotationsStore((s) => s.canRedo);
  const undo = useAnnotationsStore((s) => s.undo);
  const redo = useAnnotationsStore((s) => s.redo);
  const applyCommand = useAnnotationsStore((s) => s.applyCommand);

  // Task 7 — the text-properties panel is keyed off SELECTION (any text object), not the active
  // tool, per 03-editor-expansion.md §4.4.
  const objects = useObjectsStore((s) => s.objects);
  // Undo/Redo route to the OBJECTS store while an object tool is active — the same isObjectTool
  // routing the EditorPage keyboard map uses (Ctrl+Z), so buttons and shortcut never disagree.
  // Subscribing to the stack depths keeps button enablement fresh.
  const objCanUndo = useObjectsStore((s) => s.undoStack.length > 0);
  const objCanRedo = useObjectsStore((s) => s.redoStack.length > 0);
  const objectMode = isObjectTool(activeTool);
  const selectedObjectId = useObjectsStore((s) => s.selectedId);
  const selectedObject = objects.find((o) => o.id === selectedObjectId);
  const selectedTextObject = selectedObject?.type === 'text' ? selectedObject : null;

  const pageAnnotations = annotations.filter((a) => a.page === currentPage);

  const isLocked = (tool: ToolId): boolean => allowedTools !== null && !allowedTools.includes(tool);
  const isLockedFeature = (feature: PremiumFeature): boolean =>
    premiumFeatures !== null && !premiumFeatures.includes(feature);

  const pickTool = (tool: ToolId): void => {
    if (isLocked(tool)) {
      onLockedTool(tool);
      return;
    }
    if (tool === 'signature' && !pendingSignature) {
      onSignatureTool();
      return;
    }
    setActiveTool(tool);
  };

  const pickFeatureTool = (feature: PremiumFeature): void => {
    if (isLockedFeature(feature)) {
      onLockedFeature(feature);
      return;
    }
    setActiveTool(feature);
  };

  const clearPage = (): void => {
    if (pageAnnotations.length === 0) return;
    if (pageAnnotations.length > 20 && !window.confirm(`Remove all ${pageAnnotations.length} annotations on page ${currentPage + 1}?`)) {
      return;
    }
    applyCommand({ kind: 'clearPage', page: currentPage, removed: pageAnnotations });
  };

  const styleTool: StyleToolId | null =
    activeTool !== 'select' &&
    activeTool !== 'eraser' &&
    activeTool !== 'image' &&
    activeTool !== 'blur' &&
    activeTool !== 'redaction' &&
    activeTool !== 'text'
      ? activeTool
      : null;
  const style = styleTool ? toolStyles[styleTool] : null;

  const toolButton = (
    id: ActiveTool,
    label: string,
    icon: string,
    keyHint: string,
    locked = false,
    tooltip?: string,
  ): JSX.Element => (
    <button
      key={id}
      type="button"
      className={`tool-btn${activeTool === id ? ' tool-btn-active' : ''}${locked ? ' tool-btn-locked' : ''}`}
      aria-pressed={activeTool === id}
      aria-label={`${label}${locked ? ' (premium)' : ''}`}
      title={`${tooltip ?? `${label} (${keyHint})`}${locked ? ' — Premium plan required' : ''}`}
      onClick={() => {
        // 'highlight'/'image'/'text' are web-only modes (not payload ToolIds) — never gated, set
        // directly. 'text' (Add OCR text) is a free-plan tool per §4.1 (drives conversion), unlike
        // blur/redaction which are premium-gated below.
        if (id === 'select' || id === 'eraser' || id === 'highlight' || id === 'image' || id === 'text') setActiveTool(id);
        else if (id === 'blur' || id === 'redaction') pickFeatureTool(id);
        else pickTool(id);
      }}
      data-testid={`tool-${id}`}
    >
      <span aria-hidden="true">{icon}</span>
      {locked && (
        <span className="tool-lock" aria-hidden="true">
          🔒
        </span>
      )}
    </button>
  );

  return (
    <div className="annotate-toolbar" role="toolbar" aria-label="Annotation tools">
      {toolButton('select', 'Select', '⬚', 'V')}
      {TOOL_DEFS.map((t) => (
        <Fragment key={t.id}>
          {/* Highlight (filled box, no border) sits immediately LEFT of Rectangle (WS1 S3). */}
          {t.id === 'rect' && toolButton('highlight', 'Highlight', '■', 'Y')}
          {toolButton(t.id, t.label, t.icon, t.key, isLocked(t.id))}
        </Fragment>
      ))}
      {toolButton('eraser', 'Eraser', '⌫', 'E')}
      {toolButton('image', 'Insert image', '🖼', 'I')}
      {toolButton('text', 'Add OCR text', '🔤', 'O', false, 'Adds an editable OCR text box — free-plan tool.')}

      <span className="toolbar-sep" aria-hidden="true" />

      <span className="navbar-group" role="group" aria-label="Regions">
        {REGION_TOOL_DEFS.map((r) =>
          toolButton(r.id, r.label, r.icon, r.key, isLockedFeature(r.id), r.tooltip),
        )}
      </span>

      <span className="toolbar-sep" aria-hidden="true" />

      {activeTool === 'eraser' && (
        <label className="toolbar-field">
          <span>Radius</span>
          <input
            type="range"
            min={4}
            max={48}
            step={1}
            value={eraserRadiusPx}
            onChange={(e) => setEraserRadiusPx(Number(e.target.value))}
            aria-label="Eraser radius"
          />
          <span className="muted">{eraserRadiusPx}px</span>
        </label>
      )}

      {styleTool && style && (
        <>
          <span className="toolbar-field" role="group" aria-label="Color">
            {SWATCHES.map((c) => (
              <button
                key={c}
                type="button"
                className={`swatch${style.color === c ? ' swatch-active' : ''}`}
                style={{ background: c }}
                aria-label={`Color ${c}`}
                aria-pressed={style.color === c}
                onClick={() => setToolStyle(styleTool, { color: c })}
              />
            ))}
            <input
              type="color"
              value={style.color}
              onChange={(e) => setToolStyle(styleTool, { color: e.target.value })}
              aria-label="Custom color"
              className="swatch-custom"
            />
          </span>
          {/* Highlight pins thickness to 0 (border-less), so no Width control. */}
          {!['comment', 'link', 'text-highlight', 'highlight'].includes(styleTool) && (
            <label className="toolbar-field">
              <span>Width</span>
              <input
                type="range"
                min={1}
                max={24}
                step={0.5}
                value={style.thickness}
                onChange={(e) => setToolStyle(styleTool, { thickness: Number(e.target.value) })}
                aria-label="Stroke thickness"
              />
              <span className="muted">{style.thickness}pt</span>
            </label>
          )}
          <label className="toolbar-field">
            <span>Opacity</span>
            <input
              type="range"
              min={0.05}
              max={1}
              step={0.05}
              value={style.opacity}
              onChange={(e) => setToolStyle(styleTool, { opacity: Number(e.target.value) })}
              aria-label="Opacity"
            />
            <span className="muted">{Math.round(style.opacity * 100)}%</span>
          </label>
          {styleTool === 'rect' && (
            <label className="toolbar-field">
              <input
                type="checkbox"
                checked={style.fill ?? false}
                onChange={(e) => setToolStyle('rect', { fill: e.target.checked })}
                aria-label="Filled rectangle"
              />
              <span>Filled</span>
            </label>
          )}
        </>
      )}

      {activeTool === 'image' && <ImageToolControls />}

      {activeTool === 'text' && engine && <OcrRunButton engine={engine} entitlements={entitlements ?? null} />}

      {(activeTool === 'blur' || activeTool === 'redaction') && (
        <span className="toolbar-field muted" role="status" data-testid="region-tool-hint">
          {REGION_HINTS[activeTool]}
        </span>
      )}

      {selectedTextObject && <TextPropertiesPanel object={selectedTextObject} />}

      <span className="navbar-spacer" />

      <span className="navbar-group" role="group" aria-label={`Page ${currentPage + 1} history`}>
        <button
          type="button"
          className="btn btn-major"
          onClick={() => (objectMode ? useObjectsStore.getState().undo() : undo(currentPage))}
          disabled={objectMode ? !objCanUndo : !canUndo(currentPage)}
          aria-label={objectMode ? 'Undo object change' : 'Undo on this page'}
          title="Undo the last change on this page (Ctrl+Z)."
          data-testid="undo"
        >
          ↶ Undo
        </button>
        <button
          type="button"
          className="btn btn-major"
          onClick={() => (objectMode ? useObjectsStore.getState().redo() : redo(currentPage))}
          disabled={objectMode ? !objCanRedo : !canRedo(currentPage)}
          aria-label={objectMode ? 'Redo object change' : 'Redo on this page'}
          title="Redo the change you undid (Ctrl+Shift+Z)."
          data-testid="redo"
        >
          ↷ Redo
        </button>
        <button
          type="button"
          className="btn btn-small"
          onClick={clearPage}
          disabled={pageAnnotations.length === 0}
          aria-label="Clear all annotations on this page"
          title="Remove every annotation on this page."
          data-testid="clear-page"
        >
          Clear page
        </button>
      </span>
    </div>
  );
}
