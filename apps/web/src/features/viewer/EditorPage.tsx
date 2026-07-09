// The /project/:id editor (01-frontend-pdf-engine.md Stages 2–3): loads the project + document
// bytes into the EngineContext, then assembles NavBar + annotate toolbar + virtualized page list +
// annotation sidebar, with NavigationHistory-backed back/forward (browser-history mirrored),
// full keyboard navigation (§4.2), plan-gated tools, signature capture, and Save / Save As /
// 409-conflict handling (§12.3).
import { useCallback, useEffect, useRef, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import type { EntitlementsDTO, PremiumFeature, ToolId } from '@pdfsuite/shared';
import { entitlementsApi, projectsApi } from '../../api/client';
import { destroyEngineContext, type EngineContext, type NavMeta } from '../../engine/EngineContext';
import { useAnnotationsStore } from '../../stores/annotations';
import { useObjectsStore } from '../../stores/objects';
import { useOrganizerStore } from '../../stores/organizer';
import { useProjectStore } from '../../stores/project';
import { useViewerStore, type ActiveTool } from '../../stores/viewer';
import { AnnotateToolbar, TOOL_DEFS } from '../annotate/AnnotateToolbar';
import { AnnotationSidebar } from '../annotate/AnnotationSidebar';
import { SignatureDialog } from '../annotate/SignatureDialog';
import { CompressPdfDialog } from '../edit/CompressPdfDialog';
import { ImageCompressPanel } from '../edit/ImageCompressPanel';
import { ExportDialog } from '../export';
import { ThumbnailGrid } from '../organizer';
import { extractPositionedText } from '@pdfsuite/pdf-engine';
import { loadEditor } from './editorLoader';
import { FindBar } from './FindBar';
import { searchAllPages, type PageText } from './findController';
import { NavBar } from './NavBar';
import { NavigationBridge } from './navigationController';
import { stepZoomPercent } from './pageGeometry';
import { VirtualizedPageList, type PageListHandle, type ViewerPos } from './VirtualizedPageList';

const TOOL_MNEMONICS: Record<string, ActiveTool> = {
  v: 'select',
  p: 'pen',
  h: 'highlighter',
  r: 'rect',
  l: 'line',
  c: 'comment',
  t: 'text-highlight',
  u: 'text-underline',
  s: 'text-strikeout',
  k: 'link',
  g: 'signature',
  e: 'eraser',
  y: 'highlight',
  i: 'image',
  b: 'blur',
  x: 'redaction',
};

// WS3/WS4 — object-model modes that own the objects store (image/blur/redaction/text), as opposed
// to the annotation tools. Used to route undo/redo, delete, and escape to the right store.
// Exported for the keyboard-routing tests (EditorPage.keys.test.tsx).
export function isObjectTool(tool: ActiveTool): boolean {
  return tool === 'image' || tool === 'blur' || tool === 'redaction' || tool === 'text';
}

const FEATURE_LABELS: Record<PremiumFeature, string> = { blur: 'Blur', redaction: 'Redaction' };

declare global {
  interface Window {
    /** Test hook (read-only) used by the Playwright e2e suite. */
    __pdfsuite?: {
      annotations(): unknown[];
      objects(): unknown[];
      currentPage(): number;
      loaded(): boolean;
    };
  }
}

export function EditorPage(): JSX.Element {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();

  const [engine, setEngine] = useState<EngineContext | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [entitlements, setEntitlements] = useState<EntitlementsDTO | null>(null);
  const [upsellTool, setUpsellTool] = useState<ToolId | null>(null);
  const [upsellFeature, setUpsellFeature] = useState<PremiumFeature | null>(null);
  const [signatureOpen, setSignatureOpen] = useState(false);
  const [exportOpen, setExportOpen] = useState(false);
  const [compressOpen, setCompressOpen] = useState(false);
  const organizerOpen = useOrganizerStore((s) => s.open);

  const posRef = useRef<ViewerPos>({ page: 0, scrollFrac: 0 });
  const bridgeRef = useRef<NavigationBridge<NavMeta> | null>(null);
  const listRef = useRef<PageListHandle | null>(null);

  const projectName = useProjectStore((s) => s.current?.name ?? 'Project');
  const loading = useProjectStore((s) => s.loading);
  const dirty = useProjectStore((s) => s.dirty);
  const saveState = useProjectStore((s) => s.saveState);
  const saveError = useProjectStore((s) => s.saveError);
  const navVersion = useViewerStore((s) => s.navVersion);
  const sidebarOpen = useViewerStore((s) => s.sidebarOpen);
  const selectedObject = useObjectsStore((s) => s.objects.find((o) => o.id === s.selectedId) ?? null);

  // ---- load / reload flow ----
  const startLoad = useCallback(
    async (projectId: string): Promise<EngineContext | null> => {
      setEngine(null);
      setLoadError(null);
      try {
        const ctx = await loadEditor(projectId);
        bridgeRef.current?.destroy();
        bridgeRef.current = new NavigationBridge<NavMeta>({
          projectId,
          nav: ctx.nav,
          apply: (entry) => {
            useViewerStore.getState().requestScroll(entry.page, entry.scrollFrac);
            useViewerStore.getState().bumpNavVersion();
          },
          currentPos: () => posRef.current,
        });
        setEngine(ctx);
        return ctx;
      } catch (err) {
        setLoadError(err instanceof Error ? err.message : 'Failed to load project.');
        return null;
      }
    },
    [],
  );

  useEffect(() => {
    if (!id) return;
    let cancelled = false;
    void (async () => {
      const ctx = await startLoad(id);
      if (cancelled && ctx) {
        // Unmounted (or re-run) before the load finished — tear down what we created.
        bridgeRef.current?.destroy();
        bridgeRef.current = null;
      }
    })();
    void entitlementsApi.me().then(
      (ent) => {
        if (!cancelled) setEntitlements(ent);
      },
      () => undefined, // advisory only; server re-checks on save
    );
    return () => {
      cancelled = true;
      bridgeRef.current?.destroy();
      bridgeRef.current = null;
      destroyEngineContext();
      useAnnotationsStore.getState().reset();
      useViewerStore.getState().reset();
      useProjectStore.getState().reset();
      useOrganizerStore.getState().reset();
    };
  }, [id, startLoad]);

  // Test hook for the e2e suite (reads store state; no behavior impact).
  useEffect(() => {
    window.__pdfsuite = {
      annotations: () => useAnnotationsStore.getState().annotations,
      objects: () => useObjectsStore.getState().objects,
      currentPage: () => useViewerStore.getState().currentPage,
      loaded: () => engine !== null,
    };
    return () => {
      delete window.__pdfsuite;
    };
  }, [engine]);

  // beforeunload guard while dirty (§12.2).
  useEffect(() => {
    const handler = (e: BeforeUnloadEvent): void => {
      if (useProjectStore.getState().dirty) e.preventDefault();
    };
    window.addEventListener('beforeunload', handler);
    return () => window.removeEventListener('beforeunload', handler);
  }, []);

  // Autosave (premium-only, §12.2): 30 s debounce while dirty; recovery snapshot, keeps dirty set.
  useEffect(() => {
    if (!id || !entitlements?.limits.autosave) return;
    let timer: number | null = null;
    const unsub = useProjectStore.subscribe((s) => {
      if (!s.dirty || timer !== null) return;
      timer = window.setTimeout(() => {
        timer = null;
        const store = useProjectStore.getState();
        if (!store.dirty || store.saveState === 'saving' || !store.current) return;
        projectsApi.autosave(id, store.buildPayload()).catch(() => undefined);
      }, 30_000);
    });
    return () => {
      unsub();
      if (timer !== null) window.clearTimeout(timer);
    };
  }, [id, entitlements]);

  // ---- navigation actions (§4.4) ----
  const jumpTo = useCallback(
    (page: number, kind: 'jump' | 'thumbnail' | 'link' = 'jump'): void => {
      const ctx = engine;
      if (!ctx) return;
      const clamped = Math.max(0, Math.min(useViewerStore.getState().pageCount - 1, page));
      ctx.nav.updateCurrent(posRef.current);
      const entry = ctx.nav.push({ kind, page: clamped, scrollFrac: 0, browserSync: true });
      bridgeRef.current?.onPush(entry);
      useViewerStore.getState().requestScroll(clamped);
      useViewerStore.getState().bumpNavVersion();
    },
    [engine],
  );

  const adjacent = useCallback(
    (page: number): void => {
      const ctx = engine;
      if (!ctx) return;
      const clamped = Math.max(0, Math.min(useViewerStore.getState().pageCount - 1, page));
      // Adjacent moves update the current entry rather than pushing (§4.2 note).
      ctx.nav.updateCurrent({ page: clamped, scrollFrac: 0 });
      useViewerStore.getState().requestScroll(clamped);
    },
    [engine],
  );

  const uiBack = useCallback((): void => {
    bridgeRef.current?.uiBack();
    useViewerStore.getState().bumpNavVersion();
  }, []);

  const uiForward = useCallback((): void => {
    bridgeRef.current?.uiForward();
    useViewerStore.getState().bumpNavVersion();
  }, []);

  const onScrollSettle = useCallback((): void => {
    engine?.nav.updateCurrent(posRef.current);
  }, [engine]);

  // ---- tools ----
  const allowedTools = entitlements ? entitlements.limits.allowedTools : null;
  const premiumFeatures = entitlements ? entitlements.limits.premiumFeatures : null;

  const trySelectTool = useCallback(
    (tool: ActiveTool): void => {
      const vs = useViewerStore.getState();
      // 'highlight' (rect preset), 'image' (object mode) and 'text' (Add OCR text, free-plan per
      // §4.1) are web-only modes — never plan-gated.
      if (tool === 'select' || tool === 'eraser' || tool === 'highlight' || tool === 'image' || tool === 'text') {
        vs.setActiveTool(tool);
        return;
      }
      // 'blur'/'redaction' (WS3) are also web-only modes, gated by premiumFeatures, not allowedTools.
      if (tool === 'blur' || tool === 'redaction') {
        if (premiumFeatures !== null && !premiumFeatures.includes(tool)) {
          setUpsellFeature(tool);
          return;
        }
        vs.setActiveTool(tool);
        return;
      }
      if (allowedTools !== null && !allowedTools.includes(tool)) {
        setUpsellTool(tool);
        return;
      }
      if (tool === 'signature' && !vs.pendingSignature) {
        setSignatureOpen(true);
        return;
      }
      vs.setActiveTool(tool);
    },
    [allowedTools, premiumFeatures],
  );

  const deleteSelection = useCallback((): void => {
    const store = useAnnotationsStore.getState();
    const selected = store.annotations.filter((a) => store.selection.includes(a.id));
    if (selected.length === 0) return;
    const byPage = new Map<number, typeof selected>();
    for (const a of selected) {
      const arr = byPage.get(a.page);
      if (arr) arr.push(a);
      else byPage.set(a.page, [a]);
    }
    for (const [page, annotations] of byPage) {
      store.applyCommand({ kind: 'delete', page, annotations });
    }
    store.setSelection([]);
  }, []);

  // ---- save flows (§12.3) ----
  const onSave = useCallback((): void => {
    void useProjectStore.getState().save();
  }, []);

  const onSaveAs = useCallback((): void => {
    const name = window.prompt('Save a copy as…', `${projectName} copy`);
    if (!name || !name.trim()) return;
    void useProjectStore
      .getState()
      .saveAs(name.trim())
      .then((dto) => navigate(`/project/${dto.id}`))
      .catch(() => undefined); // saveError state not used for copy; a failed copy leaves everything as-is
  }, [projectName, navigate]);

  const onConflictReload = useCallback((): void => {
    if (!id) return;
    useProjectStore.getState().dismissConflict();
    void startLoad(id);
  }, [id, startLoad]);

  const onConflictOverwrite = useCallback((): void => {
    void useProjectStore.getState().overwrite();
  }, []);

  // ---- keyboard map (§4.2) ----
  const onKeyDown = useCallback(
    (e: React.KeyboardEvent): void => {
      const target = e.target as HTMLElement;
      if (target.closest('input, textarea, select, [contenteditable="true"]')) return;
      const vs = useViewerStore.getState();
      const as = useAnnotationsStore.getState();
      const page = vs.currentPage;
      const mod = e.ctrlKey || e.metaKey;

      if (e.altKey && e.key === 'ArrowLeft') {
        e.preventDefault();
        uiBack();
        return;
      }
      if (e.altKey && e.key === 'ArrowRight') {
        e.preventDefault();
        uiForward();
        return;
      }
      if (mod && (e.key === 'z' || e.key === 'Z')) {
        e.preventDefault();
        if (isObjectTool(vs.activeTool)) {
          const os = useObjectsStore.getState();
          if (e.shiftKey) os.redo();
          else os.undo();
        } else if (e.shiftKey) as.redo(page);
        else as.undo(page);
        return;
      }
      if (mod && e.key === '0') {
        e.preventDefault();
        vs.setZoomMode({ kind: 'fit-page' });
        return;
      }
      if (mod && e.key === '1') {
        e.preventDefault();
        vs.setZoomMode({ kind: 'percent', value: 100 });
        return;
      }
      if (mod && e.key === '2') {
        e.preventDefault();
        vs.setZoomMode({ kind: 'fit-width' });
        return;
      }
      if (mod || e.altKey) return;

      switch (e.key) {
        case 'PageDown':
          e.preventDefault();
          adjacent(page + 1);
          return;
        case 'PageUp':
          e.preventDefault();
          adjacent(page - 1);
          return;
        case 'ArrowDown':
          e.preventDefault();
          listRef.current?.scrollByPx(60);
          return;
        case 'ArrowUp':
          e.preventDefault();
          listRef.current?.scrollByPx(-60);
          return;
        case 'ArrowRight':
          if (vs.activeTool === 'select') {
            e.preventDefault();
            adjacent(page + 1);
          }
          return;
        case 'ArrowLeft':
          if (vs.activeTool === 'select') {
            e.preventDefault();
            adjacent(page - 1);
          }
          return;
        case 'Home':
          e.preventDefault();
          jumpTo(0);
          return;
        case 'End':
          e.preventDefault();
          jumpTo(vs.pageCount - 1);
          return;
        case '+':
        case '=':
          vs.setZoomMode({ kind: 'percent', value: stepZoomPercent(vs.zoom * 100, 1) });
          return;
        case '-':
          vs.setZoomMode({ kind: 'percent', value: stepZoomPercent(vs.zoom * 100, -1) });
          return;
        case 'Delete':
        case 'Backspace': {
          e.preventDefault();
          if (isObjectTool(vs.activeTool)) {
            const os = useObjectsStore.getState();
            if (os.selectedId) os.remove(os.selectedId);
          } else deleteSelection();
          return;
        }
        case 'Escape':
          if (isObjectTool(vs.activeTool)) {
            if (vs.activeTool === 'image' && vs.pendingImageAsset) useViewerStore.getState().setPendingImageAsset(null);
            else useObjectsStore.getState().select(null);
          } else if (as.selection.length > 0) as.setSelection([]);
          else vs.setActiveTool('select');
          return;
        default:
          break;
      }
      const tool = TOOL_MNEMONICS[e.key.toLowerCase()];
      if (tool && !e.repeat) trySelectTool(tool);
    },
    [adjacent, jumpTo, uiBack, uiForward, deleteSelection, trySelectTool],
  );

  // ---- Find (WS1 S6) ----
  const findOpen = useViewerStore((s) => s.findOpen);
  const findQuery = useViewerStore((s) => s.findQuery);
  const pages = useAnnotationsStore((s) => s.pages);
  const pageTextsRef = useRef<PageText[] | null>(null);

  // Page-sequence changes invalidate the cached per-page text (page indices shifted).
  useEffect(() => {
    pageTextsRef.current = null;
  }, [pages]);

  // Ctrl/Cmd+F opens the in-app find bar — registered at window level while the editor is mounted
  // so it works regardless of focus, and scoped to the editor so browser find is untouched
  // elsewhere (WS1 §2.4).
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if ((e.ctrlKey || e.metaKey) && (e.key === 'f' || e.key === 'F')) {
        e.preventDefault();
        useViewerStore.getState().openFind();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const runFind = useCallback(
    async (query: string): Promise<void> => {
      if (!engine) return;
      if (!pageTextsRef.current) {
        const refs = useAnnotationsStore.getState().pages;
        const texts: PageText[] = [];
        for (let i = 0; i < refs.length; i++) {
          try {
            const page = await engine.docs.getPage(refs[i].documentId, refs[i].sourcePageIndex);
            texts.push({ page: i, items: await extractPositionedText(page) });
          } catch {
            texts.push({ page: i, items: [] });
          }
        }
        pageTextsRef.current = texts;
      }
      useViewerStore.getState().setFindResults(searchAllPages(pageTextsRef.current, query));
    },
    [engine],
  );

  // Debounced search whenever the query (or page order) changes while find is open.
  useEffect(() => {
    if (!findOpen) return;
    const t = setTimeout(() => void runFind(findQuery), 200);
    return () => clearTimeout(t);
  }, [findOpen, findQuery, pages, runFind]);

  const canBack = navVersion >= 0 && engine !== null && engine.nav.canBack();
  const canForward = navVersion >= 0 && engine !== null && engine.nav.canForward();
  const upsellLabel = upsellTool ? TOOL_DEFS.find((t) => t.id === upsellTool)?.label ?? upsellTool : null;

  return (
    <div className="editor-root" onKeyDown={onKeyDown}>
      <NavBar
        projectName={projectName}
        dirty={dirty}
        saveState={saveState}
        saveError={saveError}
        canBack={canBack}
        canForward={canForward}
        onBack={uiBack}
        onForward={uiForward}
        onJump={(p) => jumpTo(p, 'jump')}
        onAdjacent={(d) => adjacent(useViewerStore.getState().currentPage + d)}
        onSave={onSave}
        onSaveAs={onSaveAs}
        onOpenOrganizer={() => useOrganizerStore.getState().setOpen(true)}
        onOpenExport={() => setExportOpen(true)}
        onOpenCompress={() => setCompressOpen(true)}
      />
      <AnnotateToolbar
        allowedTools={allowedTools}
        onLockedTool={(tool) => setUpsellTool(tool)}
        premiumFeatures={premiumFeatures}
        onLockedFeature={(feature) => setUpsellFeature(feature)}
        onSignatureTool={() => setSignatureOpen(true)}
        engine={engine}
        entitlements={entitlements}
      />
      <FindBar onJump={(p) => jumpTo(p, 'jump')} />

      <div className="editor-main">
        {loadError && (
          <div className="editor-message">
            <p className="alert-error" role="alert">
              {loadError}
            </p>
          </div>
        )}
        {!loadError && (loading || !engine) && (
          <div className="editor-message" data-testid="editor-loading">
            <p>Loading document…</p>
          </div>
        )}
        {engine && (
          <VirtualizedPageList ref={listRef} engine={engine} posRef={posRef} onScrollSettle={onScrollSettle} />
        )}
        {selectedObject && selectedObject.type === 'image' && (
          // `key` forces a remount when the selection moves to a different image object, so the
          // panel's local quality/maxDim UI state re-initializes from THAT object's own
          // `compression` settings instead of carrying over the previous image's slider state.
          <ImageCompressPanel key={selectedObject.id} object={selectedObject} />
        )}
        {sidebarOpen && (
          <AnnotationSidebar
            onNavigate={(p) => jumpTo(p, 'thumbnail')}
            maxAnnotations={entitlements ? entitlements.limits.maxAnnotationsPerProject : null}
          />
        )}
      </div>

      {upsellTool && upsellLabel && (
        <div className="modal-backdrop" onPointerDown={(e) => e.target === e.currentTarget && setUpsellTool(null)}>
          <div className="modal-card" role="dialog" aria-modal="true" aria-label="Premium tool">
            <h2>{upsellLabel} is a Premium tool</h2>
            <p className="muted">
              Upgrade to Premium to use {upsellLabel.toLowerCase()}, autosave, larger documents and unlimited exports.
            </p>
            <div className="navbar-group">
              <button type="button" className="btn btn-small" onClick={() => setUpsellTool(null)}>
                Not now
              </button>
              <span className="navbar-spacer" />
              <button type="button" className="btn btn-small btn-primary" onClick={() => navigate('/pricing')}>
                See plans
              </button>
            </div>
          </div>
        </div>
      )}

      {upsellFeature && (
        <div className="modal-backdrop" onPointerDown={(e) => e.target === e.currentTarget && setUpsellFeature(null)}>
          <div className="modal-card" role="dialog" aria-modal="true" aria-label="Premium feature">
            <h2>{FEATURE_LABELS[upsellFeature]} is a Premium feature</h2>
            <p className="muted">
              Upgrade to Premium to use {FEATURE_LABELS[upsellFeature].toLowerCase()}, autosave, larger documents and
              unlimited exports.
            </p>
            <div className="navbar-group">
              <button type="button" className="btn btn-small" onClick={() => setUpsellFeature(null)}>
                Not now
              </button>
              <span className="navbar-spacer" />
              <button type="button" className="btn btn-small btn-primary" onClick={() => navigate('/pricing')}>
                See plans
              </button>
            </div>
          </div>
        </div>
      )}

      {signatureOpen && <SignatureDialog onClose={() => setSignatureOpen(false)} />}

      {engine && organizerOpen && <ThumbnailGrid engine={engine} maxPages={entitlements ? entitlements.limits.maxPages : null} />}

      {engine && exportOpen && (
        <ExportDialog engine={engine} entitlements={entitlements} onClose={() => setExportOpen(false)} />
      )}

      {engine && compressOpen && (
        <CompressPdfDialog engine={engine} entitlements={entitlements} onClose={() => setCompressOpen(false)} />
      )}

      {saveState === 'conflict' && (
        <div className="modal-backdrop">
          <div className="modal-card" role="alertdialog" aria-modal="true" aria-label="Save conflict" data-testid="conflict-dialog">
            <h2>This project changed somewhere else</h2>
            <p className="muted">
              The copy on the server is newer than the one you loaded (it was saved from another tab or device). You
              can reload the server version (discarding your local changes) or overwrite it with your version.
            </p>
            <div className="navbar-group">
              <button type="button" className="btn btn-small" onClick={onConflictReload} data-testid="conflict-reload">
                Reload their version
              </button>
              <span className="navbar-spacer" />
              <button type="button" className="btn btn-small btn-danger" onClick={onConflictOverwrite} data-testid="conflict-overwrite">
                Overwrite with mine
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
