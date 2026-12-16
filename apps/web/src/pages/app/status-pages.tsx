import { hasRole, slugSchema, type StatusPage } from '@cloudpulse/shared';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { ExternalLink, Globe2, Trash2 } from 'lucide-react';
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
import { saasKeys, useMonitors, useOrg, useStatusPages } from '../../lib/queries';

function publicUrl(slug: string) {
  return `${window.location.origin}/status/${slug}`;
}

function PageEditor({ orgId, page }: { orgId: string; page: StatusPage }) {
  const qc = useQueryClient();
  const toast = useToast();
  const monitors = useMonitors(orgId);
  const [title, setTitle] = useState(page.title);
  const [description, setDescription] = useState(page.description ?? '');
  const [selected, setSelected] = useState<Record<string, string>>(
    Object.fromEntries(page.components.map((c) => [c.monitor_id, c.display_name])),
  );
  const invalidate = () => void qc.invalidateQueries({ queryKey: saasKeys.pages(orgId) });
  const save = useMutation({
    mutationFn: async () => {
      await api(`/v1/orgs/${orgId}/status-pages/${page.id}`, {
        method: 'PATCH',
        body: { title: title.trim(), description: description.trim() || null },
      });
      const components = (monitors.data?.data ?? [])
        .filter((m) => selected[m.id] !== undefined)
        .map((m) => ({ monitor_id: m.id, display_name: (selected[m.id] || m.name).trim() }));
      await api(`/v1/orgs/${orgId}/status-pages/${page.id}/components`, {
        method: 'PUT',
        body: { components },
      });
    },
    onSuccess: () => {
      invalidate();
      toast.success('Status page saved.');
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const publish = useMutation({
    mutationFn: (published: boolean) =>
      api(`/v1/orgs/${orgId}/status-pages/${page.id}`, { method: 'PATCH', body: { published } }),
    onSuccess: (_, published) => {
      invalidate();
      toast.success(published ? 'Published.' : 'Unpublished.');
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const remove = useMutation({
    mutationFn: () => api(`/v1/orgs/${orgId}/status-pages/${page.id}`, { method: 'DELETE' }),
    onSuccess: () => {
      invalidate();
      toast.success('Status page deleted.');
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  return (
    <Card>
      <CardHeader
        title={page.title}
        description={page.published ? `Public at ${publicUrl(page.slug)}` : 'Not published'}
        actions={
          <div className="flex gap-2">
            {page.published && (
              <a
                href={`/status/${page.slug}`}
                target="_blank"
                rel="noreferrer"
                className="inline-flex h-8 items-center gap-1 rounded-md border border-border px-3 text-sm hover:bg-surface-2"
              >
                <ExternalLink className="h-4 w-4" aria-hidden /> View
              </a>
            )}
            <Button
              size="sm"
              variant={page.published ? 'secondary' : 'primary'}
              loading={publish.isPending}
              onClick={() => publish.mutate(!page.published)}
            >
              {page.published ? 'Unpublish' : 'Publish'}
            </Button>
          </div>
        }
      />
      <div className="space-y-4 p-5">
        <div className="grid gap-4 md:grid-cols-2">
          <Field label="Title">
            <Input value={title} maxLength={80} onChange={(e) => setTitle(e.target.value)} />
          </Field>
          <Field label="Description" hint="Optional, shown under the title.">
            <Input
              value={description}
              maxLength={500}
              onChange={(e) => setDescription(e.target.value)}
            />
          </Field>
        </div>
        <fieldset>
          <legend className="text-sm font-medium">Components</legend>
          <p className="mb-2 text-sm text-muted">
            Only the monitors you tick appear, under the public name you give them. URLs, hosts,
            error details and response times are never shown.
          </p>
          {monitors.isPending ? (
            <LoadingRows rows={2} />
          ) : (
            <ul className="space-y-2">
              {(monitors.data?.data ?? []).map((m) => {
                const on = selected[m.id] !== undefined;
                return (
                  <li key={m.id} className="flex flex-wrap items-center gap-3">
                    <label className="flex min-w-48 items-center gap-2 text-sm">
                      <input
                        type="checkbox"
                        checked={on}
                        onChange={(e) => {
                          const next = { ...selected };
                          if (e.target.checked) next[m.id] = m.name;
                          else delete next[m.id];
                          setSelected(next);
                        }}
                      />
                      {m.name}
                    </label>
                    {on && (
                      <Input
                        aria-label={`Public name for ${m.name}`}
                        className="max-w-xs"
                        value={selected[m.id]}
                        maxLength={80}
                        onChange={(e) => setSelected({ ...selected, [m.id]: e.target.value })}
                      />
                    )}
                  </li>
                );
              })}
            </ul>
          )}
        </fieldset>
        <div className="flex flex-wrap gap-2">
          <Button loading={save.isPending} onClick={() => save.mutate()}>
            Save
          </Button>
          <Button
            variant="danger"
            loading={remove.isPending}
            onClick={() => {
              if (confirm(`Delete the status page "${page.title}"?`)) remove.mutate();
            }}
          >
            <Trash2 className="h-4 w-4" aria-hidden /> Delete
          </Button>
        </div>
      </div>
    </Card>
  );
}

export function StatusPagesPage() {
  const { orgId = '' } = useParams();
  const org = useOrg(orgId);
  const pages = useStatusPages(orgId);
  const qc = useQueryClient();
  const toast = useToast();
  const [slug, setSlug] = useState('');
  const [title, setTitle] = useState('');
  const canManage = org.data ? hasRole(org.data.role, 'admin') : false;
  const slugOk = slugSchema.safeParse(slug).success;
  const create = useMutation({
    mutationFn: () =>
      api(`/v1/orgs/${orgId}/status-pages`, {
        method: 'POST',
        body: { slug: slug.trim().toLowerCase(), title: title.trim() },
      }),
    onSuccess: () => {
      setSlug('');
      setTitle('');
      void qc.invalidateQueries({ queryKey: saasKeys.pages(orgId) });
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  return (
    <AppShell>
      <div className="space-y-6">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">Status pages</h1>
          <p className="mt-1 text-sm text-muted">
            A public page for your users. Pages start unpublished.
          </p>
        </div>
        {pages.isPending ? (
          <LoadingRows />
        ) : pages.isError ? (
          <p className="text-down">{errorMessage(pages.error)}</p>
        ) : pages.data.data.length === 0 ? (
          <Card>
            <EmptyState icon={Globe2} title="No status page yet" />
          </Card>
        ) : canManage ? (
          pages.data.data.map((p) => <PageEditor key={p.id} orgId={orgId} page={p} />)
        ) : (
          pages.data.data.map((p) => (
            <Card key={p.id}>
              <CardHeader
                title={p.title}
                description={p.published ? publicUrl(p.slug) : 'Not published'}
              />
            </Card>
          ))
        )}
        {canManage && (pages.data?.data.length ?? 0) === 0 && (
          <Card>
            <CardHeader title="Create a status page" />
            <form
              className="grid gap-4 p-5 md:grid-cols-3"
              onSubmit={(e) => {
                e.preventDefault();
                if (slugOk && title.trim()) create.mutate();
              }}
            >
              <Field label="Title">
                <Input value={title} maxLength={80} onChange={(e) => setTitle(e.target.value)} />
              </Field>
              <Field
                label="Address"
                hint={
                  slug ? `/status/${slug.toLowerCase()}` : 'Lowercase letters, numbers, hyphens'
                }
                error={
                  slug && !slugOk ? 'Use 3–40 lowercase letters, numbers and hyphens' : undefined
                }
              >
                <Input value={slug} maxLength={40} onChange={(e) => setSlug(e.target.value)} />
              </Field>
              <div className="flex items-end">
                <Button
                  type="submit"
                  loading={create.isPending}
                  disabled={!slugOk || !title.trim()}
                >
                  Create
                </Button>
              </div>
            </form>
          </Card>
        )}
      </div>
    </AppShell>
  );
}
