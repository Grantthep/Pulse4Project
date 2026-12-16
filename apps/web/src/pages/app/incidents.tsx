import { AssistantPanel } from '../../components/AssistantPanel';
import { hasRole } from '@cloudpulse/shared';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, CheckCircle2, Plus, Siren } from 'lucide-react';
import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { AppShell } from '../../components/AppShell';
import { timeAgo } from '../../components/status';
import { Button } from '../../components/ui/button';
import { Card, CardHeader } from '../../components/ui/card';
import { EmptyState } from '../../components/ui/empty';
import { Field } from '../../components/ui/field';
import { Input, Select } from '../../components/ui/input';
import { LoadingRows, Skeleton } from '../../components/ui/skeleton';
import { useToast } from '../../components/ui/toast';
import { api, errorMessage } from '../../lib/api';
import { cn } from '../../lib/cn';
import {
  reliabilityKeys,
  useIncident,
  useIncidents,
  useMembers,
  useMonitors,
  useOrg,
  type Incident,
  type IncidentSeverity,
  type IncidentStatus,
} from '../../lib/queries';

const STATUS_LABEL: Record<IncidentStatus, string> = {
  investigating: 'Investigating',
  identified: 'Identified',
  monitoring: 'Monitoring',
  resolved: 'Resolved',
};
const SEVERITY_CLS: Record<IncidentSeverity, string> = {
  minor: 'border-border text-muted',
  major: 'border-degraded/40 text-degraded',
  critical: 'border-down/40 text-down',
};

export function IncidentStatusBadge({ status }: { status: IncidentStatus }) {
  const open = status !== 'resolved';
  return (
    <span
      className={cn(
        'inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-xs font-medium',
        open ? 'border-down/30 bg-down/10 text-down' : 'border-up/30 bg-up/10 text-up',
      )}
    >
      {open ? (
        <Siren className="h-3.5 w-3.5" aria-hidden />
      ) : (
        <CheckCircle2 className="h-3.5 w-3.5" aria-hidden />
      )}
      {STATUS_LABEL[status]}
    </span>
  );
}

function duration(from: string, to: string | null): string {
  const s = Math.max(0, Math.round(((to ? Date.parse(to) : Date.now()) - Date.parse(from)) / 1000));
  if (s < 3600) return `${Math.max(1, Math.round(s / 60))} min`;
  if (s < 86_400) return `${Math.floor(s / 3600)} h ${Math.round((s % 3600) / 60)} min`;
  return `${Math.floor(s / 86_400)} d ${Math.floor((s % 86_400) / 3600)} h`;
}

export function IncidentList({ orgId, incidents }: { orgId: string; incidents: Incident[] }) {
  return (
    <ul className="divide-y divide-border">
      {incidents.map((i) => (
        <li key={i.id} className="flex flex-wrap items-center justify-between gap-3 px-5 py-3">
          <div className="min-w-0">
            <Link
              to={`/app/orgs/${orgId}/incidents/${i.id}`}
              className="font-medium text-fg hover:underline"
            >
              {i.title}
            </Link>
            <p className="truncate text-xs text-muted">
              {i.cause ? `${i.cause} · ` : ''}started {timeAgo(i.started_at)} ·{' '}
              {i.resolved_at ? 'lasted' : 'ongoing for'} {duration(i.started_at, i.resolved_at)}
              {i.acknowledged_at ? ' · acknowledged' : ''}
            </p>
          </div>
          <div className="flex items-center gap-2">
            <span
              className={cn(
                'rounded border px-1.5 py-0.5 text-xs capitalize',
                SEVERITY_CLS[i.severity],
              )}
            >
              {i.severity}
            </span>
            <IncidentStatusBadge status={i.status} />
          </div>
        </li>
      ))}
    </ul>
  );
}

function NewIncident({ orgId, onDone }: { orgId: string; onDone: () => void }) {
  const qc = useQueryClient();
  const toast = useToast();
  const monitors = useMonitors(orgId);
  const navigate = useNavigate();
  const [title, setTitle] = useState('');
  const [severity, setSeverity] = useState<IncidentSeverity>('major');
  const [monitorId, setMonitorId] = useState('');
  const [body, setBody] = useState('');
  const create = useMutation({
    mutationFn: () =>
      api<Incident>(`/v1/orgs/${orgId}/incidents`, {
        method: 'POST',
        body: { title, severity, monitor_id: monitorId || null, body: body || undefined },
      }),
    onSuccess: (i) => {
      void qc.invalidateQueries({ queryKey: ['org', orgId, 'incidents'] });
      onDone();
      void navigate(`/app/orgs/${orgId}/incidents/${i.id}`);
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  return (
    <Card>
      <CardHeader
        title="Open an incident"
        description="Alerts go to every channel subscribed to new incidents."
      />
      <form
        className="grid gap-4 p-5 sm:grid-cols-2"
        onSubmit={(e) => {
          e.preventDefault();
          if (title.trim()) create.mutate();
        }}
      >
        <Field label="Title">
          <Input
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            maxLength={200}
            required
          />
        </Field>
        <Field label="Severity">
          <Select
            value={severity}
            onChange={(e) => setSeverity(e.target.value as IncidentSeverity)}
          >
            <option value="minor">Minor</option>
            <option value="major">Major</option>
            <option value="critical">Critical</option>
          </Select>
        </Field>
        <Field label="Monitor (optional)">
          <Select value={monitorId} onChange={(e) => setMonitorId(e.target.value)}>
            <option value="">None</option>
            {monitors.data?.data.map((m) => (
              <option key={m.id} value={m.id}>
                {m.name}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="First update (optional)">
          <Input value={body} onChange={(e) => setBody(e.target.value)} maxLength={5000} />
        </Field>
        <div className="flex gap-2 sm:col-span-2">
          <Button type="submit" loading={create.isPending}>
            Open incident
          </Button>
          <Button variant="secondary" onClick={onDone}>
            Cancel
          </Button>
        </div>
      </form>
    </Card>
  );
}

export function IncidentsPage() {
  const { orgId = '' } = useParams();
  const org = useOrg(orgId);
  const [tab, setTab] = useState<'open' | 'resolved'>('open');
  const list = useIncidents(orgId, tab);
  const [creating, setCreating] = useState(false);
  const canWrite = org.data ? hasRole(org.data.role, 'member') : false;
  return (
    <AppShell>
      <div className="space-y-6">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div>
            <h1 className="text-2xl font-semibold tracking-tight">Incidents</h1>
            <p className="mt-1 text-sm text-muted">
              Opened automatically when a monitor goes down, or by hand.
            </p>
          </div>
          {canWrite && !creating && (
            <Button onClick={() => setCreating(true)}>
              <Plus className="h-4 w-4" aria-hidden /> New incident
            </Button>
          )}
        </div>
        {creating && <NewIncident orgId={orgId} onDone={() => setCreating(false)} />}
        <Card>
          <div
            role="tablist"
            aria-label="Incident status"
            className="flex gap-1 border-b border-border px-3 pt-2"
          >
            {(['open', 'resolved'] as const).map((t) => (
              <button
                key={t}
                role="tab"
                type="button"
                aria-selected={tab === t}
                onClick={() => setTab(t)}
                className={cn(
                  '-mb-px border-b-2 px-3 py-2 text-sm',
                  tab === t
                    ? 'border-accent font-medium text-fg'
                    : 'border-transparent text-muted hover:text-fg',
                )}
              >
                {t === 'open' ? 'Open' : 'Resolved'}
              </button>
            ))}
          </div>
          {list.isPending ? (
            <div className="p-5">
              <LoadingRows />
            </div>
          ) : list.isError ? (
            <p className="p-5 text-down">{errorMessage(list.error)}</p>
          ) : list.data.data.length === 0 ? (
            <EmptyState
              icon={tab === 'open' ? CheckCircle2 : Siren}
              title={tab === 'open' ? 'No open incidents' : 'No resolved incidents yet'}
            />
          ) : (
            <IncidentList orgId={orgId} incidents={list.data.data} />
          )}
        </Card>
      </div>
    </AppShell>
  );
}

const EVENT_LABEL: Record<string, string> = {
  opened: 'Opened',
  status: 'Status',
  acknowledged: 'Acknowledged',
  assigned: 'Assigned to',
  note: 'Note',
  resolved: 'Resolved',
  severity: 'Severity',
  postmortem: 'Postmortem',
};

export function IncidentDetailPage() {
  const { orgId = '', incidentId = '' } = useParams();
  const org = useOrg(orgId);
  const q = useIncident(orgId, incidentId);
  const members = useMembers(orgId);
  const qc = useQueryClient();
  const toast = useToast();
  const [note, setNote] = useState('');
  const [isPublic, setIsPublic] = useState(false);
  const [pm, setPm] = useState<string | null>(null);
  const canWrite = org.data ? hasRole(org.data.role, 'member') : false;

  const refresh = () => {
    void qc.invalidateQueries({ queryKey: reliabilityKeys.incident(orgId, incidentId) });
    void qc.invalidateQueries({ queryKey: ['org', orgId, 'incidents'] });
  };
  const mutate = useMutation({
    mutationFn: (a: { path: string; method: string; body?: unknown }) =>
      api(`/v1/orgs/${orgId}/incidents/${incidentId}${a.path}`, a),
    onSuccess: refresh,
    onError: (e) => toast.error(errorMessage(e)),
  });

  return (
    <AppShell>
      <div className="space-y-6">
        <Link
          to={`/app/orgs/${orgId}/incidents`}
          className="inline-flex items-center gap-1 text-sm text-muted hover:text-fg"
        >
          <ArrowLeft className="h-4 w-4" aria-hidden /> Incidents
        </Link>
        {q.isPending ? (
          <Skeleton className="h-10 w-72" />
        ) : q.isError ? (
          <p className="text-down">{errorMessage(q.error)}</p>
        ) : (
          (() => {
            const i = q.data.incident;
            return (
              <>
                <div className="flex flex-wrap items-start justify-between gap-4">
                  <div>
                    <div className="flex items-center gap-3">
                      <h1 className="text-2xl font-semibold tracking-tight">{i.title}</h1>
                      <IncidentStatusBadge status={i.status} />
                    </div>
                    <p className="mt-1 text-sm text-muted">
                      {i.monitor_id ? (
                        <>
                          <Link
                            className="underline"
                            to={`/app/orgs/${orgId}/monitors/${i.monitor_id}`}
                          >
                            {i.monitor_name}
                          </Link>{' '}
                          ·{' '}
                        </>
                      ) : null}
                      Started {new Date(i.started_at).toLocaleString()} ·{' '}
                      {i.resolved_at ? 'lasted' : 'ongoing for'}{' '}
                      {duration(i.started_at, i.resolved_at)}
                    </p>
                  </div>
                  {canWrite && (
                    <div className="flex flex-wrap gap-2">
                      {!i.acknowledged_at && i.status !== 'resolved' && (
                        <Button
                          variant="secondary"
                          size="sm"
                          onClick={() => mutate.mutate({ path: '/acknowledge', method: 'POST' })}
                        >
                          Acknowledge
                        </Button>
                      )}
                      {i.status !== 'resolved' ? (
                        <Button
                          size="sm"
                          onClick={() =>
                            mutate.mutate({
                              path: '',
                              method: 'PATCH',
                              body: { status: 'resolved' },
                            })
                          }
                        >
                          Resolve
                        </Button>
                      ) : (
                        <Button
                          variant="secondary"
                          size="sm"
                          onClick={() =>
                            mutate.mutate({
                              path: '',
                              method: 'PATCH',
                              body: { status: 'investigating' },
                            })
                          }
                        >
                          Reopen
                        </Button>
                      )}
                    </div>
                  )}
                </div>

                <Card>
                  <dl className="grid gap-4 p-5 sm:grid-cols-4">
                    <div>
                      <dt className="text-xs text-muted">Status</dt>
                      <dd className="mt-1">
                        <Select
                          aria-label="Status"
                          disabled={!canWrite}
                          value={i.status}
                          onChange={(e) =>
                            mutate.mutate({
                              path: '',
                              method: 'PATCH',
                              body: { status: e.target.value },
                            })
                          }
                        >
                          {Object.entries(STATUS_LABEL).map(([v, l]) => (
                            <option key={v} value={v}>
                              {l}
                            </option>
                          ))}
                        </Select>
                      </dd>
                    </div>
                    <div>
                      <dt className="text-xs text-muted">Severity</dt>
                      <dd className="mt-1">
                        <Select
                          aria-label="Severity"
                          disabled={!canWrite}
                          value={i.severity}
                          onChange={(e) =>
                            mutate.mutate({
                              path: '',
                              method: 'PATCH',
                              body: { severity: e.target.value },
                            })
                          }
                        >
                          <option value="minor">Minor</option>
                          <option value="major">Major</option>
                          <option value="critical">Critical</option>
                        </Select>
                      </dd>
                    </div>
                    <div>
                      <dt className="text-xs text-muted">Assignee</dt>
                      <dd className="mt-1">
                        <Select
                          aria-label="Assignee"
                          disabled={!canWrite}
                          value={i.assignee_id ?? ''}
                          onChange={(e) =>
                            mutate.mutate({
                              path: '',
                              method: 'PATCH',
                              body: { assignee_id: e.target.value || null },
                            })
                          }
                        >
                          <option value="">Unassigned</option>
                          {members.data?.data.map((m) => (
                            <option key={m.user_id} value={m.user_id}>
                              {m.display_name ?? m.email}
                            </option>
                          ))}
                        </Select>
                      </dd>
                    </div>
                    <div>
                      <dt className="text-xs text-muted">Acknowledged</dt>
                      <dd className="mt-2 text-sm">
                        {i.acknowledged_at
                          ? `${timeAgo(i.acknowledged_at)} by ${i.acknowledged_by_email ?? 'someone'}`
                          : 'Not yet'}
                      </dd>
                    </div>
                  </dl>
                </Card>

                <AssistantPanel
                  context={{
                    title: i.title,
                    monitor_name: i.monitor_name,
                    severity: i.severity,
                    status: i.status,
                    cause: i.cause,
                    started_at: i.started_at,
                    resolved_at: i.resolved_at,
                    events: q.data.events.map((e) => ({
                      kind: e.kind,
                      body: e.body,
                      created_at: e.created_at,
                    })),
                  }}
                />

                <Card>
                  <CardHeader title="Timeline" />
                  <ol className="space-y-3 p-5">
                    {q.data.events.map((e) => (
                      <li key={e.id} className="flex gap-3 text-sm">
                        <span
                          className="mt-1.5 h-2 w-2 shrink-0 rounded-full bg-accent"
                          aria-hidden
                        />
                        <div className="min-w-0">
                          <p>
                            <span className="font-medium text-fg">
                              {EVENT_LABEL[e.kind] ?? e.kind}
                            </span>
                            {e.body ? (
                              <span className="whitespace-pre-wrap text-fg">: {e.body}</span>
                            ) : null}
                            {e.public && (
                              <span className="ml-2 rounded bg-surface-2 px-1.5 text-xs text-muted">
                                public
                              </span>
                            )}
                          </p>
                          <p className="text-xs text-muted">
                            {new Date(e.created_at).toLocaleString()}
                            {e.actor_email
                              ? ` · ${e.actor_email}`
                              : e.kind === 'opened' && i.auto
                                ? ' · CloudPulse'
                                : ''}
                          </p>
                        </div>
                      </li>
                    ))}
                  </ol>
                  {canWrite && (
                    <form
                      className="flex flex-wrap items-end gap-3 border-t border-border p-5"
                      onSubmit={(e) => {
                        e.preventDefault();
                        if (!note.trim()) return;
                        mutate.mutate(
                          {
                            path: '/events',
                            method: 'POST',
                            body: { body: note, public: isPublic },
                          },
                          { onSuccess: () => setNote('') },
                        );
                      }}
                    >
                      <div className="min-w-60 flex-1">
                        <Field label="Add an update">
                          <Input
                            value={note}
                            onChange={(e) => setNote(e.target.value)}
                            maxLength={5000}
                          />
                        </Field>
                      </div>
                      <label className="flex items-center gap-2 pb-2 text-sm text-muted">
                        <input
                          type="checkbox"
                          checked={isPublic}
                          onChange={(e) => setIsPublic(e.target.checked)}
                        />
                        Public (for status pages)
                      </label>
                      <Button type="submit" loading={mutate.isPending}>
                        Post
                      </Button>
                    </form>
                  )}
                </Card>

                <Card>
                  <CardHeader
                    title="Postmortem"
                    actions={
                      canWrite && pm === null ? (
                        <Button
                          variant="secondary"
                          size="sm"
                          onClick={() => setPm(i.postmortem ?? '')}
                        >
                          {i.postmortem ? 'Edit' : 'Write'}
                        </Button>
                      ) : undefined
                    }
                  />
                  {pm !== null ? (
                    <div className="space-y-3 p-5">
                      <textarea
                        aria-label="Postmortem"
                        className="min-h-48 w-full rounded-md border border-border bg-surface p-3 font-mono text-sm"
                        value={pm}
                        maxLength={20000}
                        onChange={(e) => setPm(e.target.value)}
                      />
                      <div className="flex gap-2">
                        <Button
                          loading={mutate.isPending}
                          onClick={() =>
                            mutate.mutate(
                              { path: '/postmortem', method: 'PUT', body: { body: pm } },
                              { onSuccess: () => setPm(null) },
                            )
                          }
                        >
                          Save
                        </Button>
                        <Button variant="secondary" onClick={() => setPm(null)}>
                          Cancel
                        </Button>
                      </div>
                    </div>
                  ) : (
                    // Rendered as plain text on purpose: no HTML from users is ever interpreted.
                    <p className="whitespace-pre-wrap p-5 text-sm text-fg">
                      {i.postmortem ?? <span className="text-muted">None yet.</span>}
                    </p>
                  )}
                </Card>
              </>
            );
          })()
        )}
      </div>
    </AppShell>
  );
}
