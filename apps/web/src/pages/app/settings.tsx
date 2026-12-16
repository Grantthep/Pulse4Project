import { AssistantSettingsCard } from '../../components/AssistantSettingsCard';
import { hasRole, updateMeSchema, updateOrgSchema } from '@cloudpulse/shared';
import { zodResolver } from '@hookform/resolvers/zod';
import { useInfiniteQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { ScrollText } from 'lucide-react';
import { useEffect, useState } from 'react';
import { useForm } from 'react-hook-form';
import { useNavigate, useParams } from 'react-router';
import { AppShell } from '../../components/AppShell';
import { Button } from '../../components/ui/button';
import { Card, CardHeader } from '../../components/ui/card';
import { EmptyState } from '../../components/ui/empty';
import { Field } from '../../components/ui/field';
import { Input } from '../../components/ui/input';
import { LoadingRows, Skeleton } from '../../components/ui/skeleton';
import { useToast } from '../../components/ui/toast';
import { api, errorMessage } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { fetchAudit, keys, useMe, useOrg } from '../../lib/queries';

export function OrgSettingsPage() {
  const { orgId = '' } = useParams();
  const org = useOrg(orgId);
  const { session } = useAuth();
  const qc = useQueryClient();
  const toast = useToast();
  const navigate = useNavigate();
  const [confirm, setConfirm] = useState('');
  const form = useForm({ resolver: zodResolver(updateOrgSchema), defaultValues: { name: '' } });
  useEffect(() => {
    if (org.data) form.reset({ name: org.data.name });
  }, [org.data, form]);

  const rename = useMutation({
    mutationFn: (body: { name: string }) => api(`/v1/orgs/${orgId}`, { method: 'PATCH', body }),
    onSuccess: () => {
      toast.success('Organization renamed.');
      void qc.invalidateQueries({ queryKey: keys.org(orgId) });
      void qc.invalidateQueries({ queryKey: keys.me });
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const leave = useMutation({
    mutationFn: () => api(`/v1/orgs/${orgId}/members/${session?.user.id}`, { method: 'DELETE' }),
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: keys.me });
      navigate('/app');
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const destroy = useMutation({
    mutationFn: () => api(`/v1/orgs/${orgId}`, { method: 'DELETE', body: { confirm } }),
    onSuccess: async () => {
      toast.success('Organization deleted.');
      await qc.invalidateQueries({ queryKey: keys.me });
      navigate('/app');
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  if (org.isPending)
    return (
      <AppShell>
        <Skeleton className="h-8 w-48" />
      </AppShell>
    );
  if (org.isError)
    return (
      <AppShell>
        <p className="text-down">{errorMessage(org.error)}</p>
      </AppShell>
    );
  const isAdmin = hasRole(org.data.role, 'admin');
  const isOwner = org.data.role === 'owner';

  return (
    <AppShell>
      <h1 className="text-2xl font-semibold tracking-tight">Settings</h1>
      <div className="mt-6 space-y-6">
        <Card>
          <CardHeader title="General" description={`Slug: ${org.data.slug} (cannot be changed)`} />
          <form
            onSubmit={form.handleSubmit((v) => rename.mutate(v))}
            className="flex flex-col gap-3 p-5 sm:flex-row sm:items-end"
            noValidate
          >
            <div className="flex-1">
              <Field label="Organization name" error={form.formState.errors.name?.message}>
                <Input disabled={!isAdmin} {...form.register('name')} />
              </Field>
            </div>
            {isAdmin && (
              <Button type="submit" loading={rename.isPending}>
                Save
              </Button>
            )}
          </form>
        </Card>

        <Card>
          <CardHeader
            title="Leave organization"
            description="You will lose access immediately. The last owner cannot leave."
          />
          <div className="p-5">
            <Button
              variant="secondary"
              loading={leave.isPending}
              onClick={() => window.confirm('Leave this organization?') && leave.mutate()}
            >
              Leave {org.data.name}
            </Button>
          </div>
        </Card>

        {isOwner && (
          <Card className="border-down/40">
            <CardHeader
              title="Delete organization"
              description="Deletes the organization and everything in it. This cannot be undone."
            />
            <div className="space-y-3 p-5">
              <Field label={`Type ${org.data.slug} to confirm`}>
                <Input
                  value={confirm}
                  onChange={(e) => setConfirm(e.target.value)}
                  autoComplete="off"
                />
              </Field>
              <Button
                variant="danger"
                disabled={confirm !== org.data.slug}
                loading={destroy.isPending}
                onClick={() => destroy.mutate()}
              >
                Delete organization
              </Button>
            </div>
          </Card>
        )}
      </div>
    </AppShell>
  );
}

export function AuditPage() {
  const { orgId = '' } = useParams();
  const org = useOrg(orgId);
  const isAdmin = org.data ? hasRole(org.data.role, 'admin') : false;
  const audit = useInfiniteQuery({
    queryKey: keys.audit(orgId),
    queryFn: ({ pageParam }) => fetchAudit(orgId, pageParam),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) => last.next_cursor ?? undefined,
    enabled: isAdmin,
  });
  const rows = audit.data?.pages.flatMap((p) => p.data) ?? [];

  return (
    <AppShell>
      <h1 className="text-2xl font-semibold tracking-tight">Audit log</h1>
      <p className="mt-1 text-sm text-muted">
        Security-relevant changes in this organization, newest first. Times shown in your local time
        zone.
      </p>
      <Card className="mt-6">
        {!org.data ? (
          <LoadingRows />
        ) : !isAdmin ? (
          <EmptyState icon={ScrollText} title="Admins only">
            Ask an owner or admin if you need to review changes.
          </EmptyState>
        ) : audit.isPending ? (
          <LoadingRows />
        ) : audit.isError ? (
          <p className="p-5 text-sm text-down">{errorMessage(audit.error)}</p>
        ) : rows.length === 0 ? (
          <EmptyState icon={ScrollText} title="No entries yet" />
        ) : (
          <>
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead className="text-left text-xs uppercase tracking-wide text-muted">
                  <tr>
                    <th scope="col" className="px-5 py-2 font-medium">
                      When
                    </th>
                    <th scope="col" className="px-5 py-2 font-medium">
                      Who
                    </th>
                    <th scope="col" className="px-5 py-2 font-medium">
                      Action
                    </th>
                    <th scope="col" className="px-5 py-2 font-medium">
                      Details
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((r) => (
                    <tr key={r.id} className="border-t border-border align-top">
                      <td className="whitespace-nowrap px-5 py-3 text-muted">
                        {new Date(r.created_at).toLocaleString()}
                      </td>
                      <td className="px-5 py-3">{r.actor_email ?? 'System'}</td>
                      <td className="px-5 py-3 font-mono text-xs">{r.action}</td>
                      <td className="px-5 py-3 font-mono text-xs text-muted">
                        {Object.keys(r.metadata).length ? JSON.stringify(r.metadata) : '—'}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {audit.hasNextPage && (
              <div className="border-t border-border p-3 text-center">
                <Button
                  variant="ghost"
                  onClick={() => audit.fetchNextPage()}
                  loading={audit.isFetchingNextPage}
                >
                  Load more
                </Button>
              </div>
            )}
          </>
        )}
      </Card>
    </AppShell>
  );
}

const TIME_ZONES: string[] = (() => {
  try {
    return Intl.supportedValuesOf('timeZone');
  } catch {
    return ['UTC'];
  }
})();

export function AccountPage() {
  const me = useMe();
  const qc = useQueryClient();
  const toast = useToast();
  const form = useForm({
    resolver: zodResolver(updateMeSchema),
    defaultValues: { display_name: '', time_zone: 'UTC' },
  });
  useEffect(() => {
    if (me.data)
      form.reset({ display_name: me.data.display_name ?? '', time_zone: me.data.time_zone });
  }, [me.data, form]);
  const save = useMutation({
    mutationFn: (body: { display_name?: string; time_zone?: string }) =>
      api('/v1/me', { method: 'PATCH', body }),
    onSuccess: () => {
      toast.success('Profile saved.');
      void qc.invalidateQueries({ queryKey: keys.me });
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  return (
    <AppShell>
      <h1 className="text-2xl font-semibold tracking-tight">Account</h1>
      <p className="mt-1 text-sm text-muted">{me.data?.email}</p>
      <Card className="mt-6">
        <CardHeader title="Profile" />
        <form
          onSubmit={form.handleSubmit((v) => save.mutate(v))}
          className="space-y-4 p-5"
          noValidate
        >
          <Field label="Display name" error={form.formState.errors.display_name?.message}>
            <Input autoComplete="name" {...form.register('display_name')} />
          </Field>
          <Field
            label="Time zone"
            error={form.formState.errors.time_zone?.message}
            hint="Used to show times in emails and reports. Data is stored in UTC."
          >
            <Input list="tz-list" {...form.register('time_zone')} />
          </Field>
          <datalist id="tz-list">
            {TIME_ZONES.map((tz) => (
              <option key={tz} value={tz} />
            ))}
          </datalist>
          <Button type="submit" loading={save.isPending}>
            Save
          </Button>
        </form>
      </Card>
      <AssistantSettingsCard />
    </AppShell>
  );
}
