import { describe, expect, it } from 'vitest';
import {
  csvCell,
  monthlyReportCsv,
  monthSchema,
  recentMonths,
  type MonthlyReport,
} from '../src/reports';

describe('csvCell', () => {
  it('quotes commas, quotes and newlines', () => {
    expect(csvCell('a,b')).toBe('"a,b"');
    expect(csvCell('say "hi"')).toBe('"say ""hi"""');
    expect(csvCell('two\nlines')).toBe('"two\nlines"');
  });
  it('neutralises spreadsheet formulas', () => {
    expect(csvCell('=HYPERLINK("http://x")')).toBe(`"'=HYPERLINK(""http://x"")"`);
    expect(csvCell('+1')).toBe("'+1");
    expect(csvCell('-1')).toBe("'-1");
    expect(csvCell('@sum')).toBe("'@sum");
  });
  it('keeps numbers numeric and empties null', () => {
    expect(csvCell(-3)).toBe('-3');
    expect(csvCell(99.5)).toBe('99.5');
    expect(csvCell(null)).toBe('');
    expect(csvCell(Number.NaN)).toBe('');
  });
});

describe('monthlyReportCsv', () => {
  it('writes a header and one CRLF line per monitor', () => {
    const report: MonthlyReport = {
      month: '2026-11',
      period_start: '2026-11-01T00:00:00Z',
      period_end: '2026-12-01T00:00:00Z',
      generated_at: '2026-12-16T00:00:00Z',
      complete: true,
      monitors: [
        {
          monitor_id: 'x',
          name: 'Web, main',
          type: 'http',
          checks: 4,
          failures: 1,
          uptime_pct: 75,
          avg_ms: 200,
          max_ms: 300,
          incidents: 1,
          downtime_minutes: 2.5,
        },
        {
          monitor_id: 'y',
          name: 'Idle',
          type: 'heartbeat',
          checks: 0,
          failures: 0,
          uptime_pct: null,
          avg_ms: null,
          max_ms: null,
          incidents: 0,
          downtime_minutes: 0,
        },
      ],
    };
    expect(monthlyReportCsv(report)).toBe(
      'monitor,type,checks,failures,uptime_pct,avg_ms,max_ms,incidents,downtime_minutes\r\n' +
        '"Web, main",http,4,1,75,200,300,1,2.5\r\n' +
        'Idle,heartbeat,0,0,,,,0,0\r\n',
    );
  });
});

describe('months', () => {
  it('validates YYYY-MM', () => {
    expect(monthSchema.safeParse('2026-12').success).toBe(true);
    expect(monthSchema.safeParse('2026-13').success).toBe(false);
    expect(monthSchema.safeParse('2026-1').success).toBe(false);
  });
  it('lists recent months across a year boundary', () => {
    expect(recentMonths(new Date('2027-01-15T00:00:00Z'), 3)).toEqual([
      '2027-01',
      '2026-12',
      '2026-11',
    ]);
  });
});
