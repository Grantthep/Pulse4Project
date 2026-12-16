import { ServerDetailPage, ServersPage } from './pages/app/servers';
import { StatusPagesPage } from './pages/app/status-pages';
import { MaintenancePage } from './pages/app/maintenance';
import { UsagePage } from './pages/app/api-usage';
import { PublicStatusPage } from './pages/public/status';
import { createBrowserRouter, Navigate } from 'react-router';
import { RequireAuth } from './components/RequireAuth';
import { useAuth } from './lib/auth';
import { AppHome, CreateOrgPage, OverviewPage } from './pages/app/home';
import { DomainsPage } from './pages/app/domains';
import { IncidentDetailPage, IncidentsPage } from './pages/app/incidents';
import { NotificationsPage } from './pages/app/notifications';
import { MembersPage } from './pages/app/members';
import { MonitorDetailPage, MonitorsPage, NewMonitorPage } from './pages/app/monitors';
import { AccountPage, AuditPage, OrgSettingsPage } from './pages/app/settings';
import { ForgotPasswordPage, ResetPasswordPage, SignInPage, SignUpPage } from './pages/auth';
import { InvitePage } from './pages/invite';
import { NotFoundPage } from './pages/not-found';

function Root() {
  const { session, loading } = useAuth();
  if (loading) return null;
  return <Navigate to={session ? '/app' : '/sign-in'} replace />;
}

const authed = (el: React.ReactNode) => <RequireAuth>{el}</RequireAuth>;

export const routes = [
  { path: '/', element: <Root /> },
  { path: '/sign-in', element: <SignInPage /> },
  { path: '/sign-up', element: <SignUpPage /> },
  { path: '/forgot-password', element: <ForgotPasswordPage /> },
  { path: '/reset-password', element: authed(<ResetPasswordPage />) },
  { path: '/invite', element: <InvitePage /> },
  { path: '/status/:slug', element: <PublicStatusPage /> },
  { path: '/app', element: authed(<AppHome />) },
  { path: '/app/new', element: authed(<CreateOrgPage />) },
  { path: '/app/account', element: authed(<AccountPage />) },
  { path: '/app/orgs/:orgId', element: authed(<OverviewPage />) },
  { path: '/app/orgs/:orgId/monitors', element: authed(<MonitorsPage />) },
  { path: '/app/orgs/:orgId/monitors/new', element: authed(<NewMonitorPage />) },
  { path: '/app/orgs/:orgId/monitors/:monitorId', element: authed(<MonitorDetailPage />) },
  { path: '/app/orgs/:orgId/servers', element: authed(<ServersPage />) },
  { path: '/app/orgs/:orgId/servers/:agentId', element: authed(<ServerDetailPage />) },
  { path: '/app/orgs/:orgId/status-pages', element: authed(<StatusPagesPage />) },
  { path: '/app/orgs/:orgId/maintenance', element: authed(<MaintenancePage />) },
  { path: '/app/orgs/:orgId/usage', element: authed(<UsagePage />) },
  { path: '/app/orgs/:orgId/domains', element: authed(<DomainsPage />) },
  { path: '/app/orgs/:orgId/incidents', element: authed(<IncidentsPage />) },
  { path: '/app/orgs/:orgId/incidents/:incidentId', element: authed(<IncidentDetailPage />) },
  { path: '/app/orgs/:orgId/notifications', element: authed(<NotificationsPage />) },
  { path: '/app/orgs/:orgId/members', element: authed(<MembersPage />) },
  { path: '/app/orgs/:orgId/audit', element: authed(<AuditPage />) },
  { path: '/app/orgs/:orgId/settings', element: authed(<OrgSettingsPage />) },
  { path: '*', element: <NotFoundPage /> },
];

export const router = createBrowserRouter(routes);
