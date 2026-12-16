import { hasRole, type ApiKey } from '@cloudpulse/shared';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { KeyRound } from 'lucide-react';
import { useState } from 'react';
import { useParams } from 'react-router';
import { AppShell } from '../../components/AppShell';
import { timeAgo } from '../../components/status';
import { Button } from '../../components/ui/button';
import { Card, CardHeader } from '../../components/ui/card';
import { EmptyState } from '../../components/ui/empty';
import { Field } from '../../components/ui/field';
import { Input, Select } from '../../components/ui/input';
import { LoadingRows } from '../../components/ui/skeleton';
import { useToast } from '../../components/ui/toast';
import { api, errorMessage } from '../../lib/api';
import { config } from '../../lib/config';
import { saasKeys, useApiKeys, useOrg, useUsage } from '../../lib/queries';

const LABELS: Record<string, string> = {
  monitors: 'Monitors',
  agents: 'Server agents',
  members: 'Members',
  status_pages: 'Status pages',
  api_keys: 'API keys',
};

/** Usage bar: a single magnitude against a limit, labelled with numbers (not color alone). */
export function UsageMeter({ label, used, limit }: { label: string; used: number; limit: number }) {
  const pct = limit > 0 ? Math.min(100, (used / limit) * 100) : used > 0 ? 100 : 0;
  return (
    <div>
      <div className="mb-1 flex justify-between text-sm">
        <span>{label}</span>
        <span className="tabular-nums text-muted">
          {used} of {limit}
        </span>
      </div>
      <div
        className="h-2 rounded-full bg-surface-2"
        role="meter"
        aria-label={label}
        aria-valuemin={0}
        aria-valuemax={limit}
        aria-valuenow={used}
      >
        <div
          className={
            pct >= 100 ? 'h-2 rounded-full bg-degraded' : 'h-2 rounded-full bg-electric-500'
          }
          style={{ width: `${pct}%` }}
        />
      </div>
    </div>
  );
}

export function keyStatus(k: ApiKey, now: number): string {
  if (k.revoked_at) return 'Revoked';
  if (k.expires_at && Date.parse(k.expires_at) < now) return 'Expired';
  return 'Active';
}

export function UsagePage() {
  const { orgId = '' } = useParams();
  const org = useOrg(orgId);
  const usage = useUsage(orgId);
  const canManage = org.data ? hasRole(org.data.role, 'admin') : false;
  const keys = useApiKeys(orgId, canManage);
  const qc = useQueryClient();
  const toast = useToast();
  const [name, setName] = useState('');
  const [scope, setScope] = useState<'read' | 'write'>('read');
  const [days, setDays] = useState('90');
  const [token, setToken] = useState<string | null>(null);
  const create = useMutation({
    mutationFn: () =>
      api<{ token: string }>(`/v1/orgs/${orgId}/api-keys`, {
        method: 'POST',
        body: {
          name: name.trim(),
          scopes: scope === 'write' ? ['read', 'write'] : ['read'],
          expires_in_days: days ? Number(days) : null,
        },
      }),
    onSuccess: (r) => {
      setToken(r.token);
      setName('');
      void qc.invalidateQueries({ queryKey: saasKeys.apiKeys(orgId) });
      void qc.invalidateQueries({ queryKey: saasKeys.usage(orgId) });
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const revoke = useMutation({
    mutationFn: (id: string) => api(`/v1/orgs/${orgId}/api-keys/${id}/revoke`, { method: 'POST' }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: saasKeys.apiKeys(orgId) });
      toast.success('Key revoked.');
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  return (
    <AppShell>
      <div className="space-y-6">
        <h1 className="text-2xl font-semibold tracking-tight">Usage and API</h1>
        <Card>
          <CardHeader
            title="Usage"
            description="The beta is free. Limits are enforced on the server; nothing is ever billed."
          />
          {usage.isPending ? (
            <LoadingRows />
          ) : usage.isError ? (
            <p className="p-5 text-down">{errorMessage(usage.error)}</p>
          ) : (
            <div className="space-y-4 p-5">
              <div className="grid gap-4 md:grid-cols-2">
                {usage.data.items.map((i) => (
                  <UsageMeter
                    key={i.key}
                    label={LABELS[i.key] ?? i.key}
                    used={i.used}
                    limit={i.limit}
                  />
                ))}
              </div>
              <dl className="grid grid-cols-1 gap-3 text-sm sm:grid-cols-3">
                <div>
                  <dt className="text-muted">Checks this month</dt>
                  <dd className="text-lg font-semibold tabular-nums">
                    {usage.data.activity.checks_this_month.toLocaleString()}
                  </dd>
                </div>
                <div>
                  <dt className="text-muted">Alerts sent this month</dt>
                  <dd className="text-lg font-semibold tabular-nums">
                    {usage.data.activity.notifications_sent_this_month.toLocaleString()}
                  </dd>
                </div>
                <div>
                  <dt className="text-muted">Server samples today</dt>
                  <dd className="text-lg font-semibold tabular-nums">
                    {usage.data.activity.agent_samples_today.toLocaleString()}
                  </dd>
                </div>
              </dl>
            </div>
          )}
        </Card>

        {canManage && (
          <Card>
            <CardHeader
              title="API keys"
              description="A key works only on this organization. Read keys can only read; write keys act like a member and can never manage keys, members, channels, servers or status pages."
            />
            {token && (
              <div className="space-y-2 border-b border-border p-5 text-sm">
                <p className="rounded-md border border-degraded/40 bg-degraded/10 px-3 py-2">
                  Copy this key now. It is shown once.
                </p>
                <code className="block break-all rounded bg-surface-2 px-3 py-2 font-mono text-xs">
                  {token}
                </code>
                <pre className="overflow-x-auto rounded bg-surface-2 p-3 font-mono text-xs">{`curl -H "Authorization: ApiKey ${token}" ${config.apiUrl}/v1/orgs/${orgId}/monitors`}</pre>
                <Button size="sm" variant="secondary" onClick={() => setToken(null)}>
                  Done
                </Button>
              </div>
            )}
            {keys.isPending ? (
              <LoadingRows />
            ) : keys.isError ? (
              <p className="p-5 text-down">{errorMessage(keys.error)}</p>
            ) : keys.data.data.length === 0 ? (
              <EmptyState icon={KeyRound} title="No API keys" />
            ) : (
              <ul>
                {keys.data.data.map((k) => (
                  <li
                    key={k.id}
                    className="flex flex-wrap items-center justify-between gap-3 border-b border-border px-5 py-3 text-sm last:border-0"
                  >
                    <div>
                      <div className="font-medium">
                        {k.name}{' '}
                        <span className="font-mono text-xs text-muted">cpk_{k.token_prefix}_…</span>
                      </div>
                      <div className="text-muted">
                        {keyStatus(k, keys.dataUpdatedAt)} · {k.scopes.join(' + ')} ·{' '}
                        {k.expires_at
                          ? `expires ${new Date(k.expires_at).toLocaleDateString()}`
                          : 'no expiry'}{' '}
                        · last used {k.last_used_at ? timeAgo(k.last_used_at) : 'never'}
                      </div>
                    </div>
                    {keyStatus(k, keys.dataUpdatedAt) === 'Active' && (
                      <Button
                        size="sm"
                        variant="secondary"
                        onClick={() => {
                          if (confirm(`Revoke the key "${k.name}"?`)) revoke.mutate(k.id);
                        }}
                      >
                        Revoke
                      </Button>
                    )}
                  </li>
                ))}
              </ul>
            )}
            <form
              className="grid gap-4 border-t border-border p-5 md:grid-cols-4"
              onSubmit={(e) => {
                e.preventDefault();
                if (name.trim()) create.mutate();
              }}
            >
              <Field label="Name">
                <Input value={name} maxLength={80} onChange={(e) => setName(e.target.value)} />
              </Field>
              <Field label="Access">
                <Select
                  value={scope}
                  onChange={(e) => setScope(e.target.value as 'read' | 'write')}
                >
                  <option value="read">Read only</option>
                  <option value="write">Read and write</option>
                </Select>
              </Field>
              <Field label="Expires">
                <Select value={days} onChange={(e) => setDays(e.target.value)}>
                  <option value="30">In 30 days</option>
                  <option value="90">In 90 days</option>
                  <option value="365">In 1 year</option>
                  <option value="">Never</option>
                </Select>
              </Field>
              <div className="flex items-end">
                <Button type="submit" loading={create.isPending} disabled={!name.trim()}>
                  Create key
                </Button>
              </div>
            </form>
          </Card>
        )}
      </div>
    </AppShell>
  );
}
