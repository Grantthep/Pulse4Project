import { recentMonths, type MonthlyReportRow } from '@cloudpulse/shared';
import { Download, FileBarChart } from 'lucide-react';
import { useState } from 'react';
import { useParams } from 'react-router';
import { AppShell } from '../../components/AppShell';
import { Button } from '../../components/ui/button';
import { Card, CardHeader } from '../../components/ui/card';
import { EmptyState } from '../../components/ui/empty';
import { Field } from '../../components/ui/field';
import { Select } from '../../components/ui/input';
import { LoadingRows } from '../../components/ui/skeleton';
import { useToast } from '../../components/ui/toast';
import { apiText, errorMessage } from '../../lib/api';
import { useMonthlyReport } from '../../lib/queries';

/** Reports keep 400 days of daily rollups, so 13 months are selectable. */
const MONTHS = 13;

export function formatUptime(pct: number | null): string {
  return pct === null ? 'No data' : `${pct.toFixed(pct === 100 ? 0 : 3)}%`;
}

export function formatMinutes(min: number): string {
  if (min === 0) return '0 min';
  if (min < 60) return `${min} min`;
  const h = Math.floor(min / 60);
  return `${h} h ${Math.round(min - h * 60)} min`;
}

export function monthLabel(month: string): string {
  const [y, m] = month.split('-').map(Number);
  return new Date(Date.UTC(y!, m! - 1, 1)).toLocaleDateString(undefined, {
    month: 'long',
    year: 'numeric',
    timeZone: 'UTC',
  });
}

export function ReportTable({ rows }: { rows: MonthlyReportRow[] }) {
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-sm">
        <caption className="sr-only">Uptime per monitor</caption>
        <thead className="text-left text-muted">
          <tr className="border-b border-border">
            <th scope="col" className="px-5 py-2 font-medium">
              Monitor
            </th>
            <th scope="col" className="px-3 py-2 text-right font-medium">
              Uptime
            </th>
            <th scope="col" className="px-3 py-2 text-right font-medium">
              Checks
            </th>
            <th scope="col" className="px-3 py-2 text-right font-medium">
              Failed
            </th>
            <th scope="col" className="px-3 py-2 text-right font-medium">
              Avg response
            </th>
            <th scope="col" className="px-3 py-2 text-right font-medium">
              Incidents
            </th>
            <th scope="col" className="px-5 py-2 text-right font-medium">
              Downtime
            </th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.monitor_id} className="border-b border-border last:border-0">
              <th scope="row" className="px-5 py-2 text-left font-medium">
                {r.name} <span className="text-xs font-normal text-muted">{r.type}</span>
              </th>
              <td className="px-3 py-2 text-right tabular-nums">{formatUptime(r.uptime_pct)}</td>
              <td className="px-3 py-2 text-right tabular-nums">{r.checks.toLocaleString()}</td>
              <td className="px-3 py-2 text-right tabular-nums">{r.failures.toLocaleString()}</td>
              <td className="px-3 py-2 text-right tabular-nums">
                {r.avg_ms === null ? '–' : `${r.avg_ms} ms`}
              </td>
              <td className="px-3 py-2 text-right tabular-nums">{r.incidents}</td>
              <td className="px-5 py-2 text-right tabular-nums">
                {formatMinutes(r.downtime_minutes)}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function ReportsPage() {
  const { orgId = '' } = useParams();
  const [months] = useState(() => recentMonths(new Date(), MONTHS));
  const [month, setMonth] = useState(months[0]!);
  const report = useMonthlyReport(orgId, month);
  const toast = useToast();
  const [downloading, setDownloading] = useState(false);

  const download = async () => {
    setDownloading(true);
    try {
      const csv = await apiText(`/v1/orgs/${orgId}/reports/monthly?month=${month}&format=csv`);
      const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv' }));
      const a = document.createElement('a');
      a.href = url;
      a.download = `cloudpulse-uptime-${month}.csv`;
      a.click();
      URL.revokeObjectURL(url);
    } catch (e) {
      toast.error(`Download failed: ${errorMessage(e)}`);
    } finally {
      setDownloading(false);
    }
  };

  return (
    <AppShell>
      <div className="space-y-6">
        <h1 className="text-2xl font-semibold tracking-tight">Reports</h1>
        <Card>
          <CardHeader
            title="Monthly uptime"
            description="Calendar months in UTC. Uptime counts every scheduled check; downtime is the time automatic incidents were open."
            actions={
              <div className="flex items-end gap-2">
                <Field label="Month">
                  <Select value={month} onChange={(e) => setMonth(e.target.value)}>
                    {months.map((m) => (
                      <option key={m} value={m}>
                        {monthLabel(m)}
                      </option>
                    ))}
                  </Select>
                </Field>
                <Button
                  variant="secondary"
                  onClick={download}
                  disabled={downloading || !report.data?.monitors.length}
                >
                  <Download className="h-4 w-4" aria-hidden /> CSV
                </Button>
              </div>
            }
          />
          {report.isPending ? (
            <LoadingRows />
          ) : report.isError ? (
            <p className="p-5 text-down">{errorMessage(report.error)}</p>
          ) : report.data.monitors.length === 0 ? (
            <EmptyState icon={FileBarChart} title="No monitors yet" />
          ) : (
            <>
              {!report.data.complete && (
                <p className="border-b border-border px-5 py-2 text-sm text-muted">
                  This month is still running; numbers update as checks complete.
                </p>
              )}
              <ReportTable rows={report.data.monitors} />
            </>
          )}
        </Card>
      </div>
    </AppShell>
  );
}
