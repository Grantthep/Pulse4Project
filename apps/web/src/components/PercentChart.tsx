import { useMemo, useState } from 'react';

const W = 360;
const H = 150;
const PAD = { top: 10, right: 10, bottom: 22, left: 36 };

export interface PercentPoint {
  t: string;
  v: number | null;
  /** Optional second value shown in the tooltip only (e.g. the bucket max). */
  max?: number | null;
}

/**
 * One metric on a fixed 0–100% axis. Charts are drawn as small multiples (one per metric), so
 * each is a single series with no legend; an optional dashed line marks the alert threshold.
 */
export function PercentChart({
  title,
  data,
  spanMs,
  now,
  threshold,
}: {
  title: string;
  data: PercentPoint[];
  spanMs: number;
  now: number;
  threshold?: number | null;
}) {
  const [hover, setHover] = useState<number | null>(null);
  const geom = useMemo(() => {
    const t0 = now - spanMs;
    const iw = W - PAD.left - PAD.right;
    const ih = H - PAD.top - PAD.bottom;
    const x = (t: string) => PAD.left + ((new Date(t).getTime() - t0) / spanMs) * iw;
    const y = (v: number) => PAD.top + ih - (Math.min(100, Math.max(0, v)) / 100) * ih;
    const pts = data.map((d) => ({ d, x: x(d.t), y: d.v == null ? null : y(d.v) }));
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
    return { pts, path, y, ih };
  }, [data, spanMs, now]);

  const h = hover == null ? null : geom.pts[hover];
  const onMove = (e: React.PointerEvent<SVGSVGElement>) => {
    if (geom.pts.length === 0) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const px = ((e.clientX - rect.left) / rect.width) * W;
    let best = 0;
    for (let i = 1; i < geom.pts.length; i++) {
      if (Math.abs(geom.pts[i]!.x - px) < Math.abs(geom.pts[best]!.x - px)) best = i;
    }
    setHover(best);
  };

  return (
    <figure className="relative">
      <figcaption className="mb-1 text-sm font-medium">{title}</figcaption>
      <svg
        viewBox={`0 0 ${W} ${H}`}
        className="h-auto w-full touch-none select-none"
        role="img"
        aria-label={`${title}, percent`}
        onPointerMove={onMove}
        onPointerLeave={() => setHover(null)}
      >
        {[0, 50, 100].map((v) => (
          <g key={v}>
            <line
              x1={PAD.left}
              x2={W - PAD.right}
              y1={geom.y(v)}
              y2={geom.y(v)}
              className="stroke-border"
              strokeWidth={1}
            />
            <text
              x={PAD.left - 6}
              y={geom.y(v) + 4}
              textAnchor="end"
              className="fill-muted text-[10px]"
            >
              {v}%
            </text>
          </g>
        ))}
        {threshold != null && (
          <line
            x1={PAD.left}
            x2={W - PAD.right}
            y1={geom.y(threshold)}
            y2={geom.y(threshold)}
            className="stroke-down"
            strokeDasharray="4 3"
            strokeWidth={1}
          />
        )}
        {data.length === 0 ? (
          <text x={W / 2} y={H / 2} textAnchor="middle" className="fill-muted text-[12px]">
            No data in this range
          </text>
        ) : (
          <path
            d={geom.path}
            fill="none"
            className="stroke-electric-500"
            strokeWidth={2}
            strokeLinejoin="round"
            strokeLinecap="round"
          />
        )}
        {h && h.y != null && (
          <g>
            <line
              x1={h.x}
              x2={h.x}
              y1={PAD.top}
              y2={PAD.top + geom.ih}
              className="stroke-muted"
              strokeDasharray="3 3"
            />
            <circle
              cx={h.x}
              cy={h.y}
              r={4}
              className="fill-electric-500 stroke-surface"
              strokeWidth={2}
            />
          </g>
        )}
      </svg>
      {h && (
        <div
          role="status"
          className="pointer-events-none absolute top-6 rounded-md border border-border bg-surface px-2 py-1 text-xs shadow-md"
          style={{ left: `${Math.min(60, Math.max(2, (h.x / W) * 100 - 10))}%` }}
        >
          <div className="font-medium text-fg">{new Date(h.d.t).toLocaleString()}</div>
          <div className="text-muted">
            {h.d.v == null ? '—' : `${h.d.v.toFixed(1)}%`}
            {h.d.max != null ? ` · peak ${h.d.max.toFixed(1)}%` : ''}
          </div>
        </div>
      )}
      {threshold != null && (
        <p className="mt-1 text-xs text-muted">Dashed line: alert at {threshold}%</p>
      )}
    </figure>
  );
}
