import { useCallback, useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import type { EntitlementsDTO, ProjectSummaryDTO } from '@pdfsuite/shared';
import { entitlementsApi, projectsApi } from '../../api/client';
import { useSessionStore } from '../../stores/session';
import { PlanBadge } from './PlanBadge';
import { UsageMeters } from './UsageMeters';
import { CreateProjectForm } from './CreateProjectForm';
import { ProjectList } from './ProjectList';
import { SubscriptionPanel } from '../billing/SubscriptionPanel';

export function DashboardPage(): JSX.Element {
  const navigate = useNavigate();
  const user = useSessionStore((s) => s.user);
  const logout = useSessionStore((s) => s.logout);

  const [entitlements, setEntitlements] = useState<EntitlementsDTO | null>(null);
  const [projects, setProjects] = useState<ProjectSummaryDTO[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [ent, list] = await Promise.all([entitlementsApi.me(), projectsApi.list({ limit: 100 })]);
      setEntitlements(ent);
      setProjects(list.projects);
      setTotal(list.total);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load dashboard.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  async function handleLogout(): Promise<void> {
    await logout();
    navigate('/login', { replace: true });
  }

  const atProjectLimit = entitlements
    ? entitlements.limits.maxProjects !== -1 && total >= entitlements.limits.maxProjects
    : false;

  return (
    <div className="page-shell">
      <header className="topbar">
        <h1>PDFSuite</h1>
        <div className="topbar-right">
          {entitlements && <PlanBadge plan={entitlements.plan} />}
          <span className="muted">{user?.displayName}</span>
          <Link className="btn btn-small" to="/pricing">
            Pricing
          </Link>
          <button className="btn btn-small" onClick={() => void handleLogout()}>
            Log out
          </button>
        </div>
      </header>

      <main className="page-content">
        {error && (
          <p className="alert-error" role="alert">
            {error}
          </p>
        )}

        {loading ? (
          <p>Loading…</p>
        ) : (
          <>
            {entitlements && (
              <section className="card">
                <h2>Usage</h2>
                <UsageMeters entitlements={entitlements} />
              </section>
            )}

            <SubscriptionPanel />

            <CreateProjectForm
              disabled={atProjectLimit}
              disabledReason="You've reached your plan's project limit. Upgrade to Premium for more."
              onCreated={(id) => navigate(`/project/${id}`)}
            />

            <section>
              <h2>Your projects</h2>
              <ProjectList projects={projects} onChanged={() => void refresh()} />
            </section>
          </>
        )}
      </main>
    </div>
  );
}
