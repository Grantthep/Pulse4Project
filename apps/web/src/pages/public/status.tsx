import type { OverallState, PublicState, PublicStatus } from '@cloudpulse/shared';
import { useQuery } from '@tanstack/react-query';
import {
  CircleAlert,
  CircleCheck,
  CircleDashed,
  TriangleAlert,
  Wrench,
  type LucideIcon,
} from 'lucide-react';
import { useParams } from 'react-router';
import { api, ApiError, errorMessage } from '../../lib/api';
import { cn } from '../../lib/cn';

const OVERALL: Record<OverallState, { label: string; cls: string; Icon: LucideIcon }> = {
  operational: {
    label: 'All systems operational',
    cls: 'bg-up/10 text-up border-up/30',
    Icon: CircleCheck,
  },
  degraded: {
    label: 'Degraded performance',
    cls: 'bg-degraded/10 text-degraded border-degraded/30',
    Icon: TriangleAlert,
  },
  major_outage: {
    label: 'Major outage',
    cls: 'bg-down/10 text-down border-down/30',
    Icon: CircleAlert,
  },
  maintenance: {
    label: 'Under maintenance',
    cls: 'bg-surface-2 text-fg border-border',
    Icon: Wrench,
  },
  unknown: {
    label: 'Status unknown',
    cls: 'bg-surface-2 text-muted border-border',
    Icon: CircleDashed,
  },
};

const COMPONENT: Record<PublicState, { label: string; cls: string; Icon: LucideIcon }> = {
  up: { label: 'Operational', cls: 'text-up', Icon: CircleCheck },
  degraded: { label: 'Degraded', cls: 'text-degraded', Icon: TriangleAlert },
  down: { label: 'Outage', cls: 'text-down', Icon: CircleAlert },
  maintenance: { label: 'Maintenance', cls: 'text-muted', Icon: Wrench },
  unknown: { label: 'Unknown', cls: 'text-muted', Icon: CircleDashed },
};

/** One bar per day for the last 30 days; days without data are drawn empty. */
export function UptimeBars({
  days,
  now,
}: {
  days: { date: string; uptime: number | null }[];
  now: number;
}) {
  const byDate = new Map(days.map((d) => [d.date, d.uptime]));
  const cells = Array.from({ length: 30 }, (_, i) => {
    const date = new Date(now - (29 - i) * 86_400_000).toISOString().slice(0, 10);
    const u = byDate.get(date) ?? null;
    return { date, u };
  });
  return (
    <div
      className="flex h-8 items-stretch gap-[2px]"
      role="list"
      aria-label="Daily uptime, last 30 days"
    >
      {cells.map(({ date, u }) => (
        <div
          key={date}
          role="listitem"
          title={`${date}: ${u == null ? 'no data' : `${u}% uptime`}`}
          aria-label={`${date}: ${u == null ? 'no data' : `${u}% uptime`}`}
          className={cn(
            'flex-1 rounded-[2px]',
            u == null ? 'bg-surface-2' : u >= 99.9 ? 'bg-up' : u >= 99 ? 'bg-degraded' : 'bg-down',
          )}
        />
      ))}
    </div>
  );
}

export function PublicStatusView({ data, now }: { data: PublicStatus; now: number }) {
  const o = OVERALL[data.status];
  return (
    <div className="mx-auto max-w-3xl space-y-8 px-4 py-10">
      <header style={{ borderColor: data.accent_color }} className="border-l-4 pl-4">
        <h1 className="text-2xl font-semibold tracking-tight">{data.title}</h1>
        {data.description && <p className="mt-1 text-muted">{data.description}</p>}
      </header>
      <div className={cn('flex items-center gap-2 rounded-lg border px-4 py-3 font-medium', o.cls)}>
        <o.Icon className="h-5 w-5" aria-hidden /> {o.label}
      </div>

      {data.maintenance.length > 0 && (
        <section aria-labelledby="mw">
          <h2 id="mw" className="mb-2 text-lg font-semibold">
            Scheduled maintenance
          </h2>
          <ul className="space-y-2">
            {data.maintenance.map((m) => (
              <li key={m.title + m.starts_at} className="rounded-lg border border-border p-4">
                <div className="font-medium">{m.title}</div>
                <div className="text-sm text-muted">
                  {new Date(m.starts_at).toLocaleString()} – {new Date(m.ends_at).toLocaleString()}
                  {m.components?.length ? ` · ${m.components.join(', ')}` : ''}
                </div>
                {m.description && <p className="mt-1 text-sm">{m.description}</p>}
              </li>
            ))}
          </ul>
        </section>
      )}

      <section aria-labelledby="comps" className="rounded-lg border border-border">
        <h2 id="comps" className="sr-only">
          Components
        </h2>
        <ul>
          {data.components.map((c) => {
            const s = COMPONENT[c.state];
            return (
              <li key={c.name} className="space-y-2 border-b border-border p-4 last:border-0">
                <div className="flex items-center justify-between gap-3">
                  <span className="font-medium">{c.name}</span>
                  <span className={cn('inline-flex items-center gap-1 text-sm', s.cls)}>
                    <s.Icon className="h-4 w-4" aria-hidden /> {s.label}
                  </span>
                </div>
                {c.days && (
                  <>
                    <UptimeBars days={c.days} now={now} />
                    <div className="flex justify-between text-xs text-muted">
                      <span>30 days ago</span>
                      <span>
                        {c.uptime_30d == null ? 'No data yet' : `${c.uptime_30d}% uptime`}
                      </span>
                      <span>Today</span>
                    </div>
                  </>
                )}
              </li>
            );
          })}
        </ul>
      </section>

      <section aria-labelledby="inc">
        <h2 id="inc" className="mb-2 text-lg font-semibold">
          Recent incidents
        </h2>
        {data.incidents.length === 0 ? (
          <p className="text-sm text-muted">No incidents reported in the last 14 days.</p>
        ) : (
          <ul className="space-y-3">
            {data.incidents.map((i) => (
              <li key={i.title + i.started_at} className="rounded-lg border border-border p-4">
                <div className="font-medium">{i.title}</div>
                <div className="text-sm text-muted">
                  Started {new Date(i.started_at).toLocaleString()}
                  {i.resolved_at ? ` · resolved ${new Date(i.resolved_at).toLocaleString()}` : ''}
                </div>
                <ol className="mt-2 space-y-1 text-sm">
                  {i.updates.map((u) => (
                    <li key={u.at}>
                      <span className="text-muted">{new Date(u.at).toLocaleString()}: </span>
                      {u.body}
                    </li>
                  ))}
                </ol>
              </li>
            ))}
          </ul>
        )}
      </section>
      <footer className="text-center text-xs text-muted">
        Updated {new Date(data.generated_at).toLocaleTimeString()} · Powered by CloudPulse
      </footer>
    </div>
  );
}

export function PublicStatusPage() {
  const { slug = '' } = useParams();
  const q = useQuery({
    queryKey: ['public-status', slug],
    queryFn: () => api<PublicStatus>(`/v1/public/status/${encodeURIComponent(slug)}`),
    refetchInterval: 60_000,
    retry: (n, e) => !(e instanceof ApiError && e.status === 404) && n < 2,
  });
  if (q.isPending) return <p className="p-10 text-center text-muted">Loading status…</p>;
  if (q.isError) {
    return (
      <p className="p-10 text-center text-muted">
        {q.error instanceof ApiError && q.error.status === 404
          ? 'There is no public status page at this address.'
          : errorMessage(q.error)}
      </p>
    );
  }
  return <PublicStatusView data={q.data} now={q.dataUpdatedAt} />;
}
