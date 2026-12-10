import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Link, useNavigate } from 'react-router';
import { rememberOrg } from '../components/AppShell';
import { AuthLayout } from '../components/AuthLayout';
import { Button } from '../components/ui/button';
import { api, errorMessage } from '../lib/api';
import { useAuth } from '../lib/auth';
import { keys } from '../lib/queries';

const KEY = 'cp-pending-invite';
const TOKEN = /^cpi_[A-Za-z0-9_-]{43}$/;

/**
 * /invite#cpi_... — the token lives in the URL fragment so it never reaches server logs.
 * It is kept in sessionStorage while the person signs in or signs up.
 */
export function InvitePage() {
  const { session, loading } = useAuth();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const [token] = useState(() => {
    const fromHash = window.location.hash.slice(1);
    if (TOKEN.test(fromHash)) {
      sessionStorage.setItem(KEY, fromHash);
      window.history.replaceState(null, '', '/invite');
      return fromHash;
    }
    return sessionStorage.getItem(KEY);
  });
  const accept = useMutation({
    mutationFn: () =>
      api<{ org_id: string }>('/v1/invitations/accept', { method: 'POST', body: { token } }),
    onSuccess: async ({ org_id }) => {
      sessionStorage.removeItem(KEY);
      rememberOrg(org_id);
      await qc.invalidateQueries({ queryKey: keys.me });
      navigate(`/app/orgs/${org_id}`, { replace: true });
    },
  });

  if (!token || !TOKEN.test(token)) {
    return (
      <AuthLayout
        title="Invitation link not valid"
        subtitle="Ask the person who invited you for a new link."
      >
        <Link to="/app" className="text-sm text-accent hover:underline">
          Go to CloudPulse
        </Link>
      </AuthLayout>
    );
  }
  if (loading) return null;
  if (!session) {
    return (
      <AuthLayout
        title="You've been invited"
        subtitle="Sign in or create an account with the email address the invitation was sent to."
      >
        <div className="flex gap-3">
          <Link to="/sign-in?next=%2Finvite" className="flex-1">
            <Button className="w-full">Sign in</Button>
          </Link>
          <Link to="/sign-up?next=%2Finvite" className="flex-1">
            <Button variant="secondary" className="w-full">
              Create account
            </Button>
          </Link>
        </div>
      </AuthLayout>
    );
  }
  return (
    <AuthLayout title="Join organization" subtitle={`Signed in as ${session.user.email}.`}>
      {accept.isError && (
        <p
          role="alert"
          className="mb-4 rounded-md border border-down/40 bg-down/10 px-3 py-2 text-sm text-down"
        >
          {errorMessage(accept.error)}
        </p>
      )}
      <Button className="w-full" loading={accept.isPending} onClick={() => accept.mutate()}>
        Accept invitation
      </Button>
    </AuthLayout>
  );
}
