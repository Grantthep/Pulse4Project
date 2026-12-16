import { createDomainSchema, hasRole, type CreateDomainInput } from '@cloudpulse/shared';
import { zodResolver } from '@hookform/resolvers/zod';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Check, Copy, Globe, RefreshCw, ShieldCheck, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { useForm } from 'react-hook-form';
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
import { monitorKeys, useDomains, useOrg, type DomainWithInstructions } from '../../lib/queries';

function CopyValue({ value, label }: { value: string; label: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="flex items-center gap-2">
      <code className="min-w-0 flex-1 truncate rounded bg-surface-2 px-2 py-1 font-mono text-xs">
        {value}
      </code>
      <Button
        variant="ghost"
        size="icon"
        aria-label={`Copy ${label}`}
        onClick={async () => {
          await navigator.clipboard.writeText(value);
          setCopied(true);
          setTimeout(() => setCopied(false), 1500);
        }}
      >
        {copied ? (
          <Check className="h-4 w-4" aria-hidden />
        ) : (
          <Copy className="h-4 w-4" aria-hidden />
        )}
      </Button>
    </div>
  );
}

const STATUS_CLS = {
  verified: 'text-up',
  pending: 'text-muted',
  failed: 'text-down',
} as const;

function DomainRow({
  d,
  orgId,
  canManage,
}: {
  d: DomainWithInstructions;
  orgId: string;
  canManage: boolean;
}) {
  const qc = useQueryClient();
  const toast = useToast();
  const verify = useMutation({
    mutationFn: () =>
      api<DomainWithInstructions>(`/v1/orgs/${orgId}/domains/${d.id}/verify`, { method: 'POST' }),
    onSuccess: (res) => {
      void qc.invalidateQueries({ queryKey: monitorKeys.domains(orgId) });
      if (res.status === 'verified') toast.success(`${res.domain} is verified.`);
      else toast.error(res.last_error ?? 'Verification failed.');
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const remove = useMutation({
    mutationFn: () => api(`/v1/orgs/${orgId}/domains/${d.id}`, { method: 'DELETE' }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: monitorKeys.domains(orgId) });
      toast.success('Domain removed.');
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  return (
    <li className="space-y-3 px-5 py-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <p className="font-medium text-fg">{d.domain}</p>
          <p className="text-sm text-muted">
            {d.method === 'dns_txt'
              ? 'DNS TXT record (covers subdomains)'
              : 'HTTPS file (this host only)'}{' '}
            ·{' '}
            <span className={STATUS_CLS[d.status]}>
              {d.status === 'verified'
                ? 'Verified'
                : d.status === 'failed'
                  ? 'Not verified yet'
                  : 'Waiting for verification'}
            </span>
            {d.last_checked_at ? ` · checked ${timeAgo(d.last_checked_at)}` : ''} ·{' '}
            {d.monitor_count} {d.monitor_count === 1 ? 'monitor' : 'monitors'}
          </p>
        </div>
        {canManage && (
          <div className="flex gap-2">
            <Button
              variant="secondary"
              size="sm"
              loading={verify.isPending}
              onClick={() => verify.mutate()}
            >
              <RefreshCw className="h-4 w-4" aria-hidden />{' '}
              {d.status === 'verified' ? 'Re-check' : 'Verify now'}
            </Button>
            <Button
              variant="ghost"
              size="sm"
              aria-label={`Remove ${d.domain}`}
              disabled={d.monitor_count > 0}
              title={
                d.monitor_count > 0 ? 'Delete the monitors that use this domain first' : undefined
              }
              loading={remove.isPending}
              onClick={() => {
                if (confirm(`Remove ${d.domain}?`)) remove.mutate();
              }}
            >
              <Trash2 className="h-4 w-4" aria-hidden />
            </Button>
          </div>
        )}
      </div>
      {d.status !== 'verified' && (
        <div className="space-y-2 rounded-md border border-border bg-surface-2/50 p-3 text-sm">
          {d.method === 'dns_txt' ? (
            <>
              <p className="text-muted">
                Add this TXT record at your DNS provider, then press Verify now. DNS changes can
                take a few minutes.
              </p>
              <div className="grid gap-2 sm:grid-cols-[6rem_1fr] sm:items-center">
                <span className="text-muted">Name</span>
                <CopyValue value={d.instructions.record_name ?? ''} label="record name" />
                <span className="text-muted">Value</span>
                <CopyValue value={d.instructions.value} label="record value" />
              </div>
            </>
          ) : (
            <>
              <p className="text-muted">
                Serve this exact text (HTTP 200, no redirects) at the URL below, then press Verify
                now.
              </p>
              <div className="grid gap-2 sm:grid-cols-[6rem_1fr] sm:items-center">
                <span className="text-muted">URL</span>
                <CopyValue value={d.instructions.file_url ?? ''} label="file URL" />
                <span className="text-muted">Contents</span>
                <CopyValue value={d.instructions.value} label="file contents" />
              </div>
            </>
          )}
          {d.last_error && <p className="text-down">Last check: {d.last_error}</p>}
        </div>
      )}
    </li>
  );
}

export function DomainsPage() {
  const { orgId = '' } = useParams();
  const org = useOrg(orgId);
  const domains = useDomains(orgId);
  const qc = useQueryClient();
  const toast = useToast();
  const canManage = org.data ? hasRole(org.data.role, 'admin') : false;
  const form = useForm<CreateDomainInput>({
    resolver: zodResolver(createDomainSchema),
    defaultValues: { domain: '', method: 'dns_txt' },
  });
  const add = useMutation({
    mutationFn: (v: CreateDomainInput) =>
      api(`/v1/orgs/${orgId}/domains`, { method: 'POST', body: v }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: monitorKeys.domains(orgId) });
      form.reset({ domain: '', method: form.getValues('method') });
      toast.success('Domain added. Follow the steps to verify it.');
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  return (
    <AppShell>
      <div className="space-y-6">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">Domains</h1>
          <p className="mt-1 max-w-2xl text-sm text-muted">
            CloudPulse only checks sites you control. Verify a domain once, then monitor any URL on
            it. This keeps the service from being used to probe other people&apos;s servers.
          </p>
        </div>
        {canManage && (
          <Card>
            <CardHeader title="Add a domain" />
            <form
              className="grid gap-4 p-5 sm:grid-cols-[1fr_14rem_auto] sm:items-end"
              onSubmit={form.handleSubmit((v) => add.mutate(v))}
              noValidate
            >
              <Field label="Domain" error={form.formState.errors.domain?.message}>
                <Input placeholder="example.com" autoComplete="off" {...form.register('domain')} />
              </Field>
              <Field label="Verification method">
                <Select {...form.register('method')}>
                  <option value="dns_txt">DNS TXT record</option>
                  <option value="http_file">HTTPS file</option>
                </Select>
              </Field>
              <Button type="submit" loading={add.isPending}>
                <ShieldCheck className="h-4 w-4" aria-hidden /> Add domain
              </Button>
            </form>
          </Card>
        )}
        <Card>
          <CardHeader title="Your domains" description="Up to 10 per organization." />
          {domains.isPending ? (
            <div className="p-5">
              <LoadingRows />
            </div>
          ) : domains.isError ? (
            <p className="p-5 text-down">{errorMessage(domains.error)}</p>
          ) : domains.data.data.length === 0 ? (
            <EmptyState icon={Globe} title="No domains yet">
              {canManage
                ? 'Add the domain of the site you want to monitor.'
                : 'Ask an admin to add and verify a domain.'}
            </EmptyState>
          ) : (
            <ul className="divide-y divide-border">
              {domains.data.data.map((d) => (
                <DomainRow key={d.id} d={d} orgId={orgId} canManage={canManage} />
              ))}
            </ul>
          )}
        </Card>
      </div>
    </AppShell>
  );
}
