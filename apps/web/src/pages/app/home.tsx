import {
  createOrgSchema,
  ERROR_CATEGORY_TEXT,
  type MonitorState,
  type OrgSummary,
} from '@cloudpulse/shared';
import { zodResolver } from '@hookform/resolvers/zod';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Activity, Bell, Plus, Server } from 'lucide-react';
import { useState } from 'react';
import { useForm } from 'react-hook-form';
import { Link, Navigate, useNavigate, useParams } from 'react-router';
import { AppShell, lastOrg, rememberOrg } from '../../components/AppShell';
import { Button } from '../../components/ui/button';
import { Card, CardHeader } from '../../components/ui/card';
import { EmptyState } from '../../components/ui/empty';
import { Field } from '../../components/ui/field';
import { Input } from '../../components/ui/input';
import { LoadingRows, Skeleton } from '../../components/ui/skeleton';
import { useToast } from '../../components/ui/toast';
import { api, errorMessage } from '../../lib/api';
import {
  keys,
  useAgents,
  useDashboard,
  useMe,
  useMonitors,
  useOrg,
  type OrgDetail,
} from '../../lib/queries';
import { formatMs, formatUptime, timeAgo } from '../../components/status';
import { MonitorTable } from './monitors';
import { IncidentList } from './incidents';
import { AgentTable } from './servers';
import { useIncidents } from '../../lib/queries';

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

function Servers({ orgId }: { orgId: string }) {
  const agents = useAgents(orgId);
  return (
    <Card>
      <CardHeader
        title="Servers"
        actions={
          <Link to={`/app/orgs/${orgId}/servers`} className="text-sm text-accent hover:underline">
            Manage
          </Link>
        }
      />
      {agents.isPending ? (
        <LoadingRows rows={2} />
      ) : agents.isError ? (
        <p className="p-5 text-down">{errorMessage(agents.error)}</p>
      ) : agents.data.data.length === 0 ? (
        <EmptyState icon={Server} title="No servers yet">
          Install the agent to watch CPU, memory and disk.
        </EmptyState>
      ) : (
        <AgentTable orgId={orgId} agents={agents.data.data} />
      )}
    </Card>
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
          <Dashboard orgId={org.data.id} />
          <div className="grid gap-6 md:grid-cols-2">
            <OpenIncidents orgId={org.data.id} />
            <Servers orgId={org.data.id} />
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

function OpenIncidents({ orgId }: { orgId: string }) {
  const q = useIncidents(orgId, 'open');
  return (
    <Card>
      <CardHeader
        title="Open incidents"
        actions={
          <Link to={`/app/orgs/${orgId}/incidents`} className="text-sm text-accent hover:underline">
            All incidents
          </Link>
        }
      />
      {q.isPending ? (
        <div className="p-5">
          <LoadingRows rows={2} />
        </div>
      ) : q.data && q.data.data.length > 0 ? (
        <IncidentList orgId={orgId} incidents={q.data.data.slice(0, 5)} />
      ) : (
        <EmptyState icon={Bell} title="No open incidents">
          Set up{' '}
          <Link className="text-accent underline" to={`/app/orgs/${orgId}/notifications`}>
            Discord or Telegram alerts
          </Link>{' '}
          so you hear about the next one.
        </EmptyState>
      )}
    </Card>
  );
}

const TILES: { state: MonitorState; label: string; cls: string }[] = [
  { state: 'up', label: 'Up', cls: 'text-up' },
  { state: 'degraded', label: 'Degraded', cls: 'text-degraded' },
  { state: 'down', label: 'Down', cls: 'text-down' },
  { state: 'paused', label: 'Paused', cls: 'text-muted' },
];

function Dashboard({ orgId }: { orgId: string }) {
  const dash = useDashboard(orgId);
  const monitors = useMonitors(orgId);
  if (dash.isPending || monitors.isPending) {
    return (
      <Card className="p-5">
        <LoadingRows rows={4} />
      </Card>
    );
  }
  if (dash.isError) return <p className="text-down">{errorMessage(dash.error)}</p>;
  if (monitors.isError) return <p className="text-down">{errorMessage(monitors.error)}</p>;
  const d = dash.data;
  if (d.total === 0) {
    return (
      <Card>
        <CardHeader
          title="Monitors"
          description="Uptime checks for your websites, APIs and cron jobs."
        />
        <EmptyState icon={Activity} title="Nothing is being monitored yet">
          <ol className="mt-2 list-decimal space-y-1 pl-5 text-left">
            <li>
              Verify your domain on the{' '}
              <Link className="text-accent underline" to={`/app/orgs/${orgId}/domains`}>
                Domains
              </Link>{' '}
              page.
            </li>
            <li>
              <Link className="text-accent underline" to={`/app/orgs/${orgId}/monitors/new`}>
                Create a monitor
              </Link>{' '}
              for a URL on it, or a heartbeat for a cron job.
            </li>
          </ol>
        </EmptyState>
      </Card>
    );
  }
  return (
    <div className="space-y-6">
      <dl className="grid grid-cols-2 gap-3 md:grid-cols-6">
        {TILES.map((t) => (
          <div key={t.state} className="rounded-lg border border-border bg-surface p-4">
            <dt className="text-xs text-muted">{t.label}</dt>
            <dd
              className={`mt-1 text-2xl font-semibold tabular-nums ${d.counts[t.state] > 0 ? t.cls : 'text-fg'}`}
            >
              {d.counts[t.state]}
            </dd>
          </div>
        ))}
        <div className="rounded-lg border border-border bg-surface p-4">
          <dt className="text-xs text-muted">Uptime 24h</dt>
          <dd className="mt-1 text-2xl font-semibold tabular-nums">{formatUptime(d.uptime_24h)}</dd>
        </div>
        <div className="rounded-lg border border-border bg-surface p-4">
          <dt className="text-xs text-muted">Avg response 24h</dt>
          <dd className="mt-1 text-2xl font-semibold tabular-nums">{formatMs(d.avg_ms_24h)}</dd>
        </div>
      </dl>
      <Card>
        <CardHeader
          title="Monitors"
          description={`${d.limits.used} of ${d.limits.monitors} used`}
          actions={
            <Link
              to={`/app/orgs/${orgId}/monitors/new`}
              className="inline-flex h-8 items-center gap-1.5 rounded-md border border-border px-3 text-sm hover:bg-surface-2"
            >
              <Plus className="h-4 w-4" aria-hidden /> New
            </Link>
          }
        />
        <MonitorTable orgId={orgId} monitors={monitors.data.data} />
      </Card>
      <Card>
        <CardHeader title="Recent failures" description="Last 7 days." />
        {d.recent_failures.length === 0 ? (
          <p className="px-5 py-6 text-sm text-muted">No failed checks in the last 7 days.</p>
        ) : (
          <ul className="divide-y divide-border">
            {d.recent_failures.map((f) => (
              <li
                key={`${f.monitor_id}-${f.scheduled_for}`}
                className="flex flex-wrap items-center justify-between gap-2 px-5 py-3 text-sm"
              >
                <Link
                  to={`/app/orgs/${orgId}/monitors/${f.monitor_id}`}
                  className="font-medium hover:underline"
                >
                  {f.monitor_name}
                </Link>
                <span className="text-down">
                  {ERROR_CATEGORY_TEXT[f.error_category] ?? 'Failed'}
                  {f.status_code ? ` (${f.status_code})` : ''}
                </span>
                <span className="text-muted">{timeAgo(f.checked_at)}</span>
              </li>
            ))}
          </ul>
        )}
      </Card>
    </div>
  );
}

export type { OrgSummary };
