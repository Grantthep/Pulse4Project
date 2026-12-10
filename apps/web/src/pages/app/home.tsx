import { createOrgSchema, type OrgSummary } from '@cloudpulse/shared';
import { zodResolver } from '@hookform/resolvers/zod';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Activity, Bell, Server } from 'lucide-react';
import { useState } from 'react';
import { useForm } from 'react-hook-form';
import { Navigate, useNavigate, useParams } from 'react-router';
import { AppShell, lastOrg, rememberOrg } from '../../components/AppShell';
import { Button } from '../../components/ui/button';
import { Card, CardHeader } from '../../components/ui/card';
import { EmptyState } from '../../components/ui/empty';
import { Field } from '../../components/ui/field';
import { Input } from '../../components/ui/input';
import { Skeleton } from '../../components/ui/skeleton';
import { useToast } from '../../components/ui/toast';
import { api, errorMessage } from '../../lib/api';
import { keys, useMe, useOrg, type OrgDetail } from '../../lib/queries';

/** /app — sends the user to their last organization, their first one, or onboarding. */
export function AppHome() {
  const me = useMe();
  if (me.isPending) {
    return (
      <div className="p-8" role="status" aria-label="Loading">
        <Skeleton className="h-8 w-56" />
      </div>
    );
  }
  if (me.isError) return <p className="p-8 text-down">{errorMessage(me.error)}</p>;
  const orgs = me.data.organizations;
  if (orgs.length === 0) return <Navigate to="/app/new" replace />;
  const remembered = lastOrg();
  const target = orgs.find((o) => o.id === remembered) ?? orgs[0]!;
  return <Navigate to={`/app/orgs/${target.id}`} replace />;
}

export function slugify(name: string): string {
  return name
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40)
    .replace(/-+$/g, '');
}

export function CreateOrgPage() {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const toast = useToast();
  const me = useMe();
  const [slugTouched, setSlugTouched] = useState(false);
  const form = useForm({
    resolver: zodResolver(createOrgSchema),
    defaultValues: { name: '', slug: '' },
  });
  const create = useMutation({
    mutationFn: (body: { name: string; slug: string }) =>
      api<OrgDetail>('/v1/orgs', { method: 'POST', body }),
    onSuccess: async (org) => {
      await qc.invalidateQueries({ queryKey: keys.me });
      rememberOrg(org.id);
      toast.success(`Created ${org.name}.`);
      navigate(`/app/orgs/${org.id}`);
    },
    onError: (e) => {
      const msg = errorMessage(e);
      if (/slug/i.test(msg)) form.setError('slug', { message: msg });
      else toast.error(msg);
    },
  });
  const nameField = form.register('name');
  const first = (me.data?.organizations.length ?? 0) === 0;

  return (
    <AppShell>
      <div className="mx-auto max-w-lg">
        <h1 className="text-2xl font-semibold tracking-tight">
          {first ? 'Create your first organization' : 'New organization'}
        </h1>
        <p className="mt-1 text-sm text-muted">
          Organizations hold monitors, incidents and members. You can belong to up to three.
        </p>
        <Card className="mt-6 p-5">
          <form
            onSubmit={form.handleSubmit((v) => create.mutate(v))}
            className="space-y-4"
            noValidate
          >
            <Field label="Name" error={form.formState.errors.name?.message}>
              <Input
                {...nameField}
                onChange={(e) => {
                  void nameField.onChange(e);
                  if (!slugTouched) form.setValue('slug', slugify(e.target.value));
                }}
              />
            </Field>
            <Field
              label="Slug"
              error={form.formState.errors.slug?.message}
              hint="Used in public URLs such as status pages."
            >
              <Input {...form.register('slug', { onChange: () => setSlugTouched(true) })} />
            </Field>
            <Button type="submit" loading={create.isPending}>
              Create organization
            </Button>
          </form>
        </Card>
      </div>
    </AppShell>
  );
}

function Limit({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-md border border-border p-4">
      <dt className="text-xs uppercase tracking-wide text-muted">{label}</dt>
      <dd className="mt-1 text-lg font-semibold">{value}</dd>
    </div>
  );
}

export function OverviewPage() {
  const { orgId = '' } = useParams();
  const org = useOrg(orgId);
  return (
    <AppShell>
      {org.isPending ? (
        <Skeleton className="h-8 w-64" />
      ) : org.isError ? (
        <p className="text-down">{errorMessage(org.error)}</p>
      ) : (
        <div className="space-y-6">
          <div>
            <h1 className="text-2xl font-semibold tracking-tight">{org.data.name}</h1>
            <p className="mt-1 text-sm text-muted">
              {org.data.plan.name} plan · {org.data.member_count}{' '}
              {org.data.member_count === 1 ? 'member' : 'members'}
            </p>
          </div>
          <Card>
            <CardHeader title="Monitors" description="Uptime checks for your websites and APIs." />
            <EmptyState icon={Activity} title="Monitoring is not available yet">
              HTTP monitoring with domain verification is the next milestone (Phase 2). Nothing is
              being checked for this organization today.
            </EmptyState>
          </Card>
          <div className="grid gap-6 md:grid-cols-2">
            <Card>
              <CardHeader title="Alerts" />
              <EmptyState icon={Bell} title="Discord and Telegram alerts arrive in Phase 3" />
            </Card>
            <Card>
              <CardHeader title="Servers" />
              <EmptyState icon={Server} title="The Go server agent arrives in Phase 4" />
            </Card>
          </div>
          <Card>
            <CardHeader
              title="Plan limits"
              description="Enforced on the server. The beta is free; no payment details are ever requested."
            />
            <dl className="grid grid-cols-2 gap-3 p-5 md:grid-cols-4">
              <Limit label="Monitors" value={String(org.data.plan.limits.monitors ?? '—')} />
              <Limit
                label="Check interval"
                value={`${Math.round((org.data.plan.limits.min_interval_s ?? 300) / 60)} min`}
              />
              <Limit
                label="Raw history"
                value={`${org.data.plan.limits.raw_retention_days ?? '—'} days`}
              />
              <Limit label="Members" value={String(org.data.plan.limits.members ?? '—')} />
            </dl>
          </Card>
        </div>
      )}
    </AppShell>
  );
}

export type { OrgSummary };
