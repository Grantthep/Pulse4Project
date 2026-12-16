import { hasRole, type Agent } from '@cloudpulse/shared';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Ban, CircleAlert, CircleCheck, CircleDashed, Server, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { AppShell } from '../../components/AppShell';
import { PercentChart } from '../../components/PercentChart';
import { timeAgo } from '../../components/status';
import { Button } from '../../components/ui/button';
import { Card, CardHeader } from '../../components/ui/card';
import { EmptyState } from '../../components/ui/empty';
import { Field } from '../../components/ui/field';
import { Input } from '../../components/ui/input';
import { LoadingRows } from '../../components/ui/skeleton';
import { useToast } from '../../components/ui/toast';
import { api, errorMessage } from '../../lib/api';
import { cn } from '../../lib/cn';
import { config } from '../../lib/config';
import { agentKeys, useAgent, useAgentMetrics, useAgents, useOrg } from '../../lib/queries';

const STATUS = {
  online: { label: 'Online', cls: 'text-up bg-up/10 border-up/30', Icon: CircleCheck },
  offline: { label: 'Offline', cls: 'text-down bg-down/10 border-down/30', Icon: CircleAlert },
  never_seen: {
    label: 'Waiting for data',
    cls: 'text-muted bg-surface-2 border-border',
    Icon: CircleDashed,
  },
  revoked: { label: 'Revoked', cls: 'text-muted bg-surface-2 border-border', Icon: Ban },
} as const;

/** Status uses icon + label + color, never color alone. */
export function AgentStatusBadge({ status }: { status: Agent['status'] }) {
  const s = STATUS[status];
  return (
    <span
      className={cn(
        'inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-xs font-medium',
        s.cls,
      )}
    >
      <s.Icon className="h-3.5 w-3.5" aria-hidden />
      {s.label}
    </span>
  );
}

const pct = (v: unknown) => (typeof v === 'number' ? `${v.toFixed(0)}%` : '—');

export function AgentTable({ orgId, agents }: { orgId: string; agents: Agent[] }) {
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-sm">
        <thead className="text-left text-xs text-muted">
          <tr className="border-b border-border">
            <th className="px-5 py-2 font-medium">Server</th>
            <th className="px-3 py-2 font-medium">Status</th>
            <th className="px-3 py-2 text-right font-medium">CPU</th>
            <th className="px-3 py-2 text-right font-medium">Memory</th>
            <th className="px-3 py-2 text-right font-medium">Disk</th>
            <th className="px-5 py-2 text-right font-medium">Last data</th>
          </tr>
        </thead>
        <tbody>
          {agents.map((a) => (
            <tr key={a.id} className="border-b border-border last:border-0">
              <td className="px-5 py-2.5">
                <Link
                  to={`/app/orgs/${orgId}/servers/${a.id}`}
                  className="font-medium hover:underline"
                >
                  {a.name}
                </Link>
                <div className="text-xs text-muted">
                  {[a.hostname, a.os, a.arch].filter(Boolean).join(' · ') || a.token_prefix}
                </div>
              </td>
              <td className="px-3 py-2.5">
                <AgentStatusBadge status={a.status} />
                {a.open_incidents > 0 && (
                  <span className="ml-2 text-xs text-down">{a.open_incidents} open</span>
                )}
              </td>
              <td className="px-3 py-2.5 text-right tabular-nums">{pct(a.last_sample?.cpu_pct)}</td>
              <td className="px-3 py-2.5 text-right tabular-nums">{pct(a.last_sample?.mem_pct)}</td>
              <td className="px-3 py-2.5 text-right tabular-nums">
                {pct(a.last_sample?.disk_pct)}
              </td>
              <td className="px-5 py-2.5 text-right text-muted">
                {a.last_seen_at ? timeAgo(a.last_seen_at) : 'never'}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function InstallSteps({ token }: { token: string }) {
  const linux = [
    `sudo install -d -m 700 /etc/cloudpulse`,
    `echo '${token}' | sudo tee /etc/cloudpulse/token >/dev/null && sudo chmod 600 /etc/cloudpulse/token`,
    `sudo cloudpulse-agent run -url ${config.apiUrl} -token-file /etc/cloudpulse/token`,
  ].join('\n');
  const windows = [
    `New-Item -ItemType Directory -Force C:\\ProgramData\\CloudPulse | Out-Null`,
    `Set-Content -NoNewline C:\\ProgramData\\CloudPulse\\token '${token}'`,
    `sc.exe create CloudPulseAgent start= auto binPath= "C:\\Program Files\\CloudPulse\\cloudpulse-agent.exe run -url ${config.apiUrl} -token-file C:\\ProgramData\\CloudPulse\\token"`,
    `sc.exe start CloudPulseAgent`,
  ].join('\n');
  return (
    <div className="space-y-4 p-5 text-sm">
      <p className="rounded-md border border-degraded/40 bg-degraded/10 px-3 py-2">
        Copy this token now. It is shown once and stored only as a hash.
      </p>
      <code className="block break-all rounded bg-surface-2 px-3 py-2 font-mono text-xs">
        {token}
      </code>
      <p className="text-muted">
        Download the agent for your system from the project&apos;s GitHub Releases page and check
        its SHA-256 against <code>checksums.txt</code>. The full guide, including the systemd unit,
        is in docs/AGENT.md.
      </p>
      <div>
        <h3 className="mb-1 font-medium">Linux</h3>
        <pre className="overflow-x-auto rounded bg-surface-2 p-3 font-mono text-xs">{linux}</pre>
      </div>
      <div>
        <h3 className="mb-1 font-medium">Windows (PowerShell as Administrator)</h3>
        <pre className="overflow-x-auto rounded bg-surface-2 p-3 font-mono text-xs">{windows}</pre>
      </div>
    </div>
  );
}

export function ServersPage() {
  const { orgId = '' } = useParams();
  const org = useOrg(orgId);
  const agents = useAgents(orgId);
  const qc = useQueryClient();
  const toast = useToast();
  const [name, setName] = useState('');
  const [token, setToken] = useState<string | null>(null);
  const canManage = org.data ? hasRole(org.data.role, 'admin') : false;
  const create = useMutation({
    mutationFn: () =>
      api<{ agent: Agent; token: string }>(`/v1/orgs/${orgId}/agents`, {
        method: 'POST',
        body: { name: name.trim() },
      }),
    onSuccess: (res) => {
      setToken(res.token);
      setName('');
      void qc.invalidateQueries({ queryKey: agentKeys.agents(orgId) });
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  return (
    <AppShell>
      <div className="space-y-6">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">Servers</h1>
          <p className="mt-1 text-sm text-muted">
            The CloudPulse agent sends CPU, memory, disk and network once a minute, in batches every
            5 minutes. It only makes outbound HTTPS requests.
          </p>
        </div>
        {token && (
          <Card>
            <CardHeader
              title="Install the agent"
              actions={
                <Button variant="secondary" size="sm" onClick={() => setToken(null)}>
                  Done
                </Button>
              }
            />
            <InstallSteps token={token} />
          </Card>
        )}
        <Card>
          <CardHeader title="Agents" />
          {agents.isPending ? (
            <LoadingRows />
          ) : agents.isError ? (
            <p className="p-5 text-down">{errorMessage(agents.error)}</p>
          ) : agents.data.data.length === 0 ? (
            <EmptyState icon={Server} title="No servers yet">
              Register a server below, then install the agent with the token it gives you.
            </EmptyState>
          ) : (
            <AgentTable orgId={orgId} agents={agents.data.data} />
          )}
        </Card>
        {canManage && (
          <Card>
            <CardHeader
              title="Register a server"
              description={`Your plan allows ${org.data?.plan.limits.agents ?? 1} active agent(s).`}
            />
            <form
              className="flex flex-wrap items-end gap-3 p-5"
              onSubmit={(e) => {
                e.preventDefault();
                if (name.trim()) create.mutate();
              }}
            >
              <div className="min-w-60 flex-1">
                <Field label="Name">
                  <Input
                    value={name}
                    maxLength={80}
                    placeholder="web-1"
                    onChange={(e) => setName(e.target.value)}
                  />
                </Field>
              </div>
              <Button type="submit" loading={create.isPending} disabled={!name.trim()}>
                Create token
              </Button>
            </form>
          </Card>
        )}
      </div>
    </AppShell>
  );
}

const RANGES = { '24h': 86_400_000, '7d': 7 * 86_400_000, '30d': 30 * 86_400_000 } as const;

function Thresholds({ orgId, agent }: { orgId: string; agent: Agent }) {
  const qc = useQueryClient();
  const toast = useToast();
  const [form, setForm] = useState({
    cpu_alert_pct: agent.cpu_alert_pct?.toString() ?? '',
    mem_alert_pct: agent.mem_alert_pct?.toString() ?? '',
    disk_alert_pct: agent.disk_alert_pct?.toString() ?? '',
    offline_after_min: agent.offline_after_s ? String(agent.offline_after_s / 60) : '',
  });
  const num = (v: string) => (v.trim() === '' ? null : Number(v));
  const save = useMutation({
    mutationFn: () =>
      api<Agent>(`/v1/orgs/${orgId}/agents/${agent.id}`, {
        method: 'PATCH',
        body: {
          cpu_alert_pct: num(form.cpu_alert_pct),
          mem_alert_pct: num(form.mem_alert_pct),
          disk_alert_pct: num(form.disk_alert_pct),
          offline_after_s:
            num(form.offline_after_min) == null ? null : num(form.offline_after_min)! * 60,
        },
      }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: agentKeys.agent(orgId, agent.id) });
      toast.success('Alert thresholds saved.');
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const field = (key: keyof typeof form, label: string, hint: string, min: number, max: number) => (
    <Field label={label} hint={hint}>
      <Input
        type="number"
        min={min}
        max={max}
        value={form[key]}
        onChange={(e) => setForm({ ...form, [key]: e.target.value })}
      />
    </Field>
  );
  return (
    <form
      className="grid gap-4 p-5 sm:grid-cols-2 lg:grid-cols-4"
      onSubmit={(e) => {
        e.preventDefault();
        save.mutate();
      }}
    >
      {field('cpu_alert_pct', 'CPU alert (%)', '10-minute average. Empty = off.', 10, 100)}
      {field('mem_alert_pct', 'Memory alert (%)', '10-minute average. Empty = off.', 10, 100)}
      {field('disk_alert_pct', 'Disk alert (%)', 'Latest reading. Empty = off.', 10, 100)}
      {field('offline_after_min', 'Offline after (min)', '10 to 1440. Empty = off.', 10, 1440)}
      <div className="sm:col-span-2 lg:col-span-4">
        <Button type="submit" loading={save.isPending}>
          Save thresholds
        </Button>
      </div>
    </form>
  );
}

export function ServerDetailPage() {
  const { orgId = '', agentId = '' } = useParams();
  const org = useOrg(orgId);
  const agent = useAgent(orgId, agentId);
  const [range, setRange] = useState<keyof typeof RANGES>('24h');
  const metrics = useAgentMetrics(orgId, agentId, range);
  const qc = useQueryClient();
  const toast = useToast();
  const navigate = useNavigate();
  const canManage = org.data ? hasRole(org.data.role, 'admin') : false;
  const revoke = useMutation({
    mutationFn: () => api(`/v1/orgs/${orgId}/agents/${agentId}/revoke`, { method: 'POST' }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: agentKeys.agents(orgId) });
      void qc.invalidateQueries({ queryKey: agentKeys.agent(orgId, agentId) });
      toast.success('Token revoked. The agent will stop uploading.');
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const remove = useMutation({
    mutationFn: () => api(`/v1/orgs/${orgId}/agents/${agentId}`, { method: 'DELETE' }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: agentKeys.agents(orgId) });
      toast.success('Server deleted.');
      navigate(`/app/orgs/${orgId}/servers`);
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  if (agent.isPending) {
    return (
      <AppShell>
        <LoadingRows />
      </AppShell>
    );
  }
  if (agent.isError) {
    return (
      <AppShell>
        <p className="text-down">{errorMessage(agent.error)}</p>
      </AppShell>
    );
  }
  const a = agent.data;
  const pts = metrics.data?.data ?? [];
  const now = metrics.dataUpdatedAt || agent.dataUpdatedAt;
  const health = a.health;
  return (
    <AppShell>
      <div className="space-y-6">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h1 className="flex items-center gap-3 text-2xl font-semibold tracking-tight">
              {a.name} <AgentStatusBadge status={a.status} />
            </h1>
            <p className="mt-1 text-sm text-muted">
              {[a.hostname, a.platform ?? a.os, a.arch, a.version && `agent ${a.version}`]
                .filter(Boolean)
                .join(' · ')}
              {a.last_seen_at ? ` · last data ${timeAgo(a.last_seen_at)}` : ''}
            </p>
            {health && (health.buffered > 30 || health.dropped > 0 || health.last_error) && (
              <p className="mt-1 text-sm text-degraded">
                Agent reports {health.buffered} buffered samples, {health.dropped} dropped
                {health.last_error ? `, last error: ${health.last_error}` : ''}.
              </p>
            )}
          </div>
          <div className="flex gap-2" role="group" aria-label="Range">
            {(Object.keys(RANGES) as (keyof typeof RANGES)[]).map((r) => (
              <Button
                key={r}
                size="sm"
                variant={r === range ? 'primary' : 'secondary'}
                aria-pressed={r === range}
                onClick={() => setRange(r)}
              >
                {r}
              </Button>
            ))}
          </div>
        </div>
        <Card className="grid gap-6 p-5 md:grid-cols-3">
          <PercentChart
            title="CPU (average)"
            spanMs={RANGES[range]}
            now={now}
            threshold={a.cpu_alert_pct}
            data={pts.map((p) => ({ t: p.t, v: p.cpu_avg, max: p.cpu_max }))}
          />
          <PercentChart
            title="Memory (average)"
            spanMs={RANGES[range]}
            now={now}
            threshold={a.mem_alert_pct}
            data={pts.map((p) => ({ t: p.t, v: p.mem_avg }))}
          />
          <PercentChart
            title="Disk (peak)"
            spanMs={RANGES[range]}
            now={now}
            threshold={a.disk_alert_pct}
            data={pts.map((p) => ({ t: p.t, v: p.disk_max }))}
          />
        </Card>
        {canManage && a.status !== 'revoked' && (
          <Card>
            <CardHeader
              title="Alerts"
              description="Alerts open an incident and go to channels that cover all monitors."
            />
            <Thresholds key={a.id} orgId={orgId} agent={a} />
          </Card>
        )}
        {canManage && (
          <Card>
            <CardHeader title="Danger zone" />
            <div className="flex flex-wrap gap-3 p-5">
              {a.status !== 'revoked' && (
                <Button
                  variant="secondary"
                  loading={revoke.isPending}
                  onClick={() => {
                    if (confirm(`Revoke the token for ${a.name}? The agent stops uploading.`))
                      revoke.mutate();
                  }}
                >
                  <Ban className="h-4 w-4" aria-hidden /> Revoke token
                </Button>
              )}
              <Button
                variant="danger"
                loading={remove.isPending}
                onClick={() => {
                  if (confirm(`Delete ${a.name} and all its metrics?`)) remove.mutate();
                }}
              >
                <Trash2 className="h-4 w-4" aria-hidden /> Delete server
              </Button>
            </div>
          </Card>
        )}
      </div>
    </AppShell>
  );
}
