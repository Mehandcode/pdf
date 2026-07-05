// Compare result view (02-export-compare.md §9): summary + next/prev + back/forward hunk
// navigation (NavigationHistory<{pairIndex,hunkIndex}>, §9.3), side-by-side / unified rendering
// modes (§9.1), and a per-pair text/raster toggle (§9.4/§10).
import { useEffect, useMemo, useRef, useState } from 'react';
import type { RasterCompareResult } from '@pdfsuite/pdf-engine';
import { getSidePdf } from '../../engine/CompareEngineContext';
import { computeRasterForPair, useCompareStore } from '../../stores/compare';
import { ComparePageCanvas, type OverlayGroup } from './ComparePageCanvas';

const RASTER_CACHE_CAP = 12;

export function CompareResults(): JSX.Element {
  const status = useCompareStore((s) => s.status);
  const result = useCompareStore((s) => s.result);
  const pairing = useCompareStore((s) => s.pairing);
  const stops = useCompareStore((s) => s.stops);
  const activeStopIndex = useCompareStore((s) => s.activeStopIndex);
  const pairMode = useCompareStore((s) => s.pairMode);
  const viewMode = useCompareStore((s) => s.viewMode);
  const next = useCompareStore((s) => s.next);
  const prev = useCompareStore((s) => s.prev);
  const navBack = useCompareStore((s) => s.navBack);
  const navForward = useCompareStore((s) => s.navForward);
  const canNavBack = useCompareStore((s) => s.canNavBack());
  const canNavForward = useCompareStore((s) => s.canNavForward());
  const setPairMode = useCompareStore((s) => s.setPairMode);
  const setViewMode = useCompareStore((s) => s.setViewMode);
  const goToStop = useCompareStore((s) => s.goToStop);
  const reset = useCompareStore((s) => s.reset);

  const rasterCacheRef = useRef<Map<number, RasterCompareResult>>(new Map());
  const [, setRasterTick] = useState(0);

  const activeHunk = useMemo(() => {
    if (!result || activeStopIndex < 0) return null;
    const id = stops[activeStopIndex];
    return result.hunks.find((h) => h.id === id) ?? null;
  }, [result, stops, activeStopIndex]);

  const activePairIndex = activeHunk?.pairIndex ?? 0;
  const pair = result?.pagePairs[activePairIndex] ?? pairing[activePairIndex] ?? null;
  const mode = pairMode[activePairIndex] ?? 'text';

  const pairHunks = useMemo(() => {
    if (!result) return [];
    return result.hunks.filter((h) => h.pairIndex === activePairIndex && h.op !== 'equal');
  }, [result, activePairIndex]);

  useEffect(() => {
    if (mode !== 'raster' || !pair) return;
    if (rasterCacheRef.current.has(activePairIndex)) return;
    let cancelled = false;
    void computeRasterForPair(activePairIndex, pair.aPage, pair.bPage).then((r) => {
      if (cancelled) return;
      rasterCacheRef.current.set(activePairIndex, r);
      if (rasterCacheRef.current.size > RASTER_CACHE_CAP) {
        const firstKey = rasterCacheRef.current.keys().next().value as number | undefined;
        if (firstKey !== undefined) rasterCacheRef.current.delete(firstKey);
      }
      setRasterTick((t) => t + 1);
    });
    return () => {
      cancelled = true;
    };
  }, [mode, pair, activePairIndex]);

  if (!result) {
    return (
      <div className="page-content">
        <p className="muted">Comparing…</p>
      </div>
    );
  }

  const aOverlays: OverlayGroup[] = pairHunks.flatMap((h) =>
    h.a ? [{ rects: h.a.rects, fill: h.id === activeHunk?.id ? 'rgba(248,81,73,0.55)' : 'rgba(248,81,73,0.35)', strike: '#b3261e' }] : [],
  );
  const bOverlays: OverlayGroup[] = pairHunks.flatMap((h) =>
    h.b ? [{ rects: h.b.rects, fill: h.id === activeHunk?.id ? 'rgba(46,160,67,0.55)' : 'rgba(46,160,67,0.35)' }] : [],
  );

  const raster = mode === 'raster' ? (rasterCacheRef.current.get(activePairIndex) ?? null) : null;

  const aPdf = getSidePdf('A');
  const bPdf = getSidePdf('B');

  return (
    <div className="page-content compare-results">
      <div className="editor-navbar" role="toolbar" aria-label="Compare navigation">
        <strong data-testid="compare-counts">
          {result.counts.added} added · {result.counts.removed} removed · {result.counts.changed} changed
        </strong>
        <span className="muted">{stops.length > 0 ? `${activeStopIndex + 1} / ${stops.length}` : 'No differences'}</span>
        {status === 'running' && <span className="muted">Comparing… {result.pagePairs.length}/{pairing.length} pairs</span>}
        <span className="navbar-spacer" />
        <button type="button" className="btn btn-small" onClick={navBack} disabled={!canNavBack} aria-label="Back" data-testid="compare-nav-back">
          ⇦
        </button>
        <button type="button" className="btn btn-small" onClick={navForward} disabled={!canNavForward} aria-label="Forward" data-testid="compare-nav-forward">
          ⇨
        </button>
        <button type="button" className="btn btn-small" onClick={prev} disabled={stops.length === 0} data-testid="compare-prev">
          Prev
        </button>
        <button type="button" className="btn btn-small" onClick={next} disabled={stops.length === 0} data-testid="compare-next">
          Next
        </button>
        <select className="input input-zoom-mode" value={viewMode} onChange={(e) => setViewMode(e.target.value as 'side-by-side' | 'unified')}>
          <option value="side-by-side">Side by side</option>
          <option value="unified">Unified</option>
        </select>
        <label className="toolbar-field">
          <input type="checkbox" checked={mode === 'raster'} onChange={(e) => setPairMode(activePairIndex, e.target.checked ? 'raster' : 'text')} />
          Pixel compare
        </label>
        <button type="button" className="btn btn-small" onClick={reset}>
          New comparison
        </button>
      </div>

      {pair && viewMode === 'side-by-side' && (
        <div className="compare-side-by-side">
          <ComparePageCanvas
            pdf={aPdf}
            pageIndex={pair.aPage}
            overlays={mode === 'text' ? aOverlays : []}
            raster={raster}
            label={pair.aPage !== null ? `A — page ${pair.aPage + 1}` : 'A — (no page)'}
          />
          <ComparePageCanvas
            pdf={bPdf}
            pageIndex={pair.bPage}
            overlays={mode === 'text' ? bOverlays : []}
            raster={raster}
            label={pair.bPage !== null ? `B — page ${pair.bPage + 1}` : 'B — (no page)'}
          />
        </div>
      )}

      {pair && viewMode === 'unified' && (
        <div className="compare-unified">
          <ComparePageCanvas
            pdf={bPdf}
            pageIndex={pair.bPage}
            overlays={mode === 'text' ? bOverlays : []}
            raster={raster}
            label={pair.bPage !== null ? `B — page ${pair.bPage + 1}` : 'B — (no page)'}
          />
          <div className="card compare-deletions-gutter">
            <h3>Removed text on this page</h3>
            {pairHunks.filter((h) => h.op === 'delete').length === 0 && <p className="muted">None.</p>}
            <ul className="plan-features">
              {pairHunks
                .filter((h) => h.op === 'delete')
                .map((h) => (
                  <li key={h.id} style={{ textDecoration: 'line-through' }}>
                    {h.text}
                  </li>
                ))}
            </ul>
          </div>
        </div>
      )}

      <div className="card compare-stop-list">
        <h3>Changes ({stops.length})</h3>
        {stops.length === 0 && <p className="muted">No differences found.</p>}
        <ul className="plan-features">
          {stops.map((id, i) => {
            const h = result.hunks.find((hh) => hh.id === id);
            if (!h) return null;
            return (
              <li key={id}>
                <button
                  type="button"
                  className={`link-button${i === activeStopIndex ? ' compare-stop-active' : ''}`}
                  onClick={() => goToStop(i)}
                  data-testid={`compare-stop-${i}`}
                >
                  Pair {h.pairIndex + 1} — {h.changePartner !== null ? 'changed' : h.op}: {h.text.slice(0, 60)}
                </button>
              </li>
            );
          })}
        </ul>
      </div>
    </div>
  );
}
