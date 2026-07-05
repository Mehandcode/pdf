import { useEffect } from 'react';
import { BrowserRouter } from 'react-router-dom';
import { useSessionStore } from './stores/session';
import { AppRoutes } from './routes';

export function App(): JSX.Element {
  const bootstrap = useSessionStore((s) => s.bootstrap);
  const status = useSessionStore((s) => s.status);

  useEffect(() => {
    void bootstrap();
    // Bootstrap once on mount; session actions themselves update status thereafter.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  if (status === 'idle' || status === 'loading') {
    return (
      <div className="app-splash">
        <p>Loading PDFSuite…</p>
      </div>
    );
  }

  return (
    <BrowserRouter>
      <AppRoutes />
    </BrowserRouter>
  );
}
