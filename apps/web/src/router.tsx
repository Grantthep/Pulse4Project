import { lazy, Suspense } from 'react';
import { createBrowserRouter } from 'react-router';
import { siteRoutes } from './site/routes';
import { RequireAuth } from './components/RequireAuth';
import { ForgotPasswordPage, ResetPasswordPage, SignInPage, SignUpPage } from './pages/auth';
import { InvitePage } from './pages/invite';
import { NotFoundPage } from './pages/not-found';

// Signed-in pages and public status pages load on demand; the marketing site and auth pages
// stay in the main bundle so prerendered pages become interactive quickly.
const ServerDetailPage = lazy(() =>
  import('./pages/app/servers').then((m) => ({ default: m.ServerDetailPage })),
);
const ServersPage = lazy(() =>
  import('./pages/app/servers').then((m) => ({ default: m.ServersPage })),
);
const StatusPagesPage = lazy(() =>
  import('./pages/app/status-pages').then((m) => ({ default: m.StatusPagesPage })),
);
const MaintenancePage = lazy(() =>
  import('./pages/app/maintenance').then((m) => ({ default: m.MaintenancePage })),
);
const UsagePage = lazy(() =>
  import('./pages/app/api-usage').then((m) => ({ default: m.UsagePage })),
);
const ReportsPage = lazy(() =>
  import('./pages/app/reports').then((m) => ({ default: m.ReportsPage })),
);
const PublicStatusPage = lazy(() =>
  import('./pages/public/status').then((m) => ({ default: m.PublicStatusPage })),
);
const AppHome = lazy(() => import('./pages/app/home').then((m) => ({ default: m.AppHome })));
const CreateOrgPage = lazy(() =>
  import('./pages/app/home').then((m) => ({ default: m.CreateOrgPage })),
);
const OverviewPage = lazy(() =>
  import('./pages/app/home').then((m) => ({ default: m.OverviewPage })),
);
const DomainsPage = lazy(() =>
  import('./pages/app/domains').then((m) => ({ default: m.DomainsPage })),
);
const IncidentDetailPage = lazy(() =>
  import('./pages/app/incidents').then((m) => ({ default: m.IncidentDetailPage })),
);
const IncidentsPage = lazy(() =>
  import('./pages/app/incidents').then((m) => ({ default: m.IncidentsPage })),
);
const NotificationsPage = lazy(() =>
  import('./pages/app/notifications').then((m) => ({ default: m.NotificationsPage })),
);
const MembersPage = lazy(() =>
  import('./pages/app/members').then((m) => ({ default: m.MembersPage })),
);
const MonitorDetailPage = lazy(() =>
  import('./pages/app/monitors').then((m) => ({ default: m.MonitorDetailPage })),
);
const MonitorsPage = lazy(() =>
  import('./pages/app/monitors').then((m) => ({ default: m.MonitorsPage })),
);
const NewMonitorPage = lazy(() =>
  import('./pages/app/monitors').then((m) => ({ default: m.NewMonitorPage })),
);
const AccountPage = lazy(() =>
  import('./pages/app/settings').then((m) => ({ default: m.AccountPage })),
);
const AuditPage = lazy(() =>
  import('./pages/app/settings').then((m) => ({ default: m.AuditPage })),
);
const OrgSettingsPage = lazy(() =>
  import('./pages/app/settings').then((m) => ({ default: m.OrgSettingsPage })),
);

const page = (el: React.ReactNode) => <Suspense fallback={null}>{el}</Suspense>;

const authed = (el: React.ReactNode) => <RequireAuth>{page(el)}</RequireAuth>;

export const routes = [
  ...siteRoutes,
  { path: '/sign-in', element: <SignInPage /> },
  { path: '/sign-up', element: <SignUpPage /> },
  { path: '/forgot-password', element: <ForgotPasswordPage /> },
  { path: '/reset-password', element: authed(<ResetPasswordPage />) },
  { path: '/invite', element: <InvitePage /> },
  { path: '/status/:slug', element: page(<PublicStatusPage />) },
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
  { path: '/app/orgs/:orgId/reports', element: authed(<ReportsPage />) },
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
