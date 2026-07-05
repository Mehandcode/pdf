// /compare route (Stage 6, docs/architecture/02-export-compare.md): setup (two document pickers)
// then result navigation, backed by `stores/compare.ts` + the non-reactive `CompareEngineContext`.
import { useEffect } from 'react';
import { Link } from 'react-router-dom';
import { destroyCompareEngineContext } from '../../engine/CompareEngineContext';
import { useCompareStore } from '../../stores/compare';
import { CompareResults } from './CompareResults';
import { CompareSetup } from './CompareSetup';

export function ComparePage(): JSX.Element {
  const status = useCompareStore((s) => s.status);
  const reset = useCompareStore((s) => s.reset);

  // Fresh compare session per route visit; tear down loaded pdf.js documents on the way out
  // (§11.3 cancellation/lifecycle — project-document proxies belong to the editor's own registry
  // and are never touched here).
  useEffect(() => {
    return () => {
      reset();
      destroyCompareEngineContext();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const showResults = status === 'running' || status === 'ready' || (status === 'error' && useCompareStore.getState().result !== null);

  return (
    <div className="page-shell">
      <header className="topbar">
        <Link className="btn btn-small" to="/dashboard">
          ← Dashboard
        </Link>
        <h1>Compare</h1>
      </header>
      <main>{showResults ? <CompareResults /> : <CompareSetup />}</main>
    </div>
  );
}
