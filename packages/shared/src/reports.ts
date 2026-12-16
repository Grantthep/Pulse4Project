import { z } from 'zod';

/** `YYYY-MM`, a calendar month in UTC. */
export const MONTH_RE = /^\d{4}-(0[1-9]|1[0-2])$/;
export const monthSchema = z.string().regex(MONTH_RE, 'Use YYYY-MM');

export interface MonthlyReportRow {
  monitor_id: string;
  name: string;
  type: string;
  checks: number;
  failures: number;
  /** null when the monitor ran no checks in the month. */
  uptime_pct: number | null;
  avg_ms: number | null;
  max_ms: number | null;
  incidents: number;
  downtime_minutes: number;
}

export interface MonthlyReport {
  month: string;
  period_start: string;
  period_end: string;
  generated_at: string;
  /** false while the month is still running. */
  complete: boolean;
  monitors: MonthlyReportRow[];
}

export const REPORT_CSV_COLUMNS = [
  'monitor',
  'type',
  'checks',
  'failures',
  'uptime_pct',
  'avg_ms',
  'max_ms',
  'incidents',
  'downtime_minutes',
] as const;

/**
 * One CSV cell (RFC 4180). Text that a spreadsheet would treat as a formula (=, +, -, @, tab, CR)
 * is prefixed with a single quote so a monitor name cannot inject a formula (OWASP CSV injection).
 */
export function csvCell(value: string | number | null | undefined): string {
  if (value === null || value === undefined) return '';
  if (typeof value === 'number') return Number.isFinite(value) ? String(value) : '';
  let s = value;
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export function monthlyReportCsv(report: MonthlyReport): string {
  const lines = [REPORT_CSV_COLUMNS.join(',')];
  for (const m of report.monitors) {
    lines.push(
      [
        csvCell(m.name),
        csvCell(m.type),
        csvCell(m.checks),
        csvCell(m.failures),
        csvCell(m.uptime_pct),
        csvCell(m.avg_ms),
        csvCell(m.max_ms),
        csvCell(m.incidents),
        csvCell(m.downtime_minutes),
      ].join(','),
    );
  }
  return lines.join('\r\n') + '\r\n';
}

/** The last `count` calendar months (UTC), newest first, starting with the current month. */
export function recentMonths(now: Date, count: number): string[] {
  const out: string[] = [];
  for (let i = 0; i < count; i++) {
    const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - i, 1));
    out.push(`${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`);
  }
  return out;
}
