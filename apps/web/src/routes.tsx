import type { ReactNode } from 'react';
import { Navigate, Route, Routes } from 'react-router-dom';
import { useSessionStore } from './stores/session';
import { LoginPage } from './features/auth/LoginPage';
import { RegisterPage } from './features/auth/RegisterPage';
import { DashboardPage } from './features/dashboard/DashboardPage';
import { PricingPage } from './features/billing/PricingPage';
import { BillingSuccessPage } from './features/billing/BillingSuccessPage';
import { EditorPage } from './features/viewer/EditorPage';
import { ComparePage } from './features/compare/ComparePage';

function RequireAuth({ children }: { children: ReactNode }): JSX.Element {
  const status = useSessionStore((s) => s.status);
  if (status === 'unauthenticated') return <Navigate to="/login" replace />;
  return <>{children}</>;
}

function RedirectIfAuthed({ children }: { children: ReactNode }): JSX.Element {
  const status = useSessionStore((s) => s.status);
  if (status === 'authenticated') return <Navigate to="/dashboard" replace />;
  return <>{children}</>;
}

export function AppRoutes(): JSX.Element {
  const status = useSessionStore((s) => s.status);

  return (
    <Routes>
      <Route
        path="/login"
        element={
          <RedirectIfAuthed>
            <LoginPage />
          </RedirectIfAuthed>
        }
      />
      <Route
        path="/register"
        element={
          <RedirectIfAuthed>
            <RegisterPage />
          </RedirectIfAuthed>
        }
      />
      <Route path="/pricing" element={<PricingPage />} />
      <Route
        path="/billing/success"
        element={
          <RequireAuth>
            <BillingSuccessPage />
          </RequireAuth>
        }
      />
      <Route
        path="/dashboard"
        element={
          <RequireAuth>
            <DashboardPage />
          </RequireAuth>
        }
      />
      <Route
        path="/project/:id"
        element={
          <RequireAuth>
            <EditorPage />
          </RequireAuth>
        }
      />
      <Route
        path="/compare"
        element={
          <RequireAuth>
            <ComparePage />
          </RequireAuth>
        }
      />
      <Route
        path="/"
        element={<Navigate to={status === 'authenticated' ? '/dashboard' : '/login'} replace />}
      />
      <Route
        path="*"
        element={<Navigate to={status === 'authenticated' ? '/dashboard' : '/login'} replace />}
      />
    </Routes>
  );
}
