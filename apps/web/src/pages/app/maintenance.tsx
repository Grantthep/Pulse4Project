import { hasRole, type MaintenanceWindow } from '@cloudpulse/shared';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Trash2, Wrench } from 'lucide-react';
import { useState } from 'react';
import { useParams } from 'react-router';
import { AppShell } from '../../components/AppShell';
import { Button } from '../../components/ui/button';
import { Card, CardHeader } from '../../components/ui/card';
import { EmptyState } from '../../components/ui/empty';
import { Field } from '../../components/ui/field';
import { Input } from '../../components/ui/input';
import { LoadingRows } from '../../components/ui/skeleton';
import { useToast } from '../../components/ui/toast';
import { api, errorMessage } from '../../lib/api';
import { saasKeys, useMaintenance, useMonitors, useOrg } from '../../lib/queries';

/** `datetime-local` value → ISO string in UTC (the input is in the browser's time zone). */
export function localToIso(v: string): string | null {
  const t = Date.parse(v);
  return Number.isNaN(t) ? null : new Date(t).toISOString();
}

export function windowError(starts: string, ends: string): string | null {
  const s = localToIso(starts);
  const e = localToIso(ends);
  if (!s || !e) return 'Pick a start and an end.';
  if (Date.parse(e) <= Date.parse(s)) return 'The end must be after the start.';
  if (Date.parse(e) - Date.parse(s) > 7 * 86_400_000) return 'A window can last at most 7 days.';
  return null;
}

function WindowRow({
  w,
  orgId,
  canEdit,
  now,
}: {
  w: MaintenanceWindow;
  orgId: string;
  canEdit: boolean;
  now: number;
}) {
  const qc = useQueryClient();
  const toast = useToast();
  const remove = useMutation({
    mutationFn: () => api(`/v1/orgs/${orgId}/maintenance/${w.id}`, { method: 'DELETE' }),
    onSuccess: () => void qc.invalidateQueries({ queryKey: saasKeys.maintenance(orgId) }),
    onError: (e) => toast.error(errorMessage(e)),
  });
  const past = Date.parse(w.ends_at) < now;
  return (
    <li className="flex flex-wrap items-start justify-between gap-3 border-b border-border px-5 py-3 last:border-0">
      <div>
        <div className="font-medium">
          {w.title}{' '}
          {w.active && (
            <span className="ml-1 rounded-full border border-border px-2 py-0.5 text-xs">
              Active
            </span>
          )}
          {past && <span className="ml-1 text-xs text-muted">Ended</span>}
        </div>
        <div className="text-sm text-muted">
          {new Date(w.starts_at).toLocaleString()} – {new Date(w.ends_at).toLocaleString()} ·{' '}
          {w.monitor_ids.length} monitor{w.monitor_ids.length === 1 ? '' : 's'} ·{' '}
          {w.public ? 'shown on status pages' : 'private'}
        </div>
      </div>
      {canEdit && (
        <Button
          variant="ghost"
          size="icon"
          aria-label={`Delete ${w.title}`}
          loading={remove.isPending}
          onClick={() => {
            if (confirm(`Delete "${w.title}"?`)) remove.mutate();
          }}
        >
          <Trash2 className="h-4 w-4" aria-hidden />
        </Button>
      )}
    </li>
  );
}

export function MaintenancePage() {
  const { orgId = '' } = useParams();
  const org = useOrg(orgId);
  const windows = useMaintenance(orgId);
  const monitors = useMonitors(orgId);
  const qc = useQueryClient();
  const toast = useToast();
  const canEdit = org.data ? hasRole(org.data.role, 'member') : false;
  const [form, setForm] = useState({ title: '', starts: '', ends: '', isPublic: true });
  const [ids, setIds] = useState<string[]>([]);
  const err = form.starts || form.ends ? windowError(form.starts, form.ends) : null;
  const create = useMutation({
    mutationFn: () =>
      api(`/v1/orgs/${orgId}/maintenance`, {
        method: 'POST',
        body: {
          title: form.title.trim(),
          starts_at: localToIso(form.starts),
          ends_at: localToIso(form.ends),
          public: form.isPublic,
          monitor_ids: ids,
        },
      }),
    onSuccess: () => {
      setForm({ title: '', starts: '', ends: '', isPublic: true });
      setIds([]);
      void qc.invalidateQueries({ queryKey: saasKeys.maintenance(orgId) });
      toast.success('Maintenance scheduled.');
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  return (
    <AppShell>
      <div className="space-y-6">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">Maintenance</h1>
          <p className="mt-1 text-sm text-muted">
            During a window, the selected monitors keep being checked but open no incidents and send
            no alerts. Public windows show on your status page.
          </p>
        </div>
        <Card>
          <CardHeader title="Windows" />
          {windows.isPending ? (
            <LoadingRows />
          ) : windows.isError ? (
            <p className="p-5 text-down">{errorMessage(windows.error)}</p>
          ) : windows.data.data.length === 0 ? (
            <EmptyState icon={Wrench} title="No maintenance scheduled" />
          ) : (
            <ul>
              {windows.data.data.map((w) => (
                <WindowRow
                  key={w.id}
                  w={w}
                  orgId={orgId}
                  canEdit={canEdit}
                  now={windows.dataUpdatedAt}
                />
              ))}
            </ul>
          )}
        </Card>
        {canEdit && (
          <Card>
            <CardHeader
              title="Schedule maintenance"
              description="Times are in your local time zone."
            />
            <form
              className="space-y-4 p-5"
              onSubmit={(e) => {
                e.preventDefault();
                if (!err && form.title.trim()) create.mutate();
              }}
            >
              <div className="grid gap-4 md:grid-cols-3">
                <Field label="Title">
                  <Input
                    value={form.title}
                    maxLength={120}
                    onChange={(e) => setForm({ ...form, title: e.target.value })}
                  />
                </Field>
                <Field label="Starts">
                  <Input
                    type="datetime-local"
                    value={form.starts}
                    onChange={(e) => setForm({ ...form, starts: e.target.value })}
                  />
                </Field>
                <Field label="Ends" error={err ?? undefined}>
                  <Input
                    type="datetime-local"
                    value={form.ends}
                    onChange={(e) => setForm({ ...form, ends: e.target.value })}
                  />
                </Field>
              </div>
              <fieldset>
                <legend className="mb-1 text-sm font-medium">Monitors</legend>
                <div className="flex flex-wrap gap-4">
                  {(monitors.data?.data ?? []).map((m) => (
                    <label key={m.id} className="flex items-center gap-2 text-sm">
                      <input
                        type="checkbox"
                        checked={ids.includes(m.id)}
                        onChange={(e) =>
                          setIds(e.target.checked ? [...ids, m.id] : ids.filter((x) => x !== m.id))
                        }
                      />
                      {m.name}
                    </label>
                  ))}
                </div>
              </fieldset>
              <label className="flex items-center gap-2 text-sm">
                <input
                  type="checkbox"
                  checked={form.isPublic}
                  onChange={(e) => setForm({ ...form, isPublic: e.target.checked })}
                />
                Show on status pages
              </label>
              <Button
                type="submit"
                loading={create.isPending}
                disabled={!!err || !form.title.trim() || !form.starts}
              >
                Schedule
              </Button>
            </form>
          </Card>
        )}
      </div>
    </AppShell>
  );
}
