import { hasRole } from '@cloudpulse/shared';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { BellRing, Check, Copy, Send, Trash2 } from 'lucide-react';
import { useEffect, useState } from 'react';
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
import { cn } from '../../lib/cn';
import {
  reliabilityKeys,
  useChannels,
  useDeliveries,
  useOrg,
  type Channel,
  type TelegramLink,
} from '../../lib/queries';

function LinkInstructions({ link }: { link: TelegramLink }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="space-y-2 rounded-md border border-electric-500/40 bg-electric-500/5 p-3 text-sm">
      <p className="font-medium text-fg">Link your Telegram chat (code valid for 30 minutes)</p>
      {link.deep_link ? (
        <p>
          Open{' '}
          <a
            className="text-accent underline"
            href={link.deep_link}
            target="_blank"
            rel="noreferrer noopener"
          >
            the CloudPulse bot
          </a>{' '}
          and press Start, or send this message to the bot (in a group, add the bot first):
        </p>
      ) : (
        <p>Send this message to the CloudPulse bot:</p>
      )}
      <div className="flex items-center gap-2">
        <code className="rounded bg-surface-2 px-2 py-1 font-mono">{link.command}</code>
        <Button
          variant="ghost"
          size="icon"
          aria-label="Copy command"
          onClick={async () => {
            await navigator.clipboard.writeText(link.command);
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
      <p className="text-muted">This page updates by itself once the chat is linked.</p>
    </div>
  );
}

function AddChannel({
  orgId,
  onLink,
}: {
  orgId: string;
  onLink: (id: string, l: TelegramLink) => void;
}) {
  const qc = useQueryClient();
  const toast = useToast();
  const [type, setType] = useState<'discord' | 'telegram'>('discord');
  const [name, setName] = useState('');
  const [url, setUrl] = useState('');
  const add = useMutation({
    mutationFn: () =>
      api<{ channel: Channel; telegram_link: TelegramLink | null }>(`/v1/orgs/${orgId}/channels`, {
        method: 'POST',
        body: type === 'discord' ? { type, name, webhook_url: url } : { type, name },
      }),
    onSuccess: (r) => {
      void qc.invalidateQueries({ queryKey: reliabilityKeys.channels(orgId) });
      setName('');
      setUrl('');
      if (r.telegram_link) onLink(r.channel.id, r.telegram_link);
      toast.success('Channel added.');
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  return (
    <Card>
      <CardHeader
        title="Add a channel"
        description="Discord and Telegram are free. Webhook URLs are encrypted and never shown again."
      />
      <form
        className="grid gap-4 p-5 sm:grid-cols-[10rem_1fr]"
        onSubmit={(e) => {
          e.preventDefault();
          if (name.trim()) add.mutate();
        }}
      >
        <Field label="Type">
          <Select value={type} onChange={(e) => setType(e.target.value as 'discord' | 'telegram')}>
            <option value="discord">Discord</option>
            <option value="telegram">Telegram</option>
          </Select>
        </Field>
        <Field label="Name">
          <Input
            value={name}
            onChange={(e) => setName(e.target.value)}
            maxLength={80}
            placeholder="#ops-alerts"
          />
        </Field>
        {type === 'discord' && (
          <div className="sm:col-span-2">
            <Field
              label="Webhook URL"
              hint="Discord: Server settings → Integrations → Webhooks → Copy webhook URL."
            >
              <Input
                value={url}
                onChange={(e) => setUrl(e.target.value)}
                type="password"
                autoComplete="off"
                placeholder="https://discord.com/api/webhooks/…"
              />
            </Field>
          </div>
        )}
        <div className="sm:col-span-2">
          <Button type="submit" loading={add.isPending}>
            Add channel
          </Button>
        </div>
      </form>
    </Card>
  );
}

function ChannelRow({
  c,
  orgId,
  link,
  onLink,
}: {
  c: Channel;
  orgId: string;
  link?: TelegramLink;
  onLink: (id: string, l: TelegramLink) => void;
}) {
  const qc = useQueryClient();
  const toast = useToast();
  const refresh = () => {
    void qc.invalidateQueries({ queryKey: reliabilityKeys.channels(orgId) });
    void qc.invalidateQueries({ queryKey: reliabilityKeys.deliveries(orgId) });
  };
  const patch = useMutation({
    mutationFn: (body: Record<string, unknown>) =>
      api(`/v1/orgs/${orgId}/channels/${c.id}`, { method: 'PATCH', body }),
    onSuccess: refresh,
    onError: (e) => toast.error(errorMessage(e)),
  });
  const test = useMutation({
    mutationFn: () => api(`/v1/orgs/${orgId}/channels/${c.id}/test`, { method: 'POST' }),
    onSuccess: () => {
      refresh();
      toast.success('Test message queued. It is sent within about a minute.');
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const relink = useMutation({
    mutationFn: () =>
      api<TelegramLink>(`/v1/orgs/${orgId}/channels/${c.id}/link-code`, { method: 'POST' }),
    onSuccess: (l) => onLink(c.id, l),
    onError: (e) => toast.error(errorMessage(e)),
  });
  const remove = useMutation({
    mutationFn: () => api(`/v1/orgs/${orgId}/channels/${c.id}`, { method: 'DELETE' }),
    onSuccess: refresh,
    onError: (e) => toast.error(errorMessage(e)),
  });
  const pending = c.type === 'telegram' && !c.telegram_linked;
  const toggleEvent = (ev: string) => {
    const next = c.notify_on.includes(ev)
      ? c.notify_on.filter((x) => x !== ev)
      : [...c.notify_on, ev];
    if (next.length > 0) patch.mutate({ notify_on: next });
  };

  return (
    <li className="space-y-3 px-5 py-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <p className="font-medium text-fg">
            {c.name}{' '}
            <span className="text-xs font-normal text-muted">
              {c.type === 'discord' ? 'Discord' : 'Telegram'}
            </span>
          </p>
          <p className="text-sm text-muted">
            {c.type === 'discord'
              ? `Webhook ${c.secret_hint ?? ''}`
              : c.telegram_linked
                ? `Chat: ${c.telegram_chat_title ?? 'linked'}`
                : 'Waiting for the chat to be linked'}
            {c.monitor_ids ? ` · ${c.monitor_ids.length} selected monitors` : ' · all monitors'}
          </p>
          {c.disabled_reason && <p className="text-sm text-down">Disabled: {c.disabled_reason}</p>}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <label className="flex items-center gap-1.5 text-sm text-muted">
            <input
              type="checkbox"
              checked={c.enabled}
              onChange={(e) => patch.mutate({ enabled: e.target.checked })}
            />
            Enabled
          </label>
          {pending ? (
            <Button
              variant="secondary"
              size="sm"
              loading={relink.isPending}
              onClick={() => relink.mutate()}
            >
              New link code
            </Button>
          ) : (
            <Button
              variant="secondary"
              size="sm"
              loading={test.isPending}
              disabled={!c.enabled}
              onClick={() => test.mutate()}
            >
              <Send className="h-4 w-4" aria-hidden /> Test
            </Button>
          )}
          <Button
            variant="ghost"
            size="icon"
            aria-label={`Delete ${c.name}`}
            onClick={() => {
              if (confirm(`Delete ${c.name}?`)) remove.mutate();
            }}
          >
            <Trash2 className="h-4 w-4" aria-hidden />
          </Button>
        </div>
      </div>
      <fieldset className="flex flex-wrap gap-4 text-sm">
        <legend className="sr-only">Send for</legend>
        {[
          ['incident_opened', 'Incident opened'],
          ['incident_resolved', 'Incident resolved'],
        ].map(([ev, label]) => (
          <label key={ev} className="flex items-center gap-1.5 text-muted">
            <input
              type="checkbox"
              checked={c.notify_on.includes(ev!)}
              onChange={() => toggleEvent(ev!)}
            />
            {label}
          </label>
        ))}
      </fieldset>
      {pending && link && <LinkInstructions link={link} />}
    </li>
  );
}

const DELIVERY_CLS = {
  sent: 'text-up',
  failed: 'text-down',
  pending: 'text-muted',
  sending: 'text-muted',
} as const;
const EVENT_TEXT: Record<string, string> = {
  incident_opened: 'Incident opened',
  incident_resolved: 'Incident resolved',
  test: 'Test',
};

export function NotificationsPage() {
  const { orgId = '' } = useParams();
  const org = useOrg(orgId);
  const isAdmin = org.data ? hasRole(org.data.role, 'admin') : false;
  const channels = useChannels(orgId, isAdmin);
  const deliveries = useDeliveries(orgId, isAdmin);
  const [links, setLinks] = useState<Record<string, TelegramLink>>({});
  const onLink = (id: string, l: TelegramLink) => setLinks((x) => ({ ...x, [id]: l }));
  const waiting = channels.data?.data.some(
    (c) => c.type === 'telegram' && !c.telegram_linked && links[c.id],
  );
  const qc = useQueryClient();
  // Poll while a Telegram link is pending so the page notices when the chat is linked.
  useEffect(() => {
    if (!waiting) return;
    const t = setInterval(
      () => void qc.invalidateQueries({ queryKey: reliabilityKeys.channels(orgId) }),
      5000,
    );
    return () => clearInterval(t);
  }, [waiting, qc, orgId]);

  return (
    <AppShell>
      <div className="space-y-6">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">Notifications</h1>
          <p className="mt-1 text-sm text-muted">
            Where CloudPulse sends alerts when incidents open and resolve.
          </p>
        </div>
        {org.data && !isAdmin ? (
          <Card>
            <EmptyState icon={BellRing} title="Only admins manage notification channels" />
          </Card>
        ) : (
          <>
            <AddChannel orgId={orgId} onLink={onLink} />
            <Card>
              <CardHeader
                title="Channels"
                description="Up to 10. Repeat alerts for the same monitor are held back for 15 minutes."
              />
              {channels.isPending ? (
                <div className="p-5">
                  <LoadingRows />
                </div>
              ) : channels.isError ? (
                <p className="p-5 text-down">{errorMessage(channels.error)}</p>
              ) : channels.data.data.length === 0 ? (
                <EmptyState icon={BellRing} title="No channels yet">
                  Add a Discord webhook or a Telegram chat to get alerts.
                </EmptyState>
              ) : (
                <ul className="divide-y divide-border">
                  {channels.data.data.map((c) => (
                    <ChannelRow key={c.id} c={c} orgId={orgId} link={links[c.id]} onLink={onLink} />
                  ))}
                </ul>
              )}
            </Card>
            <Card>
              <CardHeader title="Delivery history" description="Last 30 days." />
              {deliveries.data && deliveries.data.data.length > 0 ? (
                <div className="overflow-x-auto">
                  <table className="w-full text-sm">
                    <thead className="border-b border-border text-left text-xs text-muted">
                      <tr>
                        <th className="px-5 py-2 font-medium">When</th>
                        <th className="px-3 py-2 font-medium">Channel</th>
                        <th className="px-3 py-2 font-medium">Event</th>
                        <th className="px-5 py-2 font-medium">Result</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-border">
                      {deliveries.data.data.map((d) => (
                        <tr key={d.id}>
                          <td className="px-5 py-2 text-muted">{timeAgo(d.created_at)}</td>
                          <td className="px-3 py-2">{d.channel_name}</td>
                          <td className="px-3 py-2">{EVENT_TEXT[d.event] ?? d.event}</td>
                          <td className={cn('px-5 py-2', DELIVERY_CLS[d.status])}>
                            {d.status === 'sent'
                              ? 'Sent'
                              : d.status === 'failed'
                                ? 'Failed'
                                : d.attempts > 1
                                  ? `Retrying (${d.attempts})`
                                  : 'Queued'}
                            {d.last_error ? (
                              <span className="block text-xs text-muted">{d.last_error}</span>
                            ) : null}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : (
                <p className="px-5 py-6 text-sm text-muted">Nothing sent yet.</p>
              )}
            </Card>
          </>
        )}
      </div>
    </AppShell>
  );
}
