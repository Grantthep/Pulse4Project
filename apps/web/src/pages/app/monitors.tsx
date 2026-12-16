import { ERROR_CATEGORY_TEXT, hasRole, type CheckResult, type Monitor } from '@cloudpulse/shared';
import { useInfiniteQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import {
  Activity,
  ArrowLeft,
  Check,
  Copy,
  Pause,
  Pencil,
  Play,
  Plus,
  RotateCw,
  Trash2,
} from 'lucide-react';
import { useState } from 'react';
import { Link, useLocation, useNavigate, useParams } from 'react-router';
import { AppShell } from '../../components/AppShell';
import { ResponseChart } from '../../components/ResponseChart';
import {
  formatMs,
  formatUptime,
  intervalLabel,
  StateBadge,
  timeAgo,
} from '../../components/status';
import { Button } from '../../components/ui/button';
import { Card, CardHeader } from '../../components/ui/card';
import { EmptyState } from '../../components/ui/empty';
import { LoadingRows, Skeleton } from '../../components/ui/skeleton';
import { useToast } from '../../components/ui/toast';
import { api, ApiError, errorMessage } from '../../lib/api';
import { config } from '../../lib/config';
import {
  fetchResults,
  monitorKeys,
  useMonitor,
  useMonitors,
  useOrg,
  useSeries,
} from '../../lib/queries';
import { initialValues, MonitorForm, type toBody } from './monitor-form';

function target(m: Monitor): string {
  if (m.type === 'heartbeat') return 'Heartbeat';
  return m.url ?? '';
}

export function MonitorsPage() {
  const { orgId = '' } = useParams();
  const org = useOrg(orgId);
  const monitors = useMonitors(orgId);
  const canWrite = org.data ? hasRole(org.data.role, 'member') : false;
  const limit = org.data?.plan.limits.monitors;

  return (
    <AppShell>
      <div className="space-y-6">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div>
            <h1 className="text-2xl font-semibold tracking-tight">Monitors</h1>
            <p className="mt-1 text-sm text-muted">
              {monitors.data
                ? `${monitors.data.data.length}${limit ? ` of ${limit}` : ''} used`
                : ' '}
            </p>
          </div>
          {canWrite && (
            <Link
              to={`/app/orgs/${orgId}/monitors/new`}
              className="inline-flex h-9 items-center gap-2 rounded-md bg-accent px-4 text-sm font-medium text-accent-fg hover:bg-electric-600"
            >
              <Plus className="h-4 w-4" aria-hidden /> New monitor
            </Link>
          )}
        </div>
        <Card>
          {monitors.isPending ? (
            <div className="p-5">
              <LoadingRows rows={4} />
            </div>
          ) : monitors.isError ? (
            <p className="p-5 text-down">{errorMessage(monitors.error)}</p>
          ) : monitors.data.data.length === 0 ? (
            <EmptyState icon={Activity} title="No monitors yet">
              Verify a domain under{' '}
              <Link className="text-accent underline" to={`/app/orgs/${orgId}/domains`}>
                Domains
              </Link>
              , then create your first monitor.
            </EmptyState>
          ) : (
            <MonitorTable orgId={orgId} monitors={monitors.data.data} />
          )}
        </Card>
      </div>
    </AppShell>
  );
}

export function MonitorTable({ orgId, monitors }: { orgId: string; monitors: Monitor[] }) {
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-sm">
        <thead className="border-b border-border text-left text-xs text-muted">
          <tr>
            <th className="px-5 py-2 font-medium">Monitor</th>
            <th className="px-3 py-2 font-medium">Status</th>
            <th className="px-3 py-2 text-right font-medium">Uptime 24h</th>
            <th className="px-3 py-2 text-right font-medium">Last response</th>
            <th className="px-5 py-2 text-right font-medium">Last check</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-border">
          {monitors.map((m) => (
            <tr key={m.id} className="hover:bg-surface-2/50">
              <td className="max-w-xs px-5 py-3">
                <Link
                  to={`/app/orgs/${orgId}/monitors/${m.id}`}
                  className="font-medium text-fg hover:underline"
                >
                  {m.name}
                </Link>
                <p className="truncate text-xs text-muted">
                  {target(m)} · every {intervalLabel(m.interval_s)}
                </p>
              </td>
              <td className="px-3 py-3">
                <StateBadge state={m.state} />
                {m.needs_attention && <p className="mt-1 text-xs text-degraded">Needs attention</p>}
              </td>
              <td className="px-3 py-3 text-right tabular-nums">{formatUptime(m.uptime_24h)}</td>
              <td className="px-3 py-3 text-right tabular-nums">
                {m.type === 'heartbeat'
                  ? timeAgo(m.last_heartbeat_at)
                  : formatMs(m.last_response_ms)}
              </td>
              <td className="px-5 py-3 text-right text-muted">{timeAgo(m.last_checked_at)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function problemFields(e: unknown): Record<string, string> {
  if (!(e instanceof ApiError)) return { form: errorMessage(e) };
  const out: Record<string, string> = {};
  for (const f of e.problem.errors ?? []) out[f.path.split('.')[0] ?? 'form'] ??= f.message;
  if (Object.keys(out).length === 0) out.form = e.message;
  if (e.code === 'DOMAIN_NOT_VERIFIED') out.url = e.message;
  return out;
}

export function NewMonitorPage() {
  const { orgId = '' } = useParams();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const create = useMutation({
    mutationFn: (body: ReturnType<typeof toBody>) =>
      api<{ monitor: Monitor; heartbeat_token: string | null }>(`/v1/orgs/${orgId}/monitors`, {
        method: 'POST',
        body,
      }),
    onSuccess: (res) => {
      void qc.invalidateQueries({ queryKey: monitorKeys.monitors(orgId) });
      void navigate(`/app/orgs/${orgId}/monitors/${res.monitor.id}`, {
        state: res.heartbeat_token ? { heartbeatToken: res.heartbeat_token } : undefined,
      });
    },
  });
  return (
    <AppShell>
      <div className="mx-auto max-w-3xl space-y-4">
        <BackLink orgId={orgId} />
        <Card>
          <CardHeader title="New monitor" />
          <MonitorForm
            mode="create"
            initial={initialValues()}
            submitting={create.isPending}
            serverErrors={create.error ? problemFields(create.error) : undefined}
            onSubmit={(b) => create.mutate(b)}
          />
        </Card>
      </div>
    </AppShell>
  );
}

function BackLink({ orgId }: { orgId: string }) {
  return (
    <Link
      to={`/app/orgs/${orgId}/monitors`}
      className="inline-flex items-center gap-1 text-sm text-muted hover:text-fg"
    >
      <ArrowLeft className="h-4 w-4" aria-hidden /> Monitors
    </Link>
  );
}

function HeartbeatToken({ token }: { token: string }) {
  const [copied, setCopied] = useState(false);
  const url = `${config.apiUrl}/heartbeat/${token}`;
  const cmd = `curl -fsS -m 10 --retry 3 ${url}`;
  return (
    <div className="space-y-2 rounded-md border border-electric-500/40 bg-electric-500/5 p-4 text-sm">
      <p className="font-medium text-fg">Your heartbeat URL (shown once, copy it now)</p>
      <p className="text-muted">
        Call it at the end of your job. A ping every interval keeps the monitor up.
      </p>
      <div className="flex items-center gap-2">
        <code className="min-w-0 flex-1 break-all rounded bg-surface-2 px-2 py-1 font-mono text-xs">
          {cmd}
        </code>
        <Button
          variant="ghost"
          size="icon"
          aria-label="Copy command"
          onClick={async () => {
            await navigator.clipboard.writeText(cmd);
            setCopied(true);
          }}
        >
          {copied ? (
            <Check className="h-4 w-4" aria-hidden />
          ) : (
            <Copy className="h-4 w-4" aria-hidden />
          )}
        </Button>
      </div>
    </div>
  );
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-md border border-border p-3">
      <dt className="text-xs text-muted">{label}</dt>
      <dd className="mt-1 text-lg font-semibold tabular-nums text-fg">{value}</dd>
    </div>
  );
}

function ResultsTable({ orgId, monitorId }: { orgId: string; monitorId: string }) {
  const [failuresOnly, setFailuresOnly] = useState(false);
  const q = useInfiniteQuery({
    queryKey: monitorKeys.results(orgId, monitorId, failuresOnly),
    queryFn: ({ pageParam }) => fetchResults(orgId, monitorId, failuresOnly, pageParam),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) => last.next_before ?? undefined,
  });
  const rows: CheckResult[] = q.data?.pages.flatMap((p) => p.data) ?? [];
  return (
    <Card>
      <CardHeader
        title="Check history"
        description="Raw results are kept for 7 days."
        actions={
          <label className="flex items-center gap-2 text-sm text-muted">
            <input
              type="checkbox"
              checked={failuresOnly}
              onChange={(e) => setFailuresOnly(e.target.checked)}
            />
            Failures only
          </label>
        }
      />
      {q.isPending ? (
        <div className="p-5">
          <LoadingRows />
        </div>
      ) : rows.length === 0 ? (
        <p className="px-5 py-8 text-center text-sm text-muted">No checks yet.</p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="border-b border-border text-left text-xs text-muted">
              <tr>
                <th className="px-5 py-2 font-medium">Time</th>
                <th className="px-3 py-2 font-medium">Result</th>
                <th className="px-3 py-2 text-right font-medium">Status code</th>
                <th className="px-5 py-2 text-right font-medium">Response</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {rows.map((r) => (
                <tr key={r.scheduled_for}>
                  <td className="px-5 py-2 text-muted">
                    {new Date(r.checked_at).toLocaleString()}
                  </td>
                  <td
                    className={
                      r.ok
                        ? r.degraded
                          ? 'px-3 py-2 text-degraded'
                          : 'px-3 py-2 text-up'
                        : 'px-3 py-2 text-down'
                    }
                  >
                    {r.ok
                      ? r.degraded
                        ? 'Slow'
                        : 'OK'
                      : (ERROR_CATEGORY_TEXT[r.error_category] ?? 'Failed')}
                  </td>
                  <td className="px-3 py-2 text-right tabular-nums">{r.status_code ?? '—'}</td>
                  <td className="px-5 py-2 text-right tabular-nums">{formatMs(r.response_ms)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {q.hasNextPage && (
        <div className="border-t border-border p-3 text-center">
          <Button
            variant="secondary"
            size="sm"
            loading={q.isFetchingNextPage}
            onClick={() => void q.fetchNextPage()}
          >
            Load older
          </Button>
        </div>
      )}
    </Card>
  );
}

export function MonitorDetailPage() {
  const { orgId = '', monitorId = '' } = useParams();
  const location = useLocation();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const toast = useToast();
  const org = useOrg(orgId);
  const q = useMonitor(orgId, monitorId);
  const [range, setRange] = useState<'24h' | '7d'>('24h');
  const series = useSeries(orgId, monitorId, range);
  const [editing, setEditing] = useState(false);
  const [newToken, setNewToken] = useState<string | null>(
    (location.state as { heartbeatToken?: string } | null)?.heartbeatToken ?? null,
  );
  const role = org.data?.role;
  const canWrite = role ? hasRole(role, 'member') : false;
  const canDelete = role ? hasRole(role, 'admin') : false;

  const refresh = () => {
    void qc.invalidateQueries({ queryKey: monitorKeys.monitors(orgId) });
  };
  const toggle = useMutation({
    mutationFn: (action: 'pause' | 'resume') =>
      api<Monitor>(`/v1/orgs/${orgId}/monitors/${monitorId}/${action}`, { method: 'POST' }),
    onSuccess: (m) => {
      refresh();
      toast.success(m.paused ? 'Monitor paused.' : 'Monitor resumed.');
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const update = useMutation({
    mutationFn: (body: ReturnType<typeof toBody>) =>
      api<Monitor>(`/v1/orgs/${orgId}/monitors/${monitorId}`, { method: 'PATCH', body }),
    onSuccess: () => {
      refresh();
      setEditing(false);
      toast.success('Monitor saved.');
    },
  });
  const remove = useMutation({
    mutationFn: () => api(`/v1/orgs/${orgId}/monitors/${monitorId}`, { method: 'DELETE' }),
    onSuccess: () => {
      refresh();
      toast.success('Monitor deleted.');
      void navigate(`/app/orgs/${orgId}/monitors`);
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const rotate = useMutation({
    mutationFn: () =>
      api<{ heartbeat_token: string }>(`/v1/orgs/${orgId}/monitors/${monitorId}/rotate-token`, {
        method: 'POST',
      }),
    onSuccess: (r) => setNewToken(r.heartbeat_token),
    onError: (e) => toast.error(errorMessage(e)),
  });

  return (
    <AppShell>
      <div className="space-y-6">
        <BackLink orgId={orgId} />
        {q.isPending ? (
          <Skeleton className="h-10 w-72" />
        ) : q.isError ? (
          <p className="text-down">{errorMessage(q.error)}</p>
        ) : (
          <>
            <div className="flex flex-wrap items-start justify-between gap-4">
              <div className="min-w-0">
                <div className="flex items-center gap-3">
                  <h1 className="truncate text-2xl font-semibold tracking-tight">
                    {q.data.monitor.name}
                  </h1>
                  <StateBadge state={q.data.monitor.state} />
                </div>
                <p className="mt-1 truncate text-sm text-muted">
                  {target(q.data.monitor)} · every {intervalLabel(q.data.monitor.interval_s)} ·
                  state since {timeAgo(q.data.monitor.state_changed_at)}
                </p>
              </div>
              {canWrite && (
                <div className="flex flex-wrap gap-2">
                  <Button variant="secondary" size="sm" onClick={() => setEditing((e) => !e)}>
                    <Pencil className="h-4 w-4" aria-hidden /> Edit
                  </Button>
                  <Button
                    variant="secondary"
                    size="sm"
                    loading={toggle.isPending}
                    onClick={() => toggle.mutate(q.data.monitor.paused ? 'resume' : 'pause')}
                  >
                    {q.data.monitor.paused ? (
                      <Play className="h-4 w-4" aria-hidden />
                    ) : (
                      <Pause className="h-4 w-4" aria-hidden />
                    )}
                    {q.data.monitor.paused ? 'Resume' : 'Pause'}
                  </Button>
                  {q.data.monitor.type === 'heartbeat' && (
                    <Button
                      variant="secondary"
                      size="sm"
                      loading={rotate.isPending}
                      onClick={() => {
                        if (
                          confirm(
                            'Issue a new heartbeat URL? The current one stops working immediately.',
                          )
                        )
                          rotate.mutate();
                      }}
                    >
                      <RotateCw className="h-4 w-4" aria-hidden /> New URL
                    </Button>
                  )}
                  {canDelete && (
                    <Button
                      variant="ghost"
                      size="sm"
                      aria-label="Delete monitor"
                      loading={remove.isPending}
                      onClick={() => {
                        if (confirm(`Delete ${q.data.monitor.name} and its history?`))
                          remove.mutate();
                      }}
                    >
                      <Trash2 className="h-4 w-4" aria-hidden />
                    </Button>
                  )}
                </div>
              )}
            </div>

            {newToken && <HeartbeatToken token={newToken} />}
            {q.data.monitor.needs_attention && (
              <p className="rounded-md border border-degraded/40 bg-degraded/10 p-3 text-sm text-degraded">
                CloudPulse hit internal errors checking this monitor several times in a row. These
                do not count as downtime.
              </p>
            )}

            {editing && (
              <Card>
                <CardHeader title="Edit monitor" />
                <MonitorForm
                  mode="edit"
                  initial={initialValues(q.data.monitor)}
                  submitting={update.isPending}
                  serverErrors={update.error ? problemFields(update.error) : undefined}
                  onSubmit={(b) => update.mutate(b)}
                  onCancel={() => setEditing(false)}
                />
              </Card>
            )}

            <dl className="grid grid-cols-2 gap-3 md:grid-cols-4">
              <Stat label="Uptime 24h" value={formatUptime(q.data.stats.uptime_24h)} />
              <Stat label="Uptime 7d" value={formatUptime(q.data.stats.uptime_7d)} />
              {q.data.monitor.type === 'heartbeat' ? (
                <>
                  <Stat label="Last ping" value={timeAgo(q.data.monitor.last_heartbeat_at)} />
                  <Stat label="Checks 24h" value={String(q.data.stats.checks_24h)} />
                </>
              ) : (
                <>
                  <Stat label="Avg response 24h" value={formatMs(q.data.stats.avg_ms_24h)} />
                  <Stat label="p95 response 24h" value={formatMs(q.data.stats.p95_ms_24h)} />
                </>
              )}
            </dl>

            {q.data.monitor.type !== 'heartbeat' && (
              <Card>
                <CardHeader
                  title="Response time"
                  description="Average per bucket. Times are in your local time zone."
                  actions={
                    <div
                      role="group"
                      aria-label="Time range"
                      className="inline-flex rounded-md border border-border p-0.5"
                    >
                      {(['24h', '7d'] as const).map((r) => (
                        <button
                          key={r}
                          type="button"
                          aria-pressed={range === r}
                          onClick={() => setRange(r)}
                          className={
                            range === r
                              ? 'rounded bg-surface-2 px-3 py-1 text-xs font-medium text-fg'
                              : 'rounded px-3 py-1 text-xs text-muted hover:text-fg'
                          }
                        >
                          {r === '24h' ? '24 hours' : '7 days'}
                        </button>
                      ))}
                    </div>
                  }
                />
                <div className="p-4">
                  {series.isPending ? (
                    <Skeleton className="h-48 w-full" />
                  ) : (
                    <ResponseChart
                      data={series.data?.data ?? []}
                      range={range}
                      now={series.dataUpdatedAt}
                    />
                  )}
                </div>
              </Card>
            )}

            <ResultsTable orgId={orgId} monitorId={monitorId} />
          </>
        )}
      </div>
    </AppShell>
  );
}
