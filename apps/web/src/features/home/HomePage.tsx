// Home / Recent Files — the first screen an authenticated user sees (WS1 S1). Evolution of the
// former DashboardPage: a Recent Files hero on top, then every previous dashboard section
// (create, all-projects, usage, subscription) preserved below. Data-fetching container; the
// hero itself is the pure, tested RecentFiles component.
import { useCallback, useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import type { EntitlementsDTO, ProjectSummaryDTO } from '@pdfsuite/shared';
import { entitlementsApi, projectsApi } from '../../api/client';
import { useSessionStore } from '../../stores/session';
import { PlanBadge } from '../dashboard/PlanBadge';
import { UsageMeters } from '../dashboard/UsageMeters';
import { CreateProjectForm } from '../dashboard/CreateProjectForm';
import { ProjectList } from '../dashboard/ProjectList';
import { SubscriptionPanel } from '../billing/SubscriptionPanel';
import { RecentFiles } from './RecentFiles';

export function HomePage(): JSX.Element {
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
      setError(err instanceof Error ? err.message : 'Failed to load your documents.');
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
          <Link className="btn btn-small" to="/pricing" title="View plans and upgrade options.">
            Pricing
          </Link>
          <button className="btn btn-small" onClick={() => void handleLogout()} title="Sign out of your account.">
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
            <RecentFiles projects={projects} onOpen={(id) => navigate(`/project/${id}`)} />

            <CreateProjectForm
              disabled={atProjectLimit}
              disabledReason="You've reached your plan's project limit. Upgrade to Premium for more."
              onCreated={(id) => navigate(`/project/${id}`)}
            />

            <section>
              <h2>All projects</h2>
              <ProjectList projects={projects} onChanged={() => void refresh()} />
            </section>

            {entitlements && (
              <section className="card">
                <h2>Usage</h2>
                <UsageMeters entitlements={entitlements} />
              </section>
            )}

            <SubscriptionPanel />
          </>
        )}
      </main>
    </div>
  );
}
