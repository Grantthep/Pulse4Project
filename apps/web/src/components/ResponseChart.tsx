import type { SeriesPoint } from '@cloudpulse/shared';
import { useMemo, useState } from 'react';
import { formatMs } from './status';

const W = 720;
const H = 220;
const PAD = { top: 12, right: 12, bottom: 26, left: 52 };

function niceMax(v: number): number {
  if (v <= 0) return 100;
  const p = 10 ** Math.floor(Math.log10(v));
  for (const m of [1, 2, 2.5, 5, 10]) if (m * p >= v) return m * p;
  return 10 * p;
}

/**
 * Average response time per bucket (single series, so no legend) with failed buckets marked
 * below the plot. Hover shows a crosshair and the bucket's numbers. The results table on the
 * same page is the accessible table view.
 */
export function ResponseChart({
  data,
  range,
  now,
}: {
  data: SeriesPoint[];
  range: '24h' | '7d';
  /** End of the time axis (ms). Pass the time the data was fetched. */
  now: number;
}) {
  const [hover, setHover] = useState<number | null>(null);
  const geom = useMemo(() => {
    const spanMs = range === '24h' ? 86_400_000 : 7 * 86_400_000;
    const t0 = now - spanMs;
    const max = niceMax(Math.max(0, ...data.map((d) => d.avg_ms ?? 0)) * 1.1);
    const iw = W - PAD.left - PAD.right;
    const ih = H - PAD.top - PAD.bottom;
    const x = (t: string) => PAD.left + ((new Date(t).getTime() - t0) / spanMs) * iw;
    const y = (v: number) => PAD.top + ih - (v / max) * ih;
    const pts = data.map((d) => ({ d, x: x(d.t), y: d.avg_ms == null ? null : y(d.avg_ms) }));
    let path = '';
    let pen = false;
    for (const p of pts) {
      if (p.y == null) {
        pen = false;
        continue;
      }
      path += `${pen ? 'L' : 'M'}${p.x.toFixed(1)},${p.y.toFixed(1)}`;
      pen = true;
    }
    const ticks = [0, 0.25, 0.5, 0.75, 1].map((f) => ({ v: max * f, y: y(max * f) }));
    const xTicks = Array.from({ length: 5 }, (_, i) => {
      const t = t0 + (spanMs * i) / 4;
      const label =
        range === '24h'
          ? new Date(t).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
          : new Date(t).toLocaleDateString([], { month: 'short', day: 'numeric' });
      return { x: PAD.left + (iw * i) / 4, label };
    });
    return { pts, path, ticks, xTicks, iw, ih };
  }, [data, range, now]);

  if (data.length === 0) {
    return (
      <p className="px-5 py-10 text-center text-sm text-muted">No checks in this range yet.</p>
    );
  }

  const onMove = (e: React.PointerEvent<SVGSVGElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const px = ((e.clientX - rect.left) / rect.width) * W;
    let best = 0;
    for (let i = 1; i < geom.pts.length; i++) {
      if (Math.abs(geom.pts[i]!.x - px) < Math.abs(geom.pts[best]!.x - px)) best = i;
    }
    setHover(best);
  };
  const h = hover == null ? null : geom.pts[hover];

  return (
    <figure className="relative">
      <svg
        viewBox={`0 0 ${W} ${H}`}
        className="h-auto w-full touch-none select-none"
        role="img"
        aria-label={`Average response time over the last ${range === '24h' ? '24 hours' : '7 days'}`}
        onPointerMove={onMove}
        onPointerLeave={() => setHover(null)}
      >
        {geom.ticks.map((t) => (
          <g key={t.v}>
            <line
              x1={PAD.left}
              x2={W - PAD.right}
              y1={t.y}
              y2={t.y}
              className="stroke-border"
              strokeWidth={1}
            />
            <text x={PAD.left - 8} y={t.y + 4} textAnchor="end" className="fill-muted text-[11px]">
              {formatMs(t.v)}
            </text>
          </g>
        ))}
        {geom.xTicks.map((t) => (
          <text key={t.x} x={t.x} y={H - 6} textAnchor="middle" className="fill-muted text-[11px]">
            {t.label}
          </text>
        ))}
        <path
          d={geom.path}
          fill="none"
          className="stroke-electric-500"
          strokeWidth={2}
          strokeLinejoin="round"
          strokeLinecap="round"
        />
        {geom.pts
          .filter((p) => p.d.failures > 0)
          .map((p) => (
            <rect
              key={p.d.t}
              x={p.x - 3}
              y={PAD.top + geom.ih + 2}
              width={6}
              height={6}
              rx={1}
              className="fill-down"
            />
          ))}
        {h && (
          <g>
            <line
              x1={h.x}
              x2={h.x}
              y1={PAD.top}
              y2={PAD.top + geom.ih}
              className="stroke-muted"
              strokeDasharray="3 3"
            />
            {h.y != null && (
              <circle
                cx={h.x}
                cy={h.y}
                r={4}
                className="fill-electric-500 stroke-surface"
                strokeWidth={2}
              />
            )}
          </g>
        )}
      </svg>
      {h && (
        <div
          role="status"
          className="pointer-events-none absolute top-2 rounded-md border border-border bg-surface px-3 py-2 text-xs shadow-md"
          style={{ left: `${Math.min(70, Math.max(2, (h.x / W) * 100 - 10))}%` }}
        >
          <div className="font-medium text-fg">{new Date(h.d.t).toLocaleString()}</div>
          <div className="text-muted">
            Avg {formatMs(h.d.avg_ms)} · Max {formatMs(h.d.max_ms)}
          </div>
          <div className="text-muted">
            {h.d.checks} checks{h.d.failures > 0 ? `, ${h.d.failures} failed` : ''}
          </div>
        </div>
      )}
      <figcaption className="mt-1 flex items-center gap-2 px-1 text-xs text-muted">
        <span className="inline-block h-2 w-2 rounded-sm bg-down" aria-hidden /> Bucket with at
        least one failed check
      </figcaption>
    </figure>
  );
}
