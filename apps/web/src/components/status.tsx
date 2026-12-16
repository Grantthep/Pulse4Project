import type { MonitorState } from '@cloudpulse/shared';
import { CircleAlert, CircleCheck, CircleDashed, CirclePause, TriangleAlert } from 'lucide-react';
import { cn } from '../lib/cn';

const STATE: Record<MonitorState, { label: string; cls: string; Icon: typeof CircleCheck }> = {
  up: { label: 'Up', cls: 'text-up bg-up/10 border-up/30', Icon: CircleCheck },
  degraded: {
    label: 'Degraded',
    cls: 'text-degraded bg-degraded/10 border-degraded/30',
    Icon: TriangleAlert,
  },
  down: { label: 'Down', cls: 'text-down bg-down/10 border-down/30', Icon: CircleAlert },
  pending: { label: 'Pending', cls: 'text-muted bg-surface-2 border-border', Icon: CircleDashed },
  paused: { label: 'Paused', cls: 'text-muted bg-surface-2 border-border', Icon: CirclePause },
};

/** State is never shown by color alone: icon + label + color. */
export function StateBadge({ state, className }: { state: MonitorState; className?: string }) {
  const s = STATE[state];
  return (
    <span
      className={cn(
        'inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-xs font-medium',
        s.cls,
        className,
      )}
    >
      <s.Icon className="h-3.5 w-3.5" aria-hidden />
      {s.label}
    </span>
  );
}

export function formatUptime(v: number | null | undefined): string {
  if (v == null) return '—';
  return `${v >= 99.995 ? '100' : v.toFixed(2)}%`;
}

export function formatMs(v: number | null | undefined): string {
  if (v == null) return '—';
  return v >= 1000 ? `${(v / 1000).toFixed(2)} s` : `${Math.round(v)} ms`;
}

export function timeAgo(iso: string | null | undefined, now = Date.now()): string {
  if (!iso) return 'never';
  const s = Math.max(0, Math.round((now - new Date(iso).getTime()) / 1000));
  if (s < 60) return `${s}s ago`;
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86_400) return `${Math.floor(s / 3600)}h ago`;
  return `${Math.floor(s / 86_400)}d ago`;
}

export function intervalLabel(s: number): string {
  return s % 3600 === 0 ? `${s / 3600} h` : `${Math.round(s / 60)} min`;
}
