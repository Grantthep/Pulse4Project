import { createBrowserRouter, Navigate } from 'react-router';
import { RequireAuth } from './components/RequireAuth';
import { useAuth } from './lib/auth';
import { AppHome, CreateOrgPage, OverviewPage } from './pages/app/home';
import { MembersPage } from './pages/app/members';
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
  { path: '/app', element: authed(<AppHome />) },
  { path: '/app/new', element: authed(<CreateOrgPage />) },
  { path: '/app/account', element: authed(<AccountPage />) },
  { path: '/app/orgs/:orgId', element: authed(<OverviewPage />) },
  { path: '/app/orgs/:orgId/members', element: authed(<MembersPage />) },
  { path: '/app/orgs/:orgId/audit', element: authed(<AuditPage />) },
  { path: '/app/orgs/:orgId/settings', element: authed(<OrgSettingsPage />) },
  { path: '*', element: <NotFoundPage /> },
];

export const router = createBrowserRouter(routes);
